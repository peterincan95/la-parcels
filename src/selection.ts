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
  // Land value per lot ft² can average under a dollar, so it keeps its decimals.
  return formatExact(variable, variable === "lpsf" ? value : Math.round(value));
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

/** A parcel's exact value, as the tooltip shows it: $1,234,567, 1,632 ft², $612/ft², 1955, 12. */
export function formatExact(variable: VariableKey, value: number) {
  if (variable === "type") return COPY.typeClasses[TYPE_CLASSES[value - 1]!.key];
  if (variable === "land" || variable === "impr" || variable === "total") return money.format(value);
  if (variable === "sqft" || variable === "lot") return `${plain.format(value)} ft²`;
  // Land on big rural lots goes for cents a square foot.
  if (variable === "lpsf") return value < 10 ? `$${small.format(value)}/ft²` : `${money.format(value)}/ft²`;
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
  if (value < 100 && variable !== "lpsf") return Math.round(value);
  const step = 10 ** (Math.floor(Math.log10(value)) - 1);
  return Math.round(value / step) * step;
}
