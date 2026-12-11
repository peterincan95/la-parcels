/**
 * Finds parcels by address, from the roll's own streets and house numbers
 * (scripts/prep_addresses.py describes streets.bin). It all runs in the browser: the street
 * names load when the search is first used, and then only the blocks of streets that match.
 */
import { BlockFile, loadJson, once, oncePer } from "./blockFile";
import type { Parcels } from "./data";

export interface SearchResult {
  /** A single address, or a whole street in one city. */
  kind: "address" | "street";
  text: string;
  city: string;
  /** The address's parcels (several for condos), or the street's. */
  parcels: number[];
}

interface Streets {
  names: string[];
  counts: number[];
  prefixes: string[];
  blocks: [streets: number, bytes: number][];
  /** Names as `normalize` leaves them, for matching, with and without their spaces. */
  plain: string[];
  joined: string[];
  /** Each street's block, and each block's first street and byte offset. */
  blockOf: Uint16Array;
  firstStreet: number[];
  offsets: number[];
}

interface Entry {
  number: number;
  /** What comes between the number and the street: "", "E", "1/2 W". */
  prefix: string;
  parcel: number;
}

const MAX_RESULTS = 8;
/** Matching streets whose house numbers are looked through. */
const MAX_STREETS = 12;
/** With no such house number, the nearest ones on the best streets, at most this far off. */
const NEAREST = { streets: 3, results: 4, within: 100 };

const SHORT: Record<string, string> = {
  street: "st", avenue: "ave", av: "ave", boulevard: "blvd", bl: "blvd", drive: "dr", road: "rd", lane: "ln",
  place: "pl", court: "ct", circle: "cir", terrace: "ter", trail: "trl", highway: "hwy", parkway: "pkwy",
  plaza: "plz", wy: "way", north: "n", south: "s", east: "e", west: "w",
  first: "1st", second: "2nd", third: "3rd", fourth: "4th", fifth: "5th", sixth: "6th", seventh: "7th",
  eighth: "8th", ninth: "9th", tenth: "10th",
};
/** Words that only say what kind of street it is. */
const KINDS = new Set(["st", "ave", "blvd", "dr", "rd", "ln", "pl", "ct", "cir", "ter", "trl", "hwy", "pkwy", "plz", "way"]);
const COMPASS = new Set(["n", "s", "e", "w", "ne", "nw", "se", "sw"]);

