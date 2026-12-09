/** Loads public/data (written by scripts/prep_data.py and scripts/prep_map.py). */
import { typeValues } from "./typeClasses";

export type VariableKey = "land" | "impr" | "total" | "year" | "units" | "sqft" | "ppsf" | "type";
export const VARIABLES: VariableKey[] = ["land", "impr", "total", "year", "units", "sqft", "ppsf", "type"];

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
  values: Record<VariableKey, Uint32Array | Uint16Array>;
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

const BASE = import.meta.env.VITE_DATA_URL ?? "data/";

export async function loadMap(): Promise<MapData> {
  const response = await fetch(`${BASE}map.json`);
  if (!response.ok) throw new Error(`map.json: ${response.status}`);
  return response.json();
}

/** An image from the data folder, with its grey values left as they are. */
export async function loadImage(file: string) {
  const response = await fetch(`${BASE}${file}`);
  if (!response.ok) throw new Error(`${file}: ${response.status}`);
  return createImageBitmap(await response.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
}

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
      ppsf: valuePerSqft(total, sqft),
      type: typeValues(meta, use),
    },
    use,
    city: column("city") as Uint8Array,
  };
}
