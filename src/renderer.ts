/**
 * WebGL2 point map. Each parcel is a translucent point coloured by the chosen
 * variable. Where points overlap, CONFIG.pointStacking picks what shows: the average of
 * their places on the ramp, a random one on top, or the highest. For the last, points are
 * drawn in order of value, lowest first, so the highest
 * values sit on top wherever points overlap, and overlapping points blend.
 * Zoomed in, the points fade into the parcels' lot polygons (lots.ts, lotLayer.ts).
 * Under them is a hillshade clipped to the county, blended between three
 * resolutions as the map zooms.
 */
import { CONFIG } from "./config.js";
import { COLORMAPS } from "./colormaps.js";
import { compile, createPass, type Pass } from "./gl";
import { LotLayer } from "./lotLayer";
import { isShown, type Box, type Lots, type LotTile } from "./lots";
import { Picker } from "./picker";
import { joinRoutes } from "./roadRoutes";
import { TYPE_CLASSES } from "./typeClasses";
import { VARIABLES, isClassed, type HillshadeInfo, type Meta, type Parcels, type Roads, type VariableKey } from "./data";
import type { Scale } from "./selection";
import { USER } from "./userSettings";

/**
 * From this scale in (metres per CSS px) only the points near the view are drawn, rather
 * than handing all 2.4 million to the GPU each frame.
 */
const NEAR_SCALE = 5;
/** How far past the view the near points reach, as a share of it, so small pans reuse them. */
const NEAR_MARGIN = 0.25;
/** How long a lot tile takes to fade in once it arrives. */
const TILE_FADE_MS = 250;

/** Road routes at least this long (in the grid's y steps, about 3.5 m) draw in from the start; shorter ones start later. */
const ROUTE_LENGTH_FROM_START = 6000;

type Stacking = "average" | "random" | "highest";

const DECIMAL_SCALE = 100_000;

/** A fixed, scattered number for a parcel, so a random order stays the same from frame to frame. */
const scatter = (i: number) => Math.imul(i ^ (i >>> 11), 2654435761) >>> 2;

/** The points near the view, in three runs of one index buffer, each in drawing order. */
interface NearPoints {
  state: MapState;
  stacking: Stacking;
  box: Box;
  lotsVersion: number;
  /** Parcels whose lots are on the map, parcels whose lots aren't yet, and parcels with no lot. */
  counts: [number, number, number];
}

export interface Camera {
  zoom: number;
  /** The share of the data's width and height at the map's center (y runs up). */
  x: number;
  y: number;
}

export interface MapState {
  variable: VariableKey;
  useMask: Uint8Array;
  city: number;
  /** Values outside this range are hidden. */
  range: [number, number];
  /** The values at the ramp's ends, or null for the variable's own in CONFIG. */
  ramp: [number, number] | null;
}

const VERTEX = `#version 300 es
in vec2 a_pos;
in float a_value;
in uint a_use;
in uint a_city;
uniform vec2 u_center;
uniform vec2 u_scale;
uniform float u_pointSize;
uniform bool u_log;
uniform vec2 u_ramp;   // values at the ramp's ends
uniform vec2 u_range;  // values shown
uniform int u_city;
uniform sampler2D u_uses;
out float v_t;

void main() {
  bool hidden = a_value <= 0.0 || a_value < u_range.x || a_value > u_range.y
    || (u_city >= 0 && int(a_city) != u_city)
    || texelFetch(u_uses, ivec2(int(a_use), 0), 0).r < 0.5;
  if (hidden) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  float t = u_log
    ? (log(a_value) - log(u_ramp.x)) / (log(u_ramp.y) - log(u_ramp.x))
    : (a_value - u_ramp.x) / (u_ramp.y - u_ramp.x);
  v_t = clamp(t, 0.0, 1.0);
  gl_Position = vec4((a_pos - u_center) * u_scale, 0.0, 1.0);
  gl_PointSize = u_pointSize;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in float v_t;
uniform sampler2D u_colors;
uniform bool u_round;
uniform float u_opacity;
uniform bool u_average;
out vec4 color;

void main() {
  if (u_round && length(gl_PointCoord - 0.5) > 0.5) discard;
  // To average, the ramp place (weighted by opacity) and the weights add up, pixel by pixel.
  color = u_average ? vec4(v_t * u_opacity, u_opacity, 0.0, u_opacity) : vec4(texture(u_colors, vec2(v_t, 0.5)).rgb, u_opacity);
}`;

// Turns those sums into colour: the ramp at the average place, as solid as the points
// together would be. Averaging places rather than colours keeps to the legend's colours.
const AVERAGE_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D u_sums;
uniform sampler2D u_colors;
out vec4 color;
void main() {
  vec4 sums = texelFetch(u_sums, ivec2(gl_FragCoord.xy), 0);
  color = sums.g > 0.0 ? vec4(texture(u_colors, vec2(sums.r / sums.g, 0.5)).rgb, 1.0) * sums.a : vec4(0.0);
}`;

// Glow (from the 311 apps): the points are blurred at two sizes, a quarter and a
// sixteenth of the canvas, and screened back over the sharp points.
const FULLSCREEN_VERTEX = `#version 300 es
out vec2 v_uv;
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

const DOWNSAMPLE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_source;
uniform vec2 u_texel;
out vec4 color;
void main() {
  color = 0.25 * (texture(u_source, v_uv + vec2(-1.0, -1.0) * u_texel)
    + texture(u_source, v_uv + vec2(1.0, -1.0) * u_texel)
    + texture(u_source, v_uv + vec2(-1.0, 1.0) * u_texel)
    + texture(u_source, v_uv + vec2(1.0, 1.0) * u_texel));
}`;

const BLUR_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_source;
uniform vec2 u_step;
out vec4 color;
void main() {
  vec4 sum = texture(u_source, v_uv) * 0.1964825;
  sum += (texture(u_source, v_uv + u_step * 1.4117647)
        + texture(u_source, v_uv - u_step * 1.4117647)) * 0.2969069;
  sum += (texture(u_source, v_uv + u_step * 3.2941176)
        + texture(u_source, v_uv - u_step * 3.2941176)) * 0.0944703;
  sum += (texture(u_source, v_uv + u_step * 5.1764706)
        + texture(u_source, v_uv - u_step * 5.1764706)) * 0.0103814;
  color = sum;
}`;

