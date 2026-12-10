/**
 * Draws the lot polygons into the renderer's scene. Each lot is filled with its value's
 * colour, then a thin gap is cut along every edge, so neighbours of one colour still read
 * as separate lots and the ground shows between them.
 *
 * Positions stay relative to their tile's corner, whose own offset from the camera is worked
 * out in double precision, so lots don't jitter at the closest zooms.
 */
import { createPass, type Pass } from "./gl";
import type { Lots, LotTile } from "./lots";
import type { Camera, MapState } from "./renderer";

const VALUES_WIDTH = 1024;
/** Texture unit for a tile's values. */
const VALUES_UNIT = 10;

// A lot's value comes from its tile's texture: 0 hides the lot.
const COMMON = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform vec2 u_offset;  // the tile's corner from the camera, as a share of the data
uniform vec2 u_unit;    // a grid unit, as a share of the data
uniform vec2 u_scale;
uniform sampler2D u_values;
float valueOf(uint lot) {
  return texelFetch(u_values, ivec2(int(lot % ${VALUES_WIDTH}u), int(lot / ${VALUES_WIDTH}u)), 0).r;
}
vec2 place(vec2 p) { return (p * u_unit + u_offset) * u_scale; }
const vec4 NOWHERE = vec4(2.0, 2.0, 2.0, 1.0);
`;

const FILL_VERTEX = `${COMMON}
layout(location = 0) in vec2 a_pos;
layout(location = 1) in uint a_lot;
uniform bool u_log;
uniform vec2 u_ramp;
out float v_t;
void main() {
  float value = valueOf(a_lot & 0x7fffffffu);
  v_t = 0.0;
  if (value <= 0.0) { gl_Position = NOWHERE; return; }
  float t = u_log
    ? (log(value) - log(u_ramp.x)) / (log(u_ramp.y) - log(u_ramp.x))
    : (value - u_ramp.x) / (u_ramp.y - u_ramp.x);
  v_t = clamp(t, 0.0, 1.0);
  gl_Position = vec4(place(a_pos), 0.0, 1.0);
}`;

const FILL_FRAGMENT = `#version 300 es
precision highp float;
in float v_t;
uniform sampler2D u_colors;
uniform float u_opacity;
out vec4 color;
void main() { color = vec4(texture(u_colors, vec2(v_t, 0.5)).rgb, u_opacity); }`;

// Each edge is a thin quad, as the roads are, with soft sides. It takes away what's there.
const EDGE_VERTEX = `${COMMON}
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec2 a_from;
layout(location = 2) in vec2 a_to;
layout(location = 3) in uint a_lot;
uniform vec2 u_viewport;
uniform float u_halfWidth;
out float v_across;
void main() {
  v_across = 0.0;
  // The top bit marks a ring's last vertex: the next one belongs to another ring.
  if ((a_lot & 0x80000000u) != 0u || valueOf(a_lot) <= 0.0) { gl_Position = NOWHERE; return; }
  vec2 half_viewport = 0.5 * u_viewport;
  vec2 from = place(a_from) * half_viewport;
  vec2 to = place(a_to) * half_viewport;
  vec2 along = to - from;
  float len = length(along);
  vec2 dir = len > 0.0 ? along / len : vec2(1.0, 0.0);
  vec2 normal = vec2(-dir.y, dir.x);
  float reach = u_halfWidth + 0.5;
  v_across = a_corner.y * reach;
  gl_Position = vec4((mix(from, to, a_corner.x) + normal * v_across) / half_viewport, 0.0, 1.0);
}`;

const EDGE_FRAGMENT = `#version 300 es
precision highp float;
uniform float u_halfWidth;
uniform float u_opacity;
in float v_across;
out vec4 color;
void main() { color = vec4(0.0, 0.0, 0.0, u_opacity * clamp(u_halfWidth + 0.5 - abs(v_across), 0.0, 1.0)); }`;

const PLACE_UNIFORMS = ["u_offset", "u_unit", "u_scale", "u_values"];

interface Drawn {
  vertices: WebGLBuffer;
  triangles: WebGLBuffer;
  fill: WebGLVertexArrayObject;
  edges: WebGLVertexArrayObject;
  values: WebGLTexture;
  /** The state the values were worked out for. */
  state: MapState | null;
}

export interface LotStyle {
  isLog: boolean;
  ramp: [number, number];
  /** Texture unit holding the ramp's colours. */
  colorUnit: number;
  opacity: number;
  /** The gap's width, device px, and how fully it's cut, 0–1. */
  gapWidth: number;
  gapOpacity: number;
}

export class LotLayer {
  private fill: Pass;
  private edges: Pass;
  private corners: WebGLBuffer;
  private drawn = new Map<LotTile, Drawn>();

  constructor(private gl: WebGL2RenderingContext, private lots: Lots) {
    this.fill = createPass(gl, FILL_VERTEX, FILL_FRAGMENT, [...PLACE_UNIFORMS, "u_log", "u_ramp", "u_colors", "u_opacity"]);
    this.edges = createPass(gl, EDGE_VERTEX, EDGE_FRAGMENT, [...PLACE_UNIFORMS, "u_viewport", "u_halfWidth", "u_opacity"]);
    this.corners = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    lots.onDrop = (tile) => this.drop(tile);
  }

  private upload(tile: LotTile): Drawn {
    const { gl } = this;
    const vertices = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, tile.vertices, gl.STATIC_DRAW);

    const fill = gl.createVertexArray()!;
    gl.bindVertexArray(fill);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 12, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, 12, 8);
    const triangles = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triangles);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, tile.triangles, gl.STATIC_DRAW);

    // An edge runs from each vertex to the next, so both ends read the same buffer.
    const edges = gl.createVertexArray()!;
    gl.bindVertexArray(edges);
    for (const [location, offset] of [[1, 0], [2, 12]] as const) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 12, offset);
      gl.vertexAttribDivisor(location, 1);
    }
    gl.enableVertexAttribArray(3);
    gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_INT, 12, 8);
    gl.vertexAttribDivisor(3, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    const values = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + VALUES_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, values);
    for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, filter, gl.NEAREST);
    const drawn = { vertices, triangles, fill, edges, values, state: null };
    this.drawn.set(tile, drawn);
    return drawn;
  }

  /** Binds a tile's values, working them out again after the variable, menus or filter change. */
  private bindValues(tile: LotTile, drawn: Drawn, state: MapState, column: ArrayLike<number>) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + VALUES_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, drawn.values);
    if (drawn.state === state) return;
    drawn.state = state;
    const count = tile.lotStart.length - 1;
    const height = Math.max(1, Math.ceil(count / VALUES_WIDTH));
    const pixels = new Float32Array(VALUES_WIDTH * height);
    for (let lot = 0; lot < count; lot++) {
      const i = this.lots.best({ tile, lot }, state);
      if (i >= 0) pixels[lot] = column[i]!;
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, VALUES_WIDTH, height, 0, gl.RED, gl.FLOAT, pixels);
  }

  private drop(tile: LotTile) {
    const drawn = this.drawn.get(tile);
    if (!drawn) return;
    const { gl } = this;
    gl.deleteBuffer(drawn.vertices);
    gl.deleteBuffer(drawn.triangles);
    gl.deleteVertexArray(drawn.fill);
    gl.deleteVertexArray(drawn.edges);
    gl.deleteTexture(drawn.values);
    this.drawn.delete(tile);
  }

  /** Draws into the bound framebuffer. `tiles` come with how far each has faded in, 0–1. */
  draw(
    tiles: { tile: LotTile; shown: number }[],
    state: MapState,
    column: ArrayLike<number>,
    camera: Camera,
    scale: [number, number],
    viewport: [number, number],
    style: LotStyle,
  ) {
    const { gl, fill, edges } = this;
    const [gx, gy] = this.lots.grid;
    const ready = tiles.filter(({ shown }) => shown > 0).map((t) => ({ ...t, drawn: this.drawn.get(t.tile) ?? this.upload(t.tile) }));
    if (!ready.length) return;
    const setUp = (pass: Pass) => {
      gl.useProgram(pass.program);
      gl.uniform2f(pass.uniforms.u_unit!, 1 / gx, 1 / gy);
      gl.uniform2f(pass.uniforms.u_scale!, ...scale);
      gl.uniform1i(pass.uniforms.u_values!, VALUES_UNIT);
    };
    const placeTile = (pass: Pass, tile: LotTile) => gl.uniform2f(pass.uniforms.u_offset!, tile.x / gx - camera.x, tile.y / gy - camera.y);

    gl.enable(gl.BLEND);
    setUp(fill);
    gl.uniform1i(fill.uniforms.u_log!, style.isLog ? 1 : 0);
    gl.uniform2f(fill.uniforms.u_ramp!, ...style.ramp);
    gl.uniform1i(fill.uniforms.u_colors!, style.colorUnit);
    for (const { tile, shown, drawn } of ready) {
      this.bindValues(tile, drawn, state, column);
      placeTile(fill, tile);
      gl.uniform1f(fill.uniforms.u_opacity!, style.opacity * shown);
      gl.bindVertexArray(drawn.fill);
      gl.drawElements(gl.TRIANGLES, tile.triangles.length, gl.UNSIGNED_INT, 0);
    }

    if (style.gapWidth <= 0 || style.gapOpacity <= 0) return;
    setUp(edges);
    gl.uniform2f(edges.uniforms.u_viewport!, ...viewport);
    gl.uniform1f(edges.uniforms.u_halfWidth!, Math.max(1, style.gapWidth) / 2);
    gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
    for (const { tile, shown, drawn } of ready) {
      this.bindValues(tile, drawn, state, column);
      placeTile(edges, tile);
      gl.uniform1f(edges.uniforms.u_opacity!, style.gapOpacity * Math.min(1, style.gapWidth) * shown);
      gl.bindVertexArray(drawn.edges);
      // The last vertex closes the last ring, so no edge starts there.
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, tile.vertices.byteLength / 12 - 1);
    }
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
}
