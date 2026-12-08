/** Filters, counts, histograms and value scales over the loaded parcels. */
import { VARIABLES, type Parcels, type VariableKey } from "./data";

export type Scale = "linear" | "log";

/** A use-code pick: "" for all, or level ids down to the picked level, as "1/4/0". */
export type UseKey = string;
export const ALL_USES: UseKey = "";
/** A city's index in meta.cities, or -1 for the whole county. */
export const ALL_CITIES = -1;

export const toT = (value: number, scale: Scale, min: number, max: number) =>
  scale === "log"
    ? (Math.log(value) - Math.log(min)) / (Math.log(max) - Math.log(min))
    : (value - min) / (max - min);

export const fromT = (t: number, scale: Scale, min: number, max: number) =>
  scale === "log" ? Math.exp(Math.log(min) + t * (Math.log(max) - Math.log(min))) : min + t * (max - min);

/** Which use-code combos a pick includes, as 1s and 0s by combo index. */
export function useMask(parcels: Parcels, key: UseKey) {
  const { combos } = parcels.meta.useCodes;
  const ids = key === ALL_USES ? [] : key.split("/").map(Number);
  const mask = new Uint8Array(combos.length);
  combos.forEach((combo, i) => {
    mask[i] = ids.every((id, level) => combo[level] === id) ? 1 : 0;
  });
  return mask;
}

/**
 * Parcels with a value above 0 for each variable, by combo and city:
 * counts[variable][combo * cities + city].
 */
export function countTable(parcels: Parcels) {
  const combos = parcels.meta.useCodes.combos.length;
  const cities = parcels.meta.cities.length;
  const table = {} as Record<VariableKey, Uint32Array>;
  for (const key of VARIABLES) {
    const counts = new Uint32Array(combos * cities);
    const values = parcels.values[key];
    const { use, city } = parcels;
    for (let i = 0; i < values.length; i++) {
      if (values[i]! > 0) counts[use[i]! * cities + city[i]!]! += 1;
    }
    table[key] = counts;
  }
  return table;
}

export function countWhere(
  counts: Uint32Array,
  cities: number,
  mask: Uint8Array,
  city: number,
) {
  let total = 0;
  for (let combo = 0; combo < mask.length; combo++) {
    if (!mask[combo]) continue;
    if (city === ALL_CITIES) {
      for (let c = 0; c < cities; c++) total += counts[combo * cities + c]!;
    } else {
      total += counts[combo * cities + city]!;
    }
  }
  return total;
}

/** How many parcels the map shows: picked use and city, a value above 0, and within range. */
export function countShown(
  parcels: Parcels,
  variable: VariableKey,
  mask: Uint8Array,
  city: number,
  range: [number, number],
) {
  const value = parcels.values[variable];
  const { use, city: cityOf } = parcels;
  const [lo, hi] = range;
  let total = 0;
  for (let i = 0; i < value.length; i++) {
    const v = value[i]!;
    if (v > 0 && v >= lo && v <= hi && mask[use[i]!] && (city === ALL_CITIES || cityOf[i] === city)) total++;
  }
  return total;
}

export interface Histogram {
  /** The smallest and largest value above 0 among the picked parcels. */
  min: number;
  max: number;
  bins: number[];
  scale: Scale;
}

/** The picked parcels' values above 0, binned evenly on the variable's scale. */
export function histogram(
  parcels: Parcels,
  variable: VariableKey,
  mask: Uint8Array,
  city: number,
  binCount: number,
  scale: Scale,
): Histogram | null {
  const values = parcels.values[variable];
  const { use, city: cities } = parcels;
  const picked = (i: number) =>
    values[i]! > 0 && mask[use[i]!] === 1 && (city === ALL_CITIES || cities[i] === city);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    if (!picked(i)) continue;
    const v = values[i]!;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (min === Infinity) return null;
  const bins = new Array<number>(binCount).fill(0);
  if (min === max) {
    bins[Math.floor(binCount / 2)] = 1;
    return { min, max, bins, scale };
  }
  for (let i = 0; i < values.length; i++) {
    if (!picked(i)) continue;
    const t = toT(values[i]!, scale, min, max);
    bins[Math.min(binCount - 1, Math.floor(t * binCount))]! += 1;
  }
  return { min, max, bins, scale };
}

const compact = (digits: number) =>
  new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: digits });
const plain = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** 950, 122k, 1.5M; years as they are. */
export function formatValue(variable: VariableKey, value: number) {
  if (variable === "year") return String(Math.round(value));
  if (value < 1000) return plain.format(value);
  const digits = value < 10_000 || (value >= 1e6 && value < 1e7) ? 1 : 0;
  return compact(digits).format(value).replace("K", "k");
}

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/** A parcel's exact value, as the tooltip shows it: $1,234,567, 1,632 ft², 1955, 12. */
export function formatExact(variable: VariableKey, value: number) {
  if (variable === "land" || variable === "impr" || variable === "total") return money.format(value);
  if (variable === "sqft") return `${plain.format(value)} ft²`;
  if (variable === "year") return String(value);
  return plain.format(value);
}

/** Reads "122k", "1.5M", "$1,200,000" or "1955". NaN if it isn't a number. */
export function parseValue(text: string) {
  const match = text.trim().replace(/[$,\s]/g, "").match(/^(\d*\.?\d+)([kmb])?$/i);
  if (!match) return NaN;
  const multiplier = { k: 1e3, m: 1e6, b: 1e9 }[match[2]?.toLowerCase() as "k" | "m" | "b"] ?? 1;
  return Number(match[1]) * multiplier;
}

/** Rounds a slider value to something readable: whole years and units, 2 significant digits of money. */
export function niceValue(variable: VariableKey, value: number) {
  if (variable === "year" || variable === "units" || value < 100) return Math.round(value);
  const step = 10 ** (Math.floor(Math.log10(value)) - 1);
  return Math.round(value / step) * step;
}
