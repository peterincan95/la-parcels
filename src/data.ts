/** Loads public/data (written by scripts/prep_data.py). */

export type VariableKey = "land" | "impr" | "total" | "year" | "units" | "sqft";
export const VARIABLES: VariableKey[] = ["land", "impr", "total", "year", "units", "sqft"];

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

const BASE = import.meta.env.VITE_DATA_URL ?? "data/";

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
  return {
    meta,
    x: column("x") as Uint16Array,
    y: column("y") as Uint16Array,
    values: {
      land: column("land") as Uint32Array,
      impr: column("impr") as Uint32Array,
      total: column("total") as Uint32Array,
      year: column("year") as Uint16Array,
      units: column("units") as Uint16Array,
      sqft: column("sqft") as Uint32Array,
    },
    use: column("use") as Uint16Array,
    city: column("city") as Uint8Array,
  };
}
