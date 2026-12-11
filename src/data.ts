/** Loads public/data (written by scripts/prep_data.py and scripts/prep_map.py). */
import { typeValues } from "./typeClasses";

export type VariableKey = "year" | "land" | "impr" | "total" | "units" | "sqft" | "lot" | "ppsf" | "type";
/** In the order the menu, stats panel and popup list them. */
export const VARIABLES: VariableKey[] = ["year", "land", "impr", "total", "units", "sqft", "lot", "ppsf", "type"];

/** Variables of classes rather than amounts: coloured per class, with no ramp, filter or mean. */
export const isClassed = (key: VariableKey) => key === "type";

interface Column {
  name: string;
  type: "uint8" | "uint16" | "uint32";
  offset: number;
}

export interface Meta {
  count: number;
  bytes: number;
  /** [lonMin, latMin, lonMax, latMax] */
  bounds: [number, number, number, number];
  columns: Column[];
  cities: { name: string; count: number }[];
  useCodes: {
    /** Each level's names, indexed by the combos. "" is a blank level. */
    levels: string[][];
    /** [level0, level1, level2, level3, count] */
    combos: number[][];
  };
}

export interface Parcels {
  meta: Meta;
  x: Uint16Array;
  y: Uint16Array;
  values: Record<VariableKey, Uint32Array | Uint16Array | Float32Array>;
  use: Uint16Array;
  city: Uint8Array;
}

/** map.json: outlines and labels in the parcels' 0–65535 grid (y up), and the hillshade's layout. */
export interface MapData {
  /** Rings as flat [x, y, x, y, …] lists. */
  county: number[][];
  /** Largest first. */
  cities: { name: string; rings: number[][]; label: [number, number]; width: number }[];
  hillshade: HillshadeInfo;
}

export interface HillshadeInfo {
  /** x0, y0, x1, y1 as shares of the parcels' bounds (y up). */
  extent: number[];
  /** The hillshade's value on flat ground, 0–255. */
  flat: number;
  levels: { file: string; factor: number; width: number; height: number }[];
  mask: string;
}

export const BASE = import.meta.env.VITE_DATA_URL ?? "data/";

/** roads.bin and roads.json (scripts/prep_roads.py), as in the 311 apps' streets. */
export interface Roads {
  /** Index of each line's first vertex, with one more entry for the end. Lines run in tier order. */
  lineStarts: Uint32Array;
  /** x, y pairs on the parcels' grid (y up). */
  vertices: Uint16Array;
  /** Lines in tiers 1 (highways), 2 (major roads) and 3 (local streets). */
  tierLineCounts: number[];
  /** Label spots, most important first, as x, y, name index and tier. */
  anchors: Uint16Array;
  /** Half of each label spot's chord along its road, as x and y on the grid. */
  reach: Int16Array;
  anchorCount: number;
  names: string[];
}

export async function loadRoads(): Promise<Roads> {
  const [header, buffer] = await Promise.all([
    fetch(`${BASE}roads.json`).then((r) => {
      if (!r.ok) throw new Error(`roads.json: ${r.status}`);
      return r.json() as Promise<{ lineCount: number; vertexCount: number; anchorCount: number; tierLineCounts: number[]; names: string[] }>;
    }),
    fetch(`${BASE}roads.bin`).then((r) => {
      if (!r.ok) throw new Error(`roads.bin: ${r.status}`);
      return r.arrayBuffer();
    }),
  ]);
  const { lineCount, vertexCount, anchorCount, tierLineCounts, names } = header;
  // Each section starts on a 4-byte boundary.
  let offset = 0;
  const take = <T>(make: (start: number) => T, bytes: number) => {
    const view = make(offset);
    offset += Math.ceil(bytes / 4) * 4;
    return view;
  };
  return {
    lineStarts: take((o) => new Uint32Array(buffer, o, lineCount + 1), (lineCount + 1) * 4),
    vertices: take((o) => new Uint16Array(buffer, o, vertexCount * 2), vertexCount * 4),
    anchors: take((o) => new Uint16Array(buffer, o, anchorCount * 4), anchorCount * 8),
    reach: take((o) => new Int16Array(buffer, o, anchorCount * 2), anchorCount * 4),
    tierLineCounts,
    anchorCount,
    names,
  };
}

