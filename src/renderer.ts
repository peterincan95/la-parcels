/**
 * WebGL2 point map. Each parcel is a translucent point coloured by the chosen
 * variable. Points are drawn in order of value, lowest first, so the highest
 * values sit on top wherever points overlap, and overlapping points blend.
 */
import { CONFIG } from "./config.js";
import { COLORMAPS } from "./colormaps.js";
import { VARIABLES, type Parcels, type VariableKey } from "./data";
import type { Scale } from "./selection";
import { USER } from "./userSettings";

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
out vec4 color;

void main() {
  if (u_round && length(gl_PointCoord - 0.5) > 0.5) discard;
  color = vec4(texture(u_colors, vec2(v_t, 0.5)).rgb, u_opacity);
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

const COMPOSITE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_scene;
uniform sampler2D u_near;
uniform sampler2D u_far;
uniform float u_nearGlow;
uniform float u_farGlow;
uniform vec3 u_background;
out vec4 color;
float noise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  // Glow is light the points add over the background, so the background itself doesn't glow.
  vec3 scene = texture(u_scene, v_uv).rgb;
  vec3 near = clamp((texture(u_near, v_uv).rgb - u_background) * u_nearGlow, 0.0, 1.0);
  vec3 far = clamp((texture(u_far, v_uv).rgb - u_background) * u_farGlow, 0.0, 1.0);
  vec3 rgb = 1.0 - (1.0 - scene) * (1.0 - near) * (1.0 - far);
  rgb += (noise(gl_FragCoord.xy) - 0.5) / 255.0;
  color = vec4(rgb, 1.0);
}`;

interface Target {
  framebuffer: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
}

interface Pass {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "");
  return shader;
}

/** A variable's style: CONFIG's, with the visitor's ramp choice from the settings panel. */
export const variableStyle = (key: VariableKey) => ({
  ...(CONFIG.variables[key] as {
    colormap: string;
    reverseColormap: boolean;
    scale: Scale;
    rampMin: number;
    rampMax: number;
  }),
  ...USER.ramps[key],
});

export const pointSize = () => USER.pointSize ?? CONFIG.pointSize;
export const pointOpacity = () => USER.pointOpacity ?? CONFIG.pointOpacity;

/** The ramp's 64 colours, low to high, as [r, g, b] 0–255. */
export function rampColors(key: VariableKey) {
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
  private targets: Record<"scene" | "nearA" | "nearB" | "farA" | "farB", Target> | null = null;
  private uniforms = new Map<string, WebGLUniformLocation | null>();
  private valueBuffers = {} as Record<VariableKey, WebGLBuffer>;
  /** Each variable's draw order (parcel indices, lowest value first), made when first needed. */
  private orderBuffers: Partial<Record<VariableKey, WebGLBuffer>> = {};
  private isPreparing = false;
  private colorTexture: WebGLTexture;
  private useTexture: WebGLTexture;
  private colorKey = "";
  private useMask: Uint8Array | null = null;
  private frame = 0;
  private dataAspect: number;
  /** How much of the map's width and height the county covers at the home view. */
  fill: [number, number] = [1, 1];
  camera: Camera = { zoom: 1, x: 0.5, y: 0.5 };
  state: MapState | null = null;

  constructor(private canvas: HTMLCanvasElement, private parcels: Parcels) {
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
    const pass = (fragment: string, names: string[]): Pass => {
      const p = gl.createProgram()!;
      gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, FULLSCREEN_VERTEX));
      gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fragment));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "");
      return { program: p, uniforms: Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)])) };
    };
    this.downsample = pass(DOWNSAMPLE_FRAGMENT, ["u_source", "u_texel"]);
    this.blur = pass(BLUR_FRAGMENT, ["u_source", "u_step"]);
    this.composite = pass(COMPOSITE_FRAGMENT, ["u_scene", "u_near", "u_far", "u_nearGlow", "u_farGlow", "u_background"]);
    this.emptyVao = gl.createVertexArray()!;
    this.pointsVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.pointsVao);

    const [lon0, lat0, lon1, lat1] = parcels.meta.bounds;
    const midLat = ((lat0 + lat1) / 2) * (Math.PI / 180);
    this.dataAspect = ((lon1 - lon0) * Math.cos(midLat)) / (lat1 - lat0);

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

  /** Parcel indices sorted by the variable's value, lowest first, as an element buffer. */
  private orderBuffer(variable: VariableKey) {
    const existing = this.orderBuffers[variable];
    if (existing) return existing;
    const values = this.parcels.values[variable];
    const n = values.length;
    // value × 2^22 + index stays an exact integer in a double (values < 2^31, n < 2^22),
    // so one numeric sort orders by value and keeps the index.
    const keys = new Float64Array(n);
    for (let i = 0; i < n; i++) keys[i] = values[i]! * 4194304 + i;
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
    const target = (divisor: number): Target => {
      const width = Math.max(1, Math.ceil(this.canvas.width / divisor));
      const height = Math.max(1, Math.ceil(this.canvas.height / divisor));
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const framebuffer = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      return { framebuffer, texture, width, height };
    };
    this.targets = { scene: target(1), nearA: target(4), nearB: target(4), farA: target(16), farB: target(16) };
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  requestRender() {
    if (!this.frame) this.frame = requestAnimationFrame(() => this.draw());
  }

  private updateColors(variable: VariableKey) {
    const style = variableStyle(variable);
    const key = `${style.colormap}:${style.reverseColormap}`;
    if (key === this.colorKey) return;
    this.colorKey = key;
    const colors = rampColors(variable);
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
    const next = VARIABLES.find((key) => !this.orderBuffers[key]);
    if (!next) return;
    const idle = window.requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 200));
    idle(() => {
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
    gl.clearColor(r!, g!, b!, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (state) this.drawPoints(state, camera);
    this.drawGlow(targets, [r!, g!, b!]);
    if (state && !this.isPreparing) {
      this.isPreparing = true;
      this.prepareOrders();
    }
  }

  private drawPoints(state: MapState, camera: Camera) {
    const { gl } = this;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.pointsVao);
    gl.enable(gl.BLEND);

    this.updateColors(state.variable);
    this.updateUses(state.useMask);
    const style = variableStyle(state.variable);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.valueBuffers[state.variable]);
    const valueLocation = gl.getAttribLocation(this.program, "a_value");
    gl.enableVertexAttribArray(valueLocation);
    const valueType = this.parcels.values[state.variable] instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    gl.vertexAttribPointer(valueLocation, 1, valueType, false, 0, 0);

    const ratio = window.devicePixelRatio || 1;
    const size = Math.min(CONFIG.pointSizeMax, pointSize() * camera.zoom ** CONFIG.pointGrowth);
    // Points under a device pixel are drawn at 1 pixel, fainter by the share of it they'd cover.
    const deviceSize = size * ratio;
    const coverage = Math.min(1, deviceSize * deviceSize);
    gl.uniform2f(this.uniform("u_center"), camera.x, camera.y);
    gl.uniform2f(this.uniform("u_scale"), 2 * this.fill[0] * camera.zoom, 2 * this.fill[1] * camera.zoom);
    gl.uniform1f(this.uniform("u_pointSize"), Math.max(1, deviceSize));
    gl.uniform1f(this.uniform("u_opacity"), pointOpacity() * coverage);
    gl.uniform1i(this.uniform("u_round"), size >= CONFIG.roundPointsFrom ? 1 : 0);
    gl.uniform1i(this.uniform("u_log"), style.scale === "log" ? 1 : 0);
    gl.uniform2f(this.uniform("u_ramp"), style.rampMin, style.rampMax);
    gl.uniform2f(this.uniform("u_range"), state.range[0], state.range[1]);
    gl.uniform1i(this.uniform("u_city"), state.city);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.colorTexture);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.useTexture);
    gl.uniform1i(this.uniform("u_colors"), 4);
    gl.uniform1i(this.uniform("u_uses"), 5);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.orderBuffer(state.variable));
    gl.drawElements(gl.POINTS, this.parcels.meta.count, gl.UNSIGNED_INT, 0);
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
    gl.uniform1i(composite.uniforms.u_near!, 1);
    gl.uniform1i(composite.uniforms.u_far!, 2);
    gl.uniform1f(composite.uniforms.u_nearGlow!, glowing ? CONFIG.glowNear : 0);
    gl.uniform1f(composite.uniforms.u_farGlow!, glowing ? CONFIG.glowFar : 0);
    gl.uniform3f(composite.uniforms.u_background!, background[0]!, background[1]!, background[2]!);
    run(null);
    gl.activeTexture(gl.TEXTURE0);
  }
}