// The points (premultiplied over transparent) go over the ground: the background,
// and inside the county the hillshade. Then the glow is screened over both.
const COMPOSITE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_scene;
uniform sampler2D u_near;
uniform sampler2D u_far;
uniform float u_nearGlow;
uniform float u_farGlow;
uniform vec3 u_background;
// Hillshade: 3 levels, coarse to fine, with weights that sum to 1, and the county mask.
uniform sampler2D u_hill0;
uniform sampler2D u_hill1;
uniform sampler2D u_hill2;
uniform sampler2D u_mask;
uniform vec3 u_hillWeights;
uniform bool u_hasHill;
uniform vec4 u_hillExtent;  // x0, y0, x1, y1 as shares of the data
uniform vec2 u_center;
uniform vec2 u_scale;
uniform float u_flat;       // the hillshade's value on flat ground, 0–1
uniform float u_ground;     // grey of flat ground, 0–1
uniform float u_shadow;     // 0–1: how far the darkest slopes go towards black
uniform float u_highlight;  // grey added on fully lit slopes, 0–1
uniform float u_hillOpacity; // 0–1: the hillshade over the background
uniform float u_relief;     // 0–1: how much of the shading shows; zoomed far in it fades to flat ground
uniform sampler2D u_roads;  // road lines, grey in the red channel
uniform float u_parcels;    // 0–1: how far the parcels have faded in
out vec4 color;
float noise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec3 ground = u_background;
  if (u_hasHill) {
    vec2 share = u_center + (v_uv * 2.0 - 1.0) / u_scale;
    vec2 uv = (share - u_hillExtent.xy) / (u_hillExtent.zw - u_hillExtent.xy);
    uv.y = 1.0 - uv.y;  // image rows run north to south
    if (all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)))) {
      float h = u_hillWeights.x * texture(u_hill0, uv).r
        + u_hillWeights.y * texture(u_hill1, uv).r
        + u_hillWeights.z * texture(u_hill2, uv).r;
      float d = (h - u_flat) * u_relief;
      float grey = d < 0.0 ? u_ground + d / u_flat * u_ground * u_shadow : u_ground + d / (1.0 - u_flat) * u_highlight;
      ground = mix(u_background, vec3(grey), texture(u_mask, uv).r * u_hillOpacity);
    }
  }
  vec4 points = texture(u_scene, v_uv) * u_parcels;
  vec3 scene = points.rgb + ground * (1.0 - points.a);
  vec3 near = clamp(texture(u_near, v_uv).rgb * u_nearGlow, 0.0, 1.0);
  vec3 far = clamp(texture(u_far, v_uv).rgb * u_farGlow, 0.0, 1.0);
  vec3 rgb = 1.0 - (1.0 - scene) * (1.0 - near) * (1.0 - far);
  // Roads (as in the 311 apps) show where the map is darker than they are.
  rgb = max(rgb, vec3(texture(u_roads, v_uv).r));
  rgb += (noise(gl_FragCoord.xy) - 0.5) / 255.0;
  color = vec4(rgb, 1.0);
}`;

// Road lines (from the 311 apps), drawn into their own target, where crossings keep
// the brighter line rather than adding up. WebGL draws lines only 1 pixel wide, so each
// segment is a thin quad (an instance), widened in screen space, with square ends so
// bends don't gap and soft edges against jaggies.
const ROAD_VERTEX = `#version 300 es
layout(location = 0) in vec2 a_corner;  // x: 0 at the segment's start, 1 at its end; y: -1 or 1 across
layout(location = 1) in vec2 a_from;
layout(location = 2) in vec2 a_to;
uniform vec2 u_center;
uniform vec2 u_scale;
uniform vec2 u_viewport;    // device px
layout(location = 3) in vec2 a_along;   // when in the drawing in the segment starts and ends, 0–1
uniform float u_drawn;      // 0–1: how far the drawing in has got
uniform float u_halfWidth;  // device px
out float v_across;         // device px from the centre line
void main() {
  float part = u_drawn >= a_along.y ? 1.0 : (u_drawn - a_along.x) / (a_along.y - a_along.x);
  if (part <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 half_viewport = 0.5 * u_viewport;
  vec2 from = (a_from - u_center) * u_scale * half_viewport;
  vec2 to = (a_to - u_center) * u_scale * half_viewport;
  vec2 along = to - from;
  float len = length(along);
  vec2 dir = len > 0.0 ? along / len : vec2(1.0, 0.0);
  vec2 normal = vec2(-dir.y, dir.x);
  to = mix(from, to, part);
  float reach = u_halfWidth + 0.5;  // half a pixel more, for the soft edge
  vec2 p = mix(from, to, a_corner.x) + dir * (a_corner.x * 2.0 - 1.0) * u_halfWidth + normal * a_corner.y * reach;
  v_across = a_corner.y * reach;
  gl_Position = vec4(p / half_viewport, 0.0, 1.0);
}`;

const ROAD_FRAGMENT = `#version 300 es
precision highp float;
uniform float u_brightness;
uniform float u_halfWidth;
in float v_across;
out vec4 color;
void main() {
  float coverage = clamp(u_halfWidth + 0.5 - abs(v_across), 0.0, 1.0);
  color = vec4(u_brightness * coverage);
}`;

/** Roads as separate segments, one VAO per tier, so one instanced call draws a tier. */
interface RoadLines {
  tiers: { vao: WebGLVertexArrayObject; count: number }[];
}

interface Target {
  framebuffer: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
}

interface VariableStyle {
  colormap: string;
  reverseColormap: boolean;
  scale: Scale;
  rampMin: number;
  rampMax: number;
}

/**
 * A variable's style: CONFIG's, with the visitor's ramp choice from the settings panel.
 * Type has one colour per class: class n sits at the centre of the ramp's nth colour.
 */
export const variableStyle = (key: VariableKey): VariableStyle =>
  isClassed(key)
    ? { colormap: "", reverseColormap: false, scale: "linear", rampMin: 0.5, rampMax: TYPE_CLASSES.length + 0.5 }
    : { ...(CONFIG.variables[key as Exclude<VariableKey, "type">] as VariableStyle), ...USER.ramps[key] };

/** Type's class colours, in class order, as [r, g, b] 0–255. */
let classCache = { key: "", colors: [] as number[][] };
export function classColors() {
  const css = TYPE_CLASSES.map(({ key }) => CONFIG.variables.type.colors[key]);
  const key = css.join(";");
  if (key !== classCache.key) classCache = { key, colors: css.map(cssColorToRgb) };
  return classCache.colors;
}

/** Any CSS colour as [r, g, b] 0–255, read through a 1-pixel canvas. */
const colorCanvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
function cssColorToRgb(color: string) {
  colorCanvas.clearRect(0, 0, 1, 1);
  colorCanvas.fillStyle = "#000";
  colorCanvas.fillStyle = color;
  colorCanvas.fillRect(0, 0, 1, 1);
  return [...colorCanvas.getImageData(0, 0, 1, 1).data.slice(0, 3)];
}

/** 0 at `from` metres per CSS px and further out, 1 at `to` and further in, even in scale between. */
const fadeIn = (metresPerPixel: number, from: number, to: number) =>
  from <= to ? Number(metresPerPixel <= to) : Math.min(1, Math.max(0, Math.log(from / metresPerPixel) / Math.log(from / to)));

export const pointSize = () => USER.pointSize ?? CONFIG.pointSize;
export const pointOpacity = () => USER.pointOpacity ?? CONFIG.pointOpacity;

/** The ramp's 64 colours, low to high, as [r, g, b] 0–255. */
export function rampColors(key: VariableKey) {
  if (isClassed(key)) return classColors();
  const { colormap, reverseColormap } = variableStyle(key);
  return colorsOf(colormap, reverseColormap);
}

/** A CSS gradient through the colours, left to right. */
export const gradientCss = (colors: number[][]) =>
  `linear-gradient(to right, ${colors
    .map(([r, g, b], i) => `rgb(${r} ${g} ${b}) ${((i / (colors.length - 1)) * 100).toFixed(1)}%`)
    .join(", ")})`;

export function colorsOf(colormap: string, reverseColormap: boolean) {
  const map = COLORMAPS.find((m) => m.id === colormap) ?? COLORMAPS[0]!;
  const colors: number[][] = [];
  for (let i = 0; i < map.stops.length; i += 6) {
    const hex = map.stops.slice(i, i + 6);
    colors.push([0, 2, 4].map((j) => parseInt(hex.slice(j, j + 2), 16)));
  }
  return reverseColormap ? colors.reverse() : colors;
}

export class Renderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private pointsVao: WebGLVertexArrayObject;
  private emptyVao: WebGLVertexArrayObject;
  private downsample: Pass;
  private blur: Pass;
  private composite: Pass;
  private targets: Record<"scene" | "nearA" | "nearB" | "farA" | "farB" | "roads", Target> | null = null;
  private average: Pass;
  /** Where averaged points add up; needs float targets, which nearly every WebGL2 device has. */
  private sums: Target | null = null;
  private hasFloatTargets: boolean;
  private roadProgram: Pass;
  private roadLines: RoadLines | null = null;
  private uniforms = new Map<string, WebGLUniformLocation | null>();
  private valueBuffers = {} as Record<VariableKey, WebGLBuffer>;
  /** Each variable's draw order (parcel indices, lowest value first), made when first needed. */
  private orderBuffers: Partial<Record<VariableKey | "random", WebGLBuffer>> = {};
  private isPreparing = false;
  private colorTexture: WebGLTexture;
  private useTexture: WebGLTexture;
  private colorKey = "";
  private useMask: Uint8Array | null = null;
  private frame = 0;
  private parcels: Parcels | null = null;
  /** How far the roads' drawing in has got, and how far the parcels have faded in, 0–1. */
  roadsDrawn = 1;
  parcelsShown = 1;
  /** How far the hillshade has faded in, 0–1. */
  hillshadeShown = 1;
  private dataAspect: number;
  private hillInfo: HillshadeInfo | null = null;
  private lots: Lots | null = null;
  private lotLayer: LotLayer | null = null;
  /** Runs when a tile's lots have faded in and can be picked. */
  onLotsReady = () => {};
  private near: NearPoints | null = null;
  private nearBuffer: WebGLBuffer;
  private pickerCache: Picker | null = null;
  /** Each hillshade level's texture, coarse to fine as hillInfo lists them, once loaded. */
  private hillTextures: (WebGLTexture | null)[] = [];
  private maskTexture: WebGLTexture | null = null;
  /** How much of the map's width and height the county covers at the home view. */
  fill: [number, number] = [1, 1];
  camera: Camera = { zoom: 1, x: 0.5, y: 0.5 };
  state: MapState | null = null;

  constructor(private canvas: HTMLCanvasElement, private meta: Meta) {
    const gl = canvas.getContext("webgl2", { antialias: false, depth: false });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "");
    this.program = program;
    gl.useProgram(program);
    const pass = (fragment: string, names: string[]) => createPass(gl, FULLSCREEN_VERTEX, fragment, names);
    this.hasFloatTargets = gl.getExtension("EXT_color_buffer_float") !== null;
    this.average = pass(AVERAGE_FRAGMENT, ["u_sums", "u_colors"]);
    this.downsample = pass(DOWNSAMPLE_FRAGMENT, ["u_source", "u_texel"]);
    this.blur = pass(BLUR_FRAGMENT, ["u_source", "u_step"]);
    this.composite = pass(COMPOSITE_FRAGMENT, [
      "u_scene", "u_near", "u_far", "u_nearGlow", "u_farGlow", "u_background",
      "u_hill0", "u_hill1", "u_hill2", "u_mask", "u_hillWeights", "u_hasHill", "u_hillExtent",
      "u_center", "u_scale", "u_flat", "u_ground", "u_shadow", "u_highlight", "u_relief", "u_hillOpacity",
      "u_roads", "u_parcels",
    ]);
    this.roadProgram = createPass(gl, ROAD_VERTEX, ROAD_FRAGMENT, ["u_center", "u_scale", "u_brightness", "u_viewport", "u_halfWidth", "u_drawn"]);
    this.emptyVao = gl.createVertexArray()!;
    this.nearBuffer = gl.createBuffer()!;
    this.pointsVao = gl.createVertexArray()!;

    const [lon0, lat0, lon1, lat1] = meta.bounds;
    const midLat = ((lat0 + lat1) / 2) * (Math.PI / 180);
    this.dataAspect = ((lon1 - lon0) * Math.cos(midLat)) / (lat1 - lat0);

    this.colorTexture = gl.createTexture()!;
    this.useTexture = gl.createTexture()!;
    for (const texture of [this.colorTexture, this.useTexture]) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, texture === this.colorTexture ? gl.LINEAR : gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, texture === this.colorTexture ? gl.LINEAR : gl.NEAREST);
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.enable(gl.BLEND);
    // Colour blends over what's below; the canvas stays opaque.
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  /** Hands the parcels to the GPU, once they've loaded. */
  setParcels(parcels: Parcels) {
    const { gl, program } = this;
    this.parcels = parcels;
    gl.bindVertexArray(this.pointsVao);
    const attribute = (name: string, data: ArrayBufferView, size: number, type: number, options: { normalized?: boolean; integer?: boolean } = {}) => {
      const buffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      const location = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(location);
      if (options.integer) gl.vertexAttribIPointer(location, size, type, 0, 0);
      else gl.vertexAttribPointer(location, size, type, options.normalized ?? false, 0, 0);
      return buffer;
    };

    // x and y interleaved, normalised to 0–1
    const n = parcels.meta.count;
    const positions = new Uint16Array(n * 2);
    for (let i = 0; i < n; i++) {
      positions[i * 2] = parcels.x[i]!;
      positions[i * 2 + 1] = parcels.y[i]!;
    }
    attribute("a_pos", positions, 2, gl.UNSIGNED_SHORT, { normalized: true });
    attribute("a_use", parcels.use, 1, gl.UNSIGNED_SHORT, { integer: true });
    attribute("a_city", parcels.city, 1, gl.UNSIGNED_BYTE, { integer: true });
    for (const key of VARIABLES) {
      const values = parcels.values[key];
      const buffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW);
      this.valueBuffers[key] = buffer;
    }
    this.requestRender();
  }

  /**
   * Loads the hillshade levels (coarsest first, so relief shows early) and the county
   * mask. A level larger than the GPU's texture limit is skipped. `onReady` runs once the
   * first level can show.
   */
  setHillshade(info: HillshadeInfo, load: (file: string) => Promise<ImageBitmap>, onReady: () => void) {
    const { gl } = this;
    this.hillInfo = info;
    // Coarse to fine: the largest averaging factor first.
    info.levels.sort((a, b) => b.factor - a.factor);
    this.hillTextures = info.levels.map(() => null);
    const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const upload = (image: ImageBitmap, mipmaps: boolean) => {
      const texture = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, image);
      if (mipmaps) gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      image.close();
      return texture;
    };
    void (async () => {
      try {
        this.maskTexture = upload(await load(info.mask), false);
        for (const [i, level] of info.levels.entries()) {
          if (level.width > maxSize || level.height > maxSize) continue;
          const isFirst = !this.hillTextures.some(Boolean);
          this.hillTextures[i] = upload(await load(level.file), true);
          if (isFirst) onReady();
          this.requestRender();
        }
      } catch (error) {
        console.error("Hillshade:", error);
      }
    })();
  }

  /**
   * How much of each hillshade level to show: the level whose cells come closest to
   * CONFIG.hillshadeDetail screen pixels, blended with its neighbour in between.
   */
  private hillWeights(): [number, number, number] | null {
    const info = this.hillInfo;
    if (!info || !this.maskTexture) return null;
    const loaded = info.levels.map((level, i) => ({ ...level, i })).filter(({ i }) => this.hillTextures[i]);
    if (!loaded.length) return null;
    const extentPixels = this.canvas.height * this.fill[1] * this.camera.zoom * (info.extent[3]! - info.extent[1]!);
    // The averaging factor whose cells would be hillshadeDetail device pixels across.
    const finest = info.levels[info.levels.length - 1]!;
    const pixelsPerFinestCell = extentPixels / finest.height;
    const wanted = Math.log((finest.factor * CONFIG.hillshadeDetail * (window.devicePixelRatio || 1)) / pixelsPerFinestCell);
    const weights: [number, number, number] = [0, 0, 0];
    const logs = loaded.map(({ factor }) => Math.log(factor));
    if (wanted >= logs[0]!) weights[loaded[0]!.i] = 1;
    else if (wanted <= logs[logs.length - 1]!) weights[loaded[loaded.length - 1]!.i] = 1;
    else {
      for (let k = 0; k < loaded.length - 1; k++) {
        if (wanted <= logs[k]! && wanted >= logs[k + 1]!) {
          const t = (logs[k]! - wanted) / (logs[k]! - logs[k + 1]!);
          weights[loaded[k]!.i] = 1 - t;
          weights[loaded[k + 1]!.i] = t;
        }
      }
    }
    return weights;
  }

  /**
   * How much of the hillshade's shading to show, by map scale: all of it at
   * CONFIG.hillshadeFadeFrom metres per CSS pixel or more, none at hillshadeFadeTo or
   * less, fading evenly in scale between.
   */
  private reliefShown() {
    const metresPerPixel = this.metresPerPixel();
    const from = CONFIG.hillshadeFadeFrom;
    const to = CONFIG.hillshadeFadeTo;
    if (from <= to) return metresPerPixel > to ? 1 : 0;
    const t = Math.log(metresPerPixel / to) / Math.log(from / to);
    return Math.min(1, Math.max(0, t));
  }

  /** The map's scale: metres of ground per CSS pixel. */
  metresPerPixel() {
    const [, lat0, , lat1] = this.meta.bounds;
    const cssHeight = this.canvas.height / (window.devicePixelRatio || 1);
    return ((lat1 - lat0) * 111_320) / (cssHeight * this.fill[1] * this.camera.zoom);
  }

  /** Metres of ground per CSS pixel across the map at its centre, for the scale bar. */
  metresAcross() {
    const [lon0, lat0, lon1, lat1] = this.meta.bounds;
    const latitude = ((lat0 + this.camera.y * (lat1 - lat0)) * Math.PI) / 180;
    // A degree of longitude on the WGS84 ellipsoid
    const perDegree = 111_412.84 * Math.cos(latitude) - 93.5 * Math.cos(3 * latitude);
    const cssWidth = this.canvas.width / (window.devicePixelRatio || 1);
    return ((lon1 - lon0) * perDegree) / (cssWidth * this.fill[0] * this.camera.zoom);
  }

  /** The grid over the parcels, for picking and for the points near the view; made when first needed, once they've loaded. */
  get picker() {
    return (this.pickerCache ??= new Picker(this.parcels!));
  }

  setLots(lots: Lots) {
    this.lots = lots;
    this.lotLayer = new LotLayer(this.gl, lots);
    this.requestRender();
  }

  /**
   * How far the map has gone from points to lots at this scale, 0–1 (CONFIG.lotsFadeFrom,
   * lotsFadeTo). It stays with points and streets until some lots have loaded.
   */
  lotsShown() {
    return this.lots?.tiles.size ? fadeIn(this.metresPerPixel(), CONFIG.lotsFadeFrom, CONFIG.lotsFadeTo) : 0;
  }

  /** The part of the data on screen, as shares, with a margin as a share of the view. */
  private viewBox(margin = 0): Box {
    const { x, y, zoom } = this.camera;
    const halfX = (0.5 + margin) / (this.fill[0] * zoom);
    const halfY = (0.5 + margin) / (this.fill[1] * zoom);
    return [x - halfX, y - halfY, x + halfX, y + halfY];
  }

  /** Turns each road's run of vertices into separate segments, so one call draws a tier. */
  setRoads(roads: Roads) {
    const { gl } = this;
    const { lineStarts, vertices, tierLineCounts } = roads;
    const segments = new Uint16Array((vertices.length / 2 - lineStarts.length + 1) * 6);
    const routes = joinRoutes(roads, this.dataAspect);
    const tierEnds: number[] = [];
    let line = 0;
    let written = 0;
    for (const count of tierLineCounts) {
      for (const last = line + count; line < last; line += 1) {
        const first = lineStarts[line]!;
        const end = lineStarts[line + 1]! - 1;
        const isReversed = routes.reversed[line] === 1;
        const total = routes.totals[line]! || 1;
        // Short routes start late, or the ramps along a freeway would show as dots before it does.
        const begin = 1 - Math.min(1, total / ROUTE_LENGTH_FROM_START);
        const share = (along: number) => Math.min(65535, Math.round((begin + (1 - begin) * (along / total)) * 65535));
        let along = routes.starts[line]!;
        for (let i = 0; i < end - first; i += 1) {
          const vertex = isReversed ? end - 1 - i : first + i;
          const [from, to] = isReversed ? [vertex + 1, vertex] : [vertex, vertex + 1];
          segments[written] = vertices[from * 2]!;
          segments[written + 1] = vertices[from * 2 + 1]!;
          segments[written + 2] = vertices[to * 2]!;
          segments[written + 3] = vertices[to * 2 + 1]!;
          segments[written + 4] = share(along);
          along += routes.segmentLengths[vertex]!;
          segments[written + 5] = share(along);
          written += 6;
        }
      }
      tierEnds.push(written / 6);
    }
    const buffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, segments.subarray(0, written), gl.STATIC_DRAW);
    const corners = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    // Each segment is 6 uint16s (from x, y, to x, y, and when in the drawing in it starts and ends); a tier's VAO starts at its first segment.
    const tiers = tierEnds.map((end, tier) => {
      const first = tier === 0 ? 0 : tierEnds[tier - 1]!;
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, corners);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      for (const [location, offset] of [[1, 0], [2, 4], [3, 8]] as const) {
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, 2, gl.UNSIGNED_SHORT, true, 12, first * 12 + offset);
        gl.vertexAttribDivisor(location, 1);
      }
      return { vao, count: end - first };
    });
    gl.bindVertexArray(this.pointsVao);
    this.roadLines = { tiers };
    this.requestRender();
  }

  /** How much of each road tier shows at this scale, 0–1 (CONFIG.roadTiers). */
  roadTiersShown() {
    const metresPerPixel = this.metresPerPixel();
    return Object.values(CONFIG.roadTiers).map(({ fadeFrom, fadeTo }) => fadeIn(metresPerPixel, fadeFrom, fadeTo));
  }

  /** Draws the roads into their own target, which the composite lays over the map where it's darker. */
  private drawRoads(targets: NonNullable<Renderer["targets"]>) {
    const { gl, roadLines, roadProgram, camera } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.roads.framebuffer);
    gl.viewport(0, 0, targets.roads.width, targets.roads.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    // Between lots, the streets show for themselves, so their lines go as the lots come in.
    const left = 1 - this.lotsShown();
    if (!roadLines || !(USER.roads ?? true) || left === 0 || this.roadsDrawn === 0) return;
    gl.useProgram(roadProgram.program);
    gl.uniform2f(roadProgram.uniforms.u_viewport!, targets.roads.width, targets.roads.height);
    gl.uniform2f(roadProgram.uniforms.u_center!, camera.x, camera.y);
    gl.uniform2f(roadProgram.uniforms.u_scale!, 2 * this.fill[0] * camera.zoom, 2 * this.fill[1] * camera.zoom);
    gl.uniform1f(roadProgram.uniforms.u_drawn!, this.roadsDrawn);
    gl.enable(gl.BLEND);
    // Where roads cross, the brighter one shows rather than the two adding up.
    gl.blendEquation(gl.MAX);
    const shown = this.roadTiersShown().map((share) => share * left);
    const ratio = window.devicePixelRatio || 1;
    Object.values(CONFIG.roadTiers).forEach(({ brightness, width }, tier) => {
      const lines = roadLines.tiers[tier];
      if (!shown[tier] || !lines || width <= 0) return;
      // Lines under a device pixel are drawn at 1 pixel, fainter by the share of it they'd cover.
      const deviceWidth = width * ratio;
      gl.uniform1f(roadProgram.uniforms.u_halfWidth!, Math.max(deviceWidth, 1) / 2);
      gl.uniform1f(roadProgram.uniforms.u_brightness!, brightness * shown[tier]! * Math.min(1, deviceWidth));
      gl.bindVertexArray(lines.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, lines.count);
    });
    gl.blendEquation(gl.FUNC_ADD);
    gl.bindVertexArray(this.pointsVao);
  }

  /** How overlapping points show. Classes have no average, so there it's a random one. */
  private stacking(variable: VariableKey): Stacking {
    const wanted = CONFIG.pointStacking as Stacking;
    return wanted === "average" && (isClassed(variable) || !this.hasFloatTargets) ? "random" : wanted;
  }

  /** Every parcel index in drawing order, as an element buffer: scattered, or by value, lowest first. */
  private orderBuffer(variable: VariableKey | "random") {
    const existing = this.orderBuffers[variable];
    if (existing) return existing;
    const n = this.meta.count;
    const values = variable === "random" ? Uint32Array.from({ length: n }, (_, i) => scatter(i)) : this.parcels!.values[variable];
    // value × 2^22 + index stays an exact integer in a double (values < 2^31, n < 2^22),
    // so one numeric sort orders by value and keeps the index.
    const keys = new Float64Array(n);
    // Decimal values (lot sizes in acres) sort by hundred-thousandths, under half a ft².
    const scale = values instanceof Float32Array ? DECIMAL_SCALE : 1;
    for (let i = 0; i < n; i++) keys[i] = Math.round(values[i]! * scale) * 4194304 + i;
    keys.sort();
    const order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[i] = keys[i]! % 4194304;
    const { gl } = this;
    const buffer = gl.createBuffer()!;
    gl.bindVertexArray(this.pointsVao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, order, gl.STATIC_DRAW);
    this.orderBuffers[variable] = buffer;
    return buffer;
  }

  private uniform(name: string) {
    if (!this.uniforms.has(name)) this.uniforms.set(name, this.gl.getUniformLocation(this.program, name));
    return this.uniforms.get(name)!;
  }

  /** Sizes the canvas to its element and works out the home view's fill. */
  resize(width: number, height: number) {
    const ratio = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(width * ratio));
    this.canvas.height = Math.max(1, Math.round(height * ratio));
    const plotAspect = width / Math.max(1, height);
    const fill = CONFIG.mapFill;
    this.fill = plotAspect > this.dataAspect
      ? [(fill * this.dataAspect) / plotAspect, fill]
      : [fill, (fill * plotAspect) / this.dataAspect];
    this.createTargets();
    this.requestRender();
  }

  private createTargets() {
    const { gl } = this;
    for (const t of Object.values(this.targets ?? {})) {
      gl.deleteFramebuffer(t.framebuffer);
      gl.deleteTexture(t.texture);
    }
    if (this.sums) {
      gl.deleteFramebuffer(this.sums.framebuffer);
      gl.deleteTexture(this.sums.texture);
      this.sums = null;
    }
    const target = (divisor: number, format: number = gl.RGBA8): Target => {
      const width = Math.max(1, Math.ceil(this.canvas.width / divisor));
      const height = Math.max(1, Math.ceil(this.canvas.height / divisor));
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const framebuffer = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      return { framebuffer, texture, width, height };
    };
    this.targets = {
      scene: target(1), nearA: target(4), nearB: target(4), farA: target(16), farB: target(16), roads: target(1),
    };
    if (this.hasFloatTargets) this.sums = target(1, gl.RGBA16F);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  requestRender() {
    if (!this.frame) this.frame = requestAnimationFrame(() => this.draw());
  }

  private updateColors(variable: VariableKey) {
    const colors = rampColors(variable);
    const key = colors.join(";");
    if (key === this.colorKey) return;
    this.colorKey = key;
    const pixels = new Uint8Array(colors.length * 4);
    colors.forEach((c, i) => pixels.set([c[0]!, c[1]!, c[2]!, 255], i * 4));
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.colorTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, colors.length, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  }

  private updateUses(mask: Uint8Array) {
    if (mask === this.useMask) return;
    this.useMask = mask;
    const { gl } = this;
    const pixels = new Uint8Array(mask.length);
    mask.forEach((m, i) => (pixels[i] = m ? 255 : 0));
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.useTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, mask.length, 1, 0, gl.RED, gl.UNSIGNED_BYTE, pixels);
  }

  /** Sorts the other variables' draw orders in idle moments, so switching later is instant. */
  private prepareOrders() {
    const idle = window.requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 200));
    idle(() => {
      void this.picker; // so the first zoom in doesn't wait for it
      // Only highest-on-top needs an order per variable.
      const next = CONFIG.pointStacking === "highest" ? VARIABLES.find((key) => !this.orderBuffers[key]) : "random";
      if (!next || this.orderBuffers[next]) return;
      this.orderBuffer(next);
      this.prepareOrders();
    });
  }

  private draw() {
    this.frame = 0;
    const { gl, state, camera, targets } = this;
    if (!targets) return;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(CONFIG.background.slice(i, i + 2), 16) / 255);
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.scene.framebuffer);
    gl.viewport(0, 0, targets.scene.width, targets.scene.height);
    // Transparent, so the composite can put the points over the hillshade.
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (state && this.parcels) this.drawParcels(state, this.parcels, camera, targets.scene);
    this.drawRoads(targets);
    this.drawGlow(targets, [r!, g!, b!]);
    if (state && this.parcels && this.parcelsShown === 1 && !this.isPreparing) {
      this.isPreparing = true;
      this.prepareOrders();
    }
  }

  /** The points, and zoomed in the lots over them. */
  private drawParcels(state: MapState, parcels: Parcels, camera: Camera, scene: Target) {
    const { gl, lots, lotLayer } = this;
    const metresPerPixel = this.metresPerPixel();
    if (metresPerPixel > NEAR_SCALE) {
      this.near = null;
      const stacking = this.stacking(state.variable);
      const order = stacking === "average" ? null : this.orderBuffer(stacking === "random" ? "random" : state.variable);
      return this.drawPoints(state, camera, order, [{ first: 0, count: this.meta.count, opacity: 1 }], scene);
    }

    const shown = this.lotsShown();
    let tiles: { tile: LotTile; shown: number }[] = [];
    if (lots && metresPerPixel <= CONFIG.lotsLoadFrom) {
      const now = performance.now();
      tiles = lots.update(this.viewBox()).map((tile) => {
        const arrived = Math.min(1, (now - tile.arrived) / TILE_FADE_MS);
        if (arrived < 1) this.requestRender();
        else if (!tile.isReady) {
          lots.markReady(tile);
          this.onLotsReady();
        }
        return { tile, shown: arrived * shown };
      });
    }

    const [covered, waiting, loose] = this.nearPoints(state).counts;
    this.drawPoints(state, camera, this.nearBuffer, [
      { first: 0, count: covered, opacity: 1 - shown },
      { first: covered, count: waiting, opacity: 1 },
    ], scene);
    if (lotLayer && shown > 0) {
      const style = variableStyle(state.variable);
      const ratio = window.devicePixelRatio || 1;
      lotLayer.draw(
        tiles, state, parcels.values[state.variable], camera,
        [2 * this.fill[0] * camera.zoom, 2 * this.fill[1] * camera.zoom],
        [scene.width, scene.height],
        {
          isLog: style.scale === "log",
          ramp: state.ramp ?? [style.rampMin, style.rampMax],
          colorUnit: 4,
          opacity: CONFIG.lotOpacity,
          gapWidth: CONFIG.lotGapWidth * ratio,
          gapOpacity: fadeIn(metresPerPixel, CONFIG.lotGapFadeFrom, CONFIG.lotGapFadeTo),
        },
      );
    }
    // Parcels with no lot sit on top, so the lots around them can't hide them.
    if (loose) this.drawPoints(state, camera, this.nearBuffer, [{ first: covered + waiting, count: loose, opacity: 1 }], scene, false);
    gl.bindVertexArray(this.pointsVao);
  }

  /** Gathers the shown parcels around the view, unless the last ones still do. */
  private nearPoints(state: MapState): NearPoints {
    const { gl, lots, near } = this;
    const view = this.viewBox();
    const lotsVersion = lots?.version ?? 0;
    const stacking = this.stacking(state.variable);
    if (
      near && near.state === state && near.stacking === stacking && near.lotsVersion === lotsVersion &&
      near.box[0] <= view[0] && near.box[1] <= view[1] && near.box[2] >= view[2] && near.box[3] >= view[3] &&
      near.box[2] - near.box[0] < 4 * (view[2] - view[0])
    ) return near;
    const box = this.viewBox(NEAR_MARGIN);
    const found = this.picker.within(box).filter((i) => isShown(this.parcels!, state, i));
    const values = this.parcels!.values[state.variable];
    // As in orderBuffer: a number that sorts into drawing order and keeps the parcel's index.
    const scale = values instanceof Float32Array ? DECIMAL_SCALE : 1;
    const rank = stacking === "highest" ? (i: number) => Math.round(values[i]! * scale) : scatter;
    const keys = Float64Array.from(found, (i) => rank(i) * 4194304 + i).sort();
    const runs: number[][] = [[], [], []];
    for (const key of keys) {
      const i = key % 4194304;
      runs[lots?.covered[i] ? 0 : lots?.loose[i] ? 2 : 1]!.push(i);
    }
    gl.bindVertexArray(this.pointsVao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.nearBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint32Array.from(runs.flat()), gl.DYNAMIC_DRAW);
    const counts = runs.map((run) => run.length) as [number, number, number];
    return (this.near = { state, stacking, box, lotsVersion, counts });
  }

  /**
   * Draws runs of an index buffer (or of the parcels as they come) as points into the scene.
   * Averaged points add up in their own target first, and replace what's in the scene.
   */
  private drawPoints(
    state: MapState,
    camera: Camera,
    order: WebGLBuffer | null,
    runs: { first: number; count: number; opacity: number }[],
    scene: Target,
    canAverage = true,
  ) {
    const { gl } = this;
    const sums = canAverage && this.stacking(state.variable) === "average" ? this.sums : null;
    if (sums) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, sums.framebuffer);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    gl.useProgram(this.program);
    gl.bindVertexArray(this.pointsVao);
    gl.enable(gl.BLEND);

    this.updateColors(state.variable);
    this.updateUses(state.useMask);
    const style = variableStyle(state.variable);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.valueBuffers[state.variable]);
    const valueLocation = gl.getAttribLocation(this.program, "a_value");
    gl.enableVertexAttribArray(valueLocation);
    const column = this.parcels!.values[state.variable];
    const valueType = column instanceof Float32Array ? gl.FLOAT : column instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    gl.vertexAttribPointer(valueLocation, 1, valueType, false, 0, 0);

    const ratio = window.devicePixelRatio || 1;
    const size = Math.min(CONFIG.pointSizeMax, pointSize() * camera.zoom ** CONFIG.pointGrowth);
    // Points under a device pixel are drawn at 1 pixel, fainter by the share of it they'd cover.
    const deviceSize = size * ratio;
    const coverage = Math.min(1, deviceSize * deviceSize);
    gl.uniform2f(this.uniform("u_center"), camera.x, camera.y);
    gl.uniform2f(this.uniform("u_scale"), 2 * this.fill[0] * camera.zoom, 2 * this.fill[1] * camera.zoom);
    gl.uniform1f(this.uniform("u_pointSize"), Math.max(1, deviceSize));
    gl.uniform1i(this.uniform("u_round"), size >= CONFIG.roundPointsFrom ? 1 : 0);
    gl.uniform1i(this.uniform("u_log"), style.scale === "log" ? 1 : 0);
    gl.uniform2f(this.uniform("u_ramp"), ...(state.ramp ?? [style.rampMin, style.rampMax] as const));
    gl.uniform2f(this.uniform("u_range"), state.range[0], state.range[1]);
    gl.uniform1i(this.uniform("u_city"), state.city);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.colorTexture);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.useTexture);
    gl.uniform1i(this.uniform("u_colors"), 4);
    gl.uniform1i(this.uniform("u_uses"), 5);
    gl.uniform1i(this.uniform("u_average"), sums ? 1 : 0);
    if (order) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, order);
    for (const { first, count, opacity } of runs) {
      if (!count || opacity <= 0) continue;
      gl.uniform1f(this.uniform("u_opacity"), pointOpacity() * coverage * opacity);
      if (order) gl.drawElements(gl.POINTS, count, gl.UNSIGNED_INT, first * 4);
      else gl.drawArrays(gl.POINTS, first, count);
    }
    if (!sums) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.framebuffer);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.BLEND);
    gl.useProgram(this.average.program);
    gl.bindVertexArray(this.emptyVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sums.texture);
    gl.uniform1i(this.average.uniforms.u_sums!, 0);
    gl.uniform1i(this.average.uniforms.u_colors!, 4);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.BLEND);
    gl.bindVertexArray(this.pointsVao);
  }

  private drawGlow(targets: NonNullable<Renderer["targets"]>, background: number[]) {
    const { gl, downsample, blur, composite } = this;
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.emptyVao);
    gl.activeTexture(gl.TEXTURE0);
    const run = (target: Target | null) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target?.framebuffer ?? null);
      gl.viewport(0, 0, target?.width ?? this.canvas.width, target?.height ?? this.canvas.height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const shrink = (source: Target, target: Target) => {
      gl.useProgram(downsample.program);
      gl.bindTexture(gl.TEXTURE_2D, source.texture);
      gl.uniform1i(downsample.uniforms.u_source!, 0);
      gl.uniform2f(downsample.uniforms.u_texel!, 1 / source.width, 1 / source.height);
      run(target);
    };
    const soften = (main: Target, spare: Target) => {
      gl.useProgram(blur.program);
      gl.uniform1i(blur.uniforms.u_source!, 0);
      gl.bindTexture(gl.TEXTURE_2D, main.texture);
      gl.uniform2f(blur.uniforms.u_step!, 1 / main.width, 0);
      run(spare);
      gl.bindTexture(gl.TEXTURE_2D, spare.texture);
      gl.uniform2f(blur.uniforms.u_step!, 0, 1 / main.height);
      run(main);
    };
    const glowing = CONFIG.glowNear > 0 || CONFIG.glowFar > 0;
    // Filled lots are far brighter than points, so they take less glow to keep their colours true.
    const glow = 1 + (CONFIG.lotGlow - 1) * this.lotsShown();
    if (glowing) {
      shrink(targets.scene, targets.nearA);
      shrink(targets.nearA, targets.farA);
      soften(targets.nearA, targets.nearB);
      soften(targets.farA, targets.farB);
    }
    gl.useProgram(composite.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, targets.scene.texture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, targets.nearA.texture);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, targets.farA.texture);
    gl.uniform1i(composite.uniforms.u_scene!, 0);
    gl.activeTexture(gl.TEXTURE9);
    gl.bindTexture(gl.TEXTURE_2D, targets.roads.texture);
    gl.uniform1i(composite.uniforms.u_roads!, 9);
    gl.uniform1f(composite.uniforms.u_parcels!, this.parcelsShown);
    gl.uniform1i(composite.uniforms.u_near!, 1);
    gl.uniform1i(composite.uniforms.u_far!, 2);
    gl.uniform1f(composite.uniforms.u_nearGlow!, glowing ? CONFIG.glowNear * glow * this.parcelsShown : 0);
    gl.uniform1f(composite.uniforms.u_farGlow!, glowing ? CONFIG.glowFar * glow * this.parcelsShown : 0);
    gl.uniform3f(composite.uniforms.u_background!, background[0]!, background[1]!, background[2]!);
    const weights = this.hillWeights();
    gl.uniform1i(composite.uniforms.u_hasHill!, weights ? 1 : 0);
    if (weights && this.hillInfo) {
      const units = [3, 6, 7];
      this.hillTextures.forEach((texture, i) => {
        gl.activeTexture(gl.TEXTURE0 + units[i]!);
        // An unloaded level has no weight; any texture fills its slot.
        gl.bindTexture(gl.TEXTURE_2D, texture ?? this.maskTexture);
        gl.uniform1i(composite.uniforms[`u_hill${i}`]!, units[i]!);
      });
      gl.activeTexture(gl.TEXTURE8);
      gl.bindTexture(gl.TEXTURE_2D, this.maskTexture);
      gl.uniform1i(composite.uniforms.u_mask!, 8);
      gl.uniform3f(composite.uniforms.u_hillWeights!, ...weights);
      gl.uniform4f(composite.uniforms.u_hillExtent!, ...(this.hillInfo.extent as [number, number, number, number]));
      gl.uniform2f(composite.uniforms.u_center!, this.camera.x, this.camera.y);
      gl.uniform2f(composite.uniforms.u_scale!, 2 * this.fill[0] * this.camera.zoom, 2 * this.fill[1] * this.camera.zoom);
      gl.uniform1f(composite.uniforms.u_flat!, this.hillInfo.flat / 255);
      gl.uniform1f(composite.uniforms.u_ground!, CONFIG.hillshadeGround / 255);
      gl.uniform1f(composite.uniforms.u_shadow!, CONFIG.hillshadeShadow);
      gl.uniform1f(composite.uniforms.u_highlight!, CONFIG.hillshadeHighlight / 255);
      gl.uniform1f(composite.uniforms.u_relief!, this.reliefShown());
      gl.uniform1f(composite.uniforms.u_hillOpacity!, CONFIG.hillshadeOpacity * this.hillshadeShown);
    }
    run(null);
    gl.activeTexture(gl.TEXTURE0);
  }
}