export async function loadMap(): Promise<MapData> {
  const response = await fetch(`${BASE}map.json`);
  if (!response.ok) throw new Error(`map.json: ${response.status}`);
  return response.json();
}

/** outlines.json: map.json's outlines in finer detail, in the same grid and city order. */
export interface Outlines {
  county: number[][];
  cities: number[][][];
}

export async function loadOutlines(): Promise<Outlines> {
  const response = await fetch(`${BASE}outlines.json`);
  if (!response.ok) throw new Error(`outlines.json: ${response.status}`);
  const { scale, county, cities }: Outlines & { scale: number } = await response.json();
  // Stored as steps from vertex to vertex on a finer grid.
  const unpack = (ring: number[]) => {
    let x = 0;
    let y = 0;
    return ring.map((step, i) => (i % 2 ? (y += step) : (x += step)) / scale);
  };
  return { county: county.map(unpack), cities: cities.map((rings) => rings.map(unpack)) };
}

/** An image from the data folder, with its grey values left as they are. */
export async function loadImage(file: string) {
  const response = await fetch(`${BASE}${file}`);
  if (!response.ok) throw new Error(`${file}: ${response.status}`);
  return createImageBitmap(await response.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
}

/** The file has lot sizes in ft²; the app shows acres. */
const SQFT_PER_ACRE = 43_560;

/** Total value per ft², rounded to whole dollars; 0 (unknown) unless both are known. */
function valuePerSqft(total: Uint32Array, sqft: Uint32Array) {
  const out = new Uint16Array(total.length);
  for (let i = 0; i < total.length; i++) {
    const t = total[i]!;
    const s = sqft[i]!;
    if (t > 0 && s > 0) out[i] = Math.min(65535, Math.max(1, Math.round(t / s)));
  }
  return out;
}

async function fetchWithProgress(url: string, size: number, onProgress: (share: number) => void) {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`${url}: ${response.status}`);
  const bytes = new Uint8Array(size);
  const reader = response.body.getReader();
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes.set(value, received);
    received += value.length;
    onProgress(received / size);
  }
  if (received !== size) throw new Error(`${url}: expected ${size} bytes, got ${received}`);
  return bytes.buffer;
}

export async function loadParcels(onProgress: (share: number) => void): Promise<Parcels> {
  const response = await fetch(`${BASE}meta.json`);
  if (!response.ok) throw new Error(`meta.json: ${response.status}`);
  const meta: Meta = await response.json();
  const buffer = await fetchWithProgress(`${BASE}parcels.bin`, meta.bytes, onProgress);
  const column = (name: string) => {
    const { type, offset } = meta.columns.find((c) => c.name === name)!;
    const Type = { uint8: Uint8Array, uint16: Uint16Array, uint32: Uint32Array }[type];
    return new Type(buffer, offset, meta.count);
  };
  const total = column("total") as Uint32Array;
  const sqft = column("sqft") as Uint32Array;
  const use = column("use") as Uint16Array;
  return {
    meta,
    x: column("x") as Uint16Array,
    y: column("y") as Uint16Array,
    values: {
      land: column("land") as Uint32Array,
      impr: column("impr") as Uint32Array,
      total,
      year: column("year") as Uint16Array,
      units: column("units") as Uint16Array,
      sqft,
      lot: Float32Array.from(column("lot"), (sqft) => sqft / SQFT_PER_ACRE),
      ppsf: valuePerSqft(total, sqft),
      type: typeValues(meta, use),
    },
    use,
    city: column("city") as Uint8Array,
  };
}
