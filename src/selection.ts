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

/** Buckets the parcels are sorted into by value, for `buildRangeSummarizer`. */
const SUMMARY_BUCKETS = 4096;
/** Parcels handled between pauses while it builds. */
const BUILD_SLICE = 1 << 16;

type Column = Uint32Array | Uint16Array | Float32Array;
/** The stats for a filter range, from `buildRangeSummarizer`. */
export type RangeSummarizer = (range: [number, number]) => Summary;

/** Adds one column's known (above 0) values to sums and counts, by slot, for rows from..to. */
function addColumn(
  column: Column, rows: Uint32Array, slots: Uint16Array | null, from: number, to: number,
  sums: Float64Array, counts: Uint32Array, k: number, K: number,
) {
  for (let r = from; r < to; r++) {
    const value = column[rows[r]!]!;
    if (value > 0) {
      const at = (slots ? slots[r]! : 0) * K + k;
      sums[at]! += value;
      counts[at]!++;
    }
  }
}

/**
 * Builds `summarize` for any filter range, quick enough to follow a dragged handle. The
 * picked parcels go into buckets of nearby values, each with its own counts and sums, so a
 * range adds up whole buckets and looks through only the (at most two) it cuts across.
 * Building takes a few hundred ms county-wide, so it pauses (yields) every so often and
 * `runInSlices` spreads it over frames.
 */
export function* buildRangeSummarizer(
  parcels: Parcels, variable: VariableKey, mask: Uint8Array, city: number,
): Generator<void, RangeSummarizer> {
  const shown = parcels.values[variable];
  const { use, city: cityOf } = parcels;
  const columns = VARIABLES.map((key) => parcels.values[key]);
  const K = columns.length;
  const n = shown.length;

  const all = new Uint32Array(n);
  let total = 0;
  let least = Infinity;
  let most = 0;
  for (let from = 0; from < n; from += BUILD_SLICE) {
    for (let i = from; i < Math.min(n, from + BUILD_SLICE); i++) {
      const v = shown[i]!;
      if (v > 0 && mask[use[i]!] === 1 && (city === ALL_CITIES || cityOf[i] === city)) {
        all[total++] = i;
        if (v < least) least = v;
        if (v > most) most = v;
      }
    }
    yield;
  }
  const picked = all.slice(0, total);

  // Bucket edges from a sample's quantiles. Repeated values share an edge, so a common
  // value (a year, say) gets a bucket of its own that a range takes whole or not at all.
  const every = Math.max(1, Math.floor(total / (SUMMARY_BUCKETS * 16)));
  const sorted = new Float64Array(Math.ceil(total / every));
  for (let r = 0, j = 0; r < total; r += every) sorted[j++] = shown[picked[r]!]!;
  sorted.sort();
  const edgeList: number[] = [];
  for (let b = 1; b < SUMMARY_BUCKETS; b++) {
    const edge = sorted[Math.floor((b / SUMMARY_BUCKETS) * sorted.length)];
    if (edge !== undefined && edge !== edgeList.at(-1)) edgeList.push(edge);
  }
  const edges = Float64Array.from(edgeList);
  /** The bucket of a value: how many edges are at or below it. */
  const bucketOf = (v: number) => {
    let low = 0;
    let high = edges.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (edges[mid]! <= v) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  // A table over the values' logs gives each value a bucket at or near its own, faster
  // than searching the edges for every parcel.
  const cells = 1 << 16;
  const logLeast = Math.log2(least);
  const perLog = cells / Math.max(Math.log2(most) - logLeast, 1e-9);
  const firstBucket = new Uint16Array(cells);
  for (let c = 0; c < cells; c++) firstBucket[c] = bucketOf(2 ** (logLeast + c / perLog));
  yield;

  const buckets = edges.length + 1;
  const slots = new Uint16Array(total);
  const sizes = new Uint32Array(buckets);
  const lows = new Float64Array(buckets).fill(Infinity);
  const highs = new Float64Array(buckets).fill(-Infinity);
  for (let from = 0; from < total; from += BUILD_SLICE) {
    for (let r = from; r < Math.min(total, from + BUILD_SLICE); r++) {
      const v = shown[picked[r]!]!;
      let b = firstBucket[Math.min(cells - 1, Math.max(0, Math.floor((Math.log2(v) - logLeast) * perLog)))]!;
      while (b > 0 && edges[b - 1]! > v) b--;
      while (b < edges.length && edges[b]! <= v) b++;
      slots[r] = b;
      sizes[b]!++;
      if (v < lows[b]!) lows[b] = v;
      if (v > highs[b]!) highs[b] = v;
    }
    yield;
  }
  const sums = new Float64Array(buckets * K);
  const counts = new Uint32Array(buckets * K);
  for (let k = 0; k < K; k++) {
    for (let from = 0; from < total; from += BUILD_SLICE * 2) {
      addColumn(columns[k]!, picked, slots, from, Math.min(total, from + BUILD_SLICE * 2), sums, counts, k, K);
      yield;
    }
  }

  const starts = new Uint32Array(buckets + 1);
  for (let b = 0; b < buckets; b++) starts[b + 1] = starts[b]! + sizes[b]!;
  const members = new Uint32Array(total);
  const next = starts.slice(0, buckets);
  for (let r = 0; r < total; r++) members[next[slots[r]!]!++] = picked[r]!;

  return ([lo, hi]) => {
    const rangeSums = new Float64Array(K);
    const rangeCounts = new Uint32Array(K);
    let count = 0;
    // The members of the buckets the range cuts across that fall inside it.
    const cut: number[] = [];
    for (let b = 0; b < buckets; b++) {
      if (!sizes[b] || highs[b]! < lo || lows[b]! > hi) continue;
      if (lows[b]! >= lo && highs[b]! <= hi) {
        count += sizes[b]!;
        for (let k = 0; k < K; k++) {
          rangeSums[k]! += sums[b * K + k]!;
          rangeCounts[k]! += counts[b * K + k]!;
        }
        continue;
      }
      for (let m = starts[b]!; m < starts[b + 1]!; m++) {
        const v = shown[members[m]!]!;
        if (v >= lo && v <= hi) cut.push(members[m]!);
      }
    }
    count += cut.length;
    const rows = Uint32Array.from(cut);
    for (let k = 0; k < K; k++) addColumn(columns[k]!, rows, null, 0, rows.length, rangeSums, rangeCounts, k, K);
    const means = {} as Record<VariableKey, number>;
    VARIABLES.forEach((key, k) => (means[key] = rangeCounts[k] ? rangeSums[k]! / rangeCounts[k]! : NaN));
    return { count, means };
  };
}

/**
 * Runs a generator a few ms at a time, between frames, so the page stays smooth. Resolves
 * with what it returns; `stop()` abandons it.
 */
export function runInSlices<T>(steps: Generator<void, T>, budgetMs = 6) {
  let isStopped = false;
  const done = new Promise<T>((resolve) => {
    const run = () => {
      if (isStopped) return;
      const until = performance.now() + budgetMs;
      for (;;) {
        const step = steps.next();
        if (step.done) return resolve(step.value);
        if (performance.now() > until) break;
      }
      setTimeout(run, 0);
    };
    setTimeout(run, 0);
  });
  return {
    done,
    stop: () => {
      isStopped = true;
    },
  };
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
