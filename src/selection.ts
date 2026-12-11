/** Filters, counts, histograms and value scales over the loaded parcels. */
import { VARIABLES, type Parcels, type VariableKey } from "./data";
import { COPY } from "./strings.js";
import { TYPE_CLASSES } from "./typeClasses";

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

export interface Summary {
  /** Parcels the map shows: picked use and city, a value above 0, and within range. */
  count: number;
  /** Each variable's mean over those parcels, leaving out its unknowns (0). NaN if none. */
  means: Record<VariableKey, number>;
}

/** The count and means for the stats panel, in one pass over the parcels. */
export function summarize(
  parcels: Parcels,
  variable: VariableKey,
  mask: Uint8Array,
  city: number,
  range: [number, number] | null,
): Summary {
  const shown = parcels.values[variable];
  const { use, city: cityOf } = parcels;
  const [lo, hi] = range ?? [0, Infinity];
  const columns = VARIABLES.map((key) => parcels.values[key]);
  const sums = new Float64Array(VARIABLES.length);
  const counts = new Uint32Array(VARIABLES.length);
  let count = 0;
  for (let i = 0; i < shown.length; i++) {
    const v = shown[i]!;
    if (v <= 0 || v < lo || v > hi || !mask[use[i]!] || (city !== ALL_CITIES && cityOf[i] !== city)) continue;
    count++;
    for (let k = 0; k < columns.length; k++) {
      const value = columns[k]![i]!;
      if (value > 0) {
        sums[k]! += value;
        counts[k]! += 1;
      }
    }
  }
  const means = {} as Record<VariableKey, number>;
  VARIABLES.forEach((key, k) => (means[key] = counts[k] ? sums[k]! / counts[k]! : NaN));
  return { count, means };
}

/** A mean for the stats panel: exact like the tooltip, with units to one decimal. */
export function formatMean(variable: VariableKey, value: number) {
  if (Number.isNaN(value)) return "–";
  if (variable === "units") return value.toFixed(1);
  return formatExact(variable, variable === "lot" ? value : Math.round(value));
}

/**
 * The area a city's parcels cover, as shares of the data [x0, y0, x1, y1], trimmed of
 * the outermost 0.2% at each side so a stray parcel doesn't widen it.
 */
export function cityExtent(parcels: Parcels, city: number): [number, number, number, number] | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < parcels.city.length; i++) {
    if (parcels.city[i] !== city) continue;
    xs.push(parcels.x[i]!);
    ys.push(parcels.y[i]!);
  }
  if (!xs.length) return null;
  const sortedX = Uint16Array.from(xs).sort();
  const sortedY = Uint16Array.from(ys).sort();
  const at = (sorted: Uint16Array, q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! / 65535;
  return [at(sortedX, 0.002), at(sortedY, 0.002), at(sortedX, 0.998), at(sortedY, 0.998)];
}

/** Enough values to place a ramp's ends without sorting millions. */
const RAMP_SAMPLE = 200_000;

/**
 * The values at a ramp's ends for the picked parcels: their values above 0, leaving out
 * `trim` of them at each end, rounded outwards to readable numbers. Null if they're all alike.
 */
export function rampRange(
  parcels: Parcels,
  variable: VariableKey,
  mask: Uint8Array,
  city: number,
  trim: number,
): [number, number] | null {
  const values = parcels.values[variable];
  const { use, city: cities } = parcels;
  const picked = new Float64Array(values.length);
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    if (values[i]! > 0 && mask[use[i]!] === 1 && (city === ALL_CITIES || cities[i] === city)) picked[count++] = values[i]!;
  }
  if (!count) return null;
  const stride = Math.ceil(count / RAMP_SAMPLE);
  const sorted = new Float64Array(Math.ceil(count / stride));
  for (let k = 0; k < sorted.length; k++) sorted[k] = picked[k * stride]!;
  sorted.sort();
  let low = sorted[Math.floor(trim * (sorted.length - 1))]!;
  let high = sorted[Math.ceil((1 - trim) * (sorted.length - 1))]!;
  // Where nearly every value is the same (units, say), the few others are the range.
  if (low === high) [low, high] = [sorted[0]!, sorted.at(-1)!];
  if (low === high) return null;
  const isWhole = variable === "year" || variable === "units";
  const step = (v: number) => (isWhole ? 1 : 10 ** (Math.floor(Math.log10(v)) - 1));
  return [Math.floor(low / step(low)) * step(low), Math.ceil(high / step(high)) * step(high)];
}

export interface Histogram {
  /** The smallest and largest value above 0 among the parcels the slider spans. */
  min: number;
  max: number;
  bins: number[];
  scale: Scale;
}

/**
 * The picked parcels' values above 0, binned evenly on the variable's scale. The bins span
 * the picked parcels' values, or the whole county's.
 */
export function histogram(
  parcels: Parcels,
  variable: VariableKey,
  mask: Uint8Array,
  city: number,
  binCount: number,
  scale: Scale,
  spansPicked: boolean,
): Histogram | null {
  const values = parcels.values[variable];
  const { use, city: cities } = parcels;
  const picked = (i: number) =>
    values[i]! > 0 && mask[use[i]!] === 1 && (city === ALL_CITIES || cities[i] === city);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (spansPicked ? !picked(i) : v <= 0) continue;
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

const hundredths = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const small = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 2 });

/** 0.5, 950, 122k, 1.5M; years as they are. */
export function formatValue(variable: VariableKey, value: number) {
  if (variable === "year") return String(Math.round(value));
  if (value < 10) return small.format(value);
  if (value < 1000) return plain.format(value);
  const digits = value < 10_000 || (value >= 1e6 && value < 1e7) ? 1 : 0;
  return compact(digits).format(value).replace("K", "k");
}

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/** A parcel's exact value, as the tooltip shows it: $1,234,567, 1,632 ft², 0.17 acres, $612/ft², 1955, 12. */
export function formatExact(variable: VariableKey, value: number) {
  if (variable === "type") return COPY.typeClasses[TYPE_CLASSES[value - 1]!.key];
  if (variable === "land" || variable === "impr" || variable === "total") return money.format(value);
  if (variable === "sqft") return `${plain.format(value)} ft²`;
  // Most lots are a fraction of an acre.
  if (variable === "lot") return `${(value < 0.1 ? small : value < 100 ? hundredths : plain).format(value)} acres`;
  if (variable === "ppsf") return `${money.format(value)}/ft²`;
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
  if (variable === "year" || variable === "units") return Math.round(value);
  if (value <= 0) return 0;
  if (value < 100 && variable !== "lot") return Math.round(value);
  const step = 10 ** (Math.floor(Math.log10(value)) - 1);
  return Math.round(value / step) * step;
}