const wordsOf = (text: string) =>
  text.toLowerCase().replace(/[.']/g, "").split(/[^a-z0-9/]+/).filter(Boolean);
const normalize = (text: string) => wordsOf(text).map((word) => SHORT[word] ?? word).join(" ");

const file = new BlockFile("streets.bin");

export const loadStreets = once(async (): Promise<Streets> => {
  const index = await loadJson<Pick<Streets, "names" | "counts" | "prefixes" | "blocks">>("streets.json");
  const plain = index.names.map(normalize);
  const blockOf = new Uint16Array(index.names.length);
  const firstStreet: number[] = [];
  const offsets: number[] = [];
  let street = 0;
  let offset = 0;
  index.blocks.forEach(([streets, bytes], block) => {
    firstStreet.push(street);
    offsets.push(offset);
    blockOf.fill(block, street, street + streets);
    street += streets;
    offset += bytes;
  });
  return { ...index, plain, joined: plain.map((name) => name.replaceAll(" ", "")), blockOf, firstStreet, offsets };
});

/** Each of a block's streets' entries, in order of house number. */
const loadBlock = oncePer(async (block) => {
  const { blocks, offsets, firstStreet, counts, prefixes } = await loadStreets();
  const [streets, length] = blocks[block]!;
  const bytes = new Uint8Array(await (await file.read(offsets[block]!, length)).arrayBuffer());
  const values: number[] = [];
  for (let at = 0; at < bytes.length; ) {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = bytes[at++]!;
      value |= (byte & 127) << shift;
      if (byte < 128) break;
    }
    values.push(value);
  }
  const total = values.length / 3;
  let i = 0;
  let parcel = 0;
  return Array.from({ length: streets }, (_, s) => {
    let number = 0;
    return Array.from({ length: counts[firstStreet[block]! + s]! }, (): Entry => {
      number += values[i]!;
      const step = values[2 * total + i]!;
      parcel += (step >>> 1) ^ -(step & 1);
      return { number, prefix: prefixes[values[total + i++]!]!, parcel };
    });
  });
});

const entriesOf = async (streets: Streets, street: number) => {
  const block = streets.blockOf[street]!;
  return (await loadBlock(block))[street - streets.firstStreet[block]!]!;
};

/** Streets matching some words, best first: the whole name, its start, a later word, or ignoring spaces. */
function matchStreets({ plain, joined, counts }: Streets, words: string[]) {
  const wanted = normalize(words.join(" "));
  if (wanted.length < 2) return [];
  const packed = wanted.replaceAll(" ", "");
  const found: { street: number; rank: number }[] = [];
  for (let street = 0; street < plain.length; street++) {
    const name = plain[street]!;
    const rank = name === wanted ? 0
      : name.startsWith(wanted) ? 1
      : name.includes(` ${wanted}`) ? 2
      : packed.length > 3 && joined[street]!.startsWith(packed) ? 3
      : -1;
    if (rank >= 0) found.push({ street, rank });
  }
  return found.sort((a, b) => a.rank - b.rank || counts[b.street]! - counts[a.street]!).map(({ street }) => street);
}

/** Reads "8321 Faust Ave", "1100 Wilshire Blvd #305, Los Angeles, CA 90017" or just "Faust". */
export function readQuery(query: string) {
  const unit = query.match(/(?:#|\b(?:unit|apt)\b\.?)\s*([\w-]+)/i)?.[1]?.toUpperCase() ?? null;
  const [main = "", ...rest] = query.replace(/(?:#|\b(?:unit|apt)\b\.?)\s*[\w-]*/i, "").split(",");
  const [, number, fraction, street] = main.trim().match(/^(?:(\d+)\s+(?:(\d\/\d)\s+)?)?(.*)$/)!;
  return { unit, number: number ? Number(number) : null, fraction: fraction ?? null, words: wordsOf(street!), place: wordsOf(rest.join(" ")) };
}

export async function searchAddresses(parcels: Parcels, query: string): Promise<SearchResult[]> {
  const { number, fraction, words, place } = readQuery(query);
  if (!words.length) return [];
  const streets = await loadStreets();

  // "E 5th St" is mostly 5th St with an E before it, but "West Blvd" is a street's whole name.
  const first = SHORT[words[0]!] ?? words[0]!;
  const second = SHORT[words[1]!] ?? words[1]!;
  const compass = words.length > 1 && COMPASS.has(first) && !KINDS.has(second) ? first.toUpperCase() : null;
  // Without commas the city may trail the street: words come off the end until a street matches.
  let matches: { street: number; compass: string | null }[] = [];
  let length = words.length;
  for (; length > 0 && !matches.length; length--) {
    if (compass && length > 1) matches = matchStreets(streets, words.slice(1, length)).map((street) => ({ street, compass }));
    matches.push(...matchStreets(streets, words.slice(0, length)).map((street) => ({ street, compass: null })));
  }
  const wantedCity = [...words.slice(length + 1), ...place].filter((word) => word !== "ca" && !/^\d+$/.test(word)).join(" ");
  const cityOf = (parcel: number) => parcels.meta.cities[parcels.city[parcel]!]!.name;
  const isWanted = ({ city }: SearchResult) => {
    const name = city.toLowerCase();
    return wantedCity !== "" && (name.startsWith(wantedCity) || wantedCity.startsWith(name));
  };

  const looked = await Promise.all(matches.slice(0, MAX_STREETS).map(async ({ street, compass }) => ({
    name: streets.names[street]!,
    entries: (await entriesOf(streets, street)).filter(({ prefix }) =>
      (!compass || prefix.split(" ").at(-1) === compass) && (!fraction || prefix.startsWith(fraction))),
  })));

  /** One result for each address (or street) and city among some entries. */
  const gather = (kind: SearchResult["kind"], name: string, entries: Entry[]) => {
    const groups = new Map<string, SearchResult>();
    for (const { number, prefix, parcel } of entries) {
      const text = kind === "street" ? name : [number, prefix, name].filter(Boolean).join(" ");
      const city = cityOf(parcel);
      const key = `${text}|${city}`;
      if (!groups.has(key)) groups.set(key, { kind, text, city, parcels: [] });
      groups.get(key)!.parcels.push(parcel);
    }
    return [...groups.values()];
  };

  let results: SearchResult[];
  if (number === null) {
    results = looked.flatMap(({ name, entries }) =>
      gather("street", name, entries).sort((a, b) => b.parcels.length - a.parcels.length));
  } else {
    results = looked.flatMap(({ name, entries }) => gather("address", name, entries.filter((e) => e.number === number)));
    if (!results.length) {
      const off = (result: SearchResult) => Math.abs(parseInt(result.text) - number);
      results = looked.slice(0, NEAREST.streets)
        .flatMap(({ name, entries }) => gather("address", name, entries.filter((e) => Math.abs(e.number - number) <= NEAREST.within)))
        .sort((a, b) => off(a) - off(b));
      results = [...results.filter(isWanted), ...results.filter((r) => !isWanted(r))].slice(0, NEAREST.results);
    }
  }
  return [...results.filter(isWanted), ...results.filter((r) => !isWanted(r))].slice(0, MAX_RESULTS);
}
