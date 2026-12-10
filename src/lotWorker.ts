/**
 * Fetches and unpacks lot tiles off the main thread, so panning stays smooth: a range
 * request into lots.bin, inflating, decoding (scripts/prep_lots.py describes the format)
 * and splitting the polygons into triangles.
 */
import earcut from "earcut";

export interface TileRequest {
  id: number;
  url: string;
  offset: number;
  length: number;
}

export interface TileShapes {
  /**
   * 12 bytes a vertex: x and y (float32, in grid units from the tile's corner), then its lot
   * (uint32). Each ring ends with a copy of its first vertex, marked with RING_END.
   */
  vertices: ArrayBuffer;
  triangles: Uint32Array;
  /** Where each ring starts in the vertices, with one more entry for the end. */
  ringStart: Uint32Array;
  /** Where each lot starts in the rings. */
  lotStart: Uint32Array;
  /** Where each lot starts in the parcels. */
  memberStart: Uint32Array;
  /** Parcel numbers, lot by lot. */
  members: Uint32Array;
  /** Each lot's x0, y0, x1, y1. */
  boxes: Float32Array;
}

export type TileReply = { id: number; shapes: TileShapes } | { id: number; error: string };

/** Marks a ring's closing vertex, from which no edge starts. */
const RING_END = 0x80000000;

// A server that ignores range requests sends the whole file: then it's kept and cut up here.
// The first request finds out which, and the others wait for it.
let whole: Promise<ArrayBuffer | null> | null = null;

async function ranged(url: string, offset: number, length: number) {
  const response = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return { isWhole: response.status !== 206, buffer: await response.arrayBuffer() };
}

async function fetchTile({ url, offset, length }: TileRequest) {
  let bytes: ArrayBuffer | null = null;
  if (!whole) {
    const first = ranged(url, offset, length);
    whole = first.then(({ isWhole, buffer }) => (isWhole ? buffer : null));
    whole.catch(() => (whole = null)); // so the next request tries again
    const { isWhole, buffer } = await first;
    if (!isWhole) bytes = buffer;
  }
  const file = await whole;
  if (!bytes) bytes = file ? file.slice(offset, offset + length) : (await ranged(url, offset, length)).buffer;
  if (bytes.byteLength !== length) throw new Error(`${url}: expected ${length} bytes, got ${bytes.byteLength}`);
  const inflated = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Response(inflated).arrayBuffer();
}

function decode(buffer: ArrayBuffer): TileShapes {
  const [lots, rings, count, ...lengths] = new Uint32Array(buffer, 0, 7) as unknown as number[] as [number, number, number, ...number[]];
  const bytes = new Uint8Array(buffer);
  let at = 28;
  const next = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = bytes[at++]!;
      value |= (byte & 127) << shift;
      if (byte < 128) return value >>> 0;
    }
  };
  const step = () => {
    const value = next();
    return (value >>> 1) ^ -(value & 1);
  };

  const lotStart = new Uint32Array(lots + 1);
  const memberStart = new Uint32Array(lots + 1);
  for (let i = 0; i < lots; i++) lotStart[i + 1] = lotStart[i]! + next();
  for (let i = 0; i < lots; i++) memberStart[i + 1] = memberStart[i]! + next();
  const ringStart = new Uint32Array(rings + 1);
  const isHole = new Uint8Array(rings);
  for (let r = 0; r < rings; r++) {
    const code = next();
    isHole[r] = code & 1;
    ringStart[r + 1] = ringStart[r]! + (code >>> 1) + 1; // + 1 for the closing vertex
  }
  const members = new Uint32Array(memberStart[lots]!);
  for (let i = 0, parcel = 0; i < members.length; i++) members[i] = parcel += step();

  const vertices = new ArrayBuffer((count + rings) * 12);
  const xy = new Float32Array(vertices);
  const lotOf = new Uint32Array(vertices);
  for (const axis of [0, 1]) {
    let first = 0;
    for (let r = 0; r < rings; r++) {
      let value = first;
      const end = ringStart[r + 1]! - 1;
      for (let v = ringStart[r]!; v < end; v++) {
        value += step();
        if (v === ringStart[r]) first = value;
        xy[v * 3 + axis] = value;
      }
      xy[end * 3 + axis] = first;
    }
  }
  if (at !== 28 + lengths.reduce((sum, n) => sum + n, 0)) throw new Error("lots.bin: a tile didn't decode");

  const boxes = new Float32Array(lots * 4);
  const triangles: number[] = [];
  for (let lot = 0; lot < lots; lot++) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let v = ringStart[lotStart[lot]!]!; v < ringStart[lotStart[lot + 1]!]!; v++) {
      const x = xy[v * 3]!;
      const y = xy[v * 3 + 1]!;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      lotOf[v * 3 + 2] = lot;
    }
    boxes.set([x0, y0, x1, y1], lot * 4);
    // A polygon is an outer ring and the holes after it; a lot can have several.
    for (let r = lotStart[lot]!; r < lotStart[lot + 1]!; ) {
      let end = r + 1;
      while (end < lotStart[lot + 1]! && isHole[end]) end++;
      fill(xy, ringStart, r, end, triangles);
      r = end;
    }
  }
  for (let r = 0; r < rings; r++) lotOf[(ringStart[r + 1]! - 1) * 3 + 2]! |= RING_END;
  return { vertices, triangles: Uint32Array.from(triangles), ringStart, lotStart, memberStart, members, boxes };
}

/** Adds the triangles of one polygon: rings from `from` up to `to`, the first its outside. */
function fill(xy: Float32Array, ringStart: Uint32Array, from: number, to: number, out: number[]) {
  const start = ringStart[from]!;
  const n = ringStart[from + 1]! - 1 - start;
  // Most lots are a convex ring, which fans from its first corner.
  if (to === from + 1 && isConvex(xy, start, n)) {
    for (let v = 2; v < n; v++) out.push(start, start + v - 1, start + v);
    return;
  }
  const flat: number[] = [];
  const source: number[] = [];
  const holes: number[] = [];
  for (let r = from; r < to; r++) {
    if (r > from) holes.push(source.length);
    for (let v = ringStart[r]!; v < ringStart[r + 1]! - 1; v++) {
      flat.push(xy[v * 3]!, xy[v * 3 + 1]!);
      source.push(v);
    }
  }
  for (const v of earcut(flat, holes)) out.push(source[v]!);
}

function isConvex(xy: Float32Array, start: number, n: number) {
  // Past a handful of corners a ring could wind round more than once and still turn one way.
  if (n > 8) return false;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const a = (start + i) * 3;
    const b = (start + ((i + 1) % n)) * 3;
    const c = (start + ((i + 2) % n)) * 3;
    const turn = (xy[b]! - xy[a]!) * (xy[c + 1]! - xy[b + 1]!) - (xy[b + 1]! - xy[a + 1]!) * (xy[c]! - xy[b]!);
    if (turn === 0) continue;
    if (sign && Math.sign(turn) !== sign) return false;
    sign = Math.sign(turn);
  }
  return true;
}

onmessage = async ({ data }: MessageEvent<TileRequest>) => {
  try {
    const shapes = decode(await fetchTile(data));
    const { vertices, triangles, ringStart, lotStart, memberStart, members, boxes } = shapes;
    postMessage({ id: data.id, shapes } satisfies TileReply, {
      transfer: [vertices, triangles.buffer, ringStart.buffer, lotStart.buffer, memberStart.buffer, members.buffer, boxes.buffer],
    });
  } catch (error) {
    postMessage({ id: data.id, error: String(error) } satisfies TileReply);
  }
};
