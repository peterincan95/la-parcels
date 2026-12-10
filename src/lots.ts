/**
 * The lot polygons, tile by tile: which tiles the view needs, loading and dropping them,
 * which parcel gives each lot its value, and which lot is under a point. lotLayer.ts draws them.
 */
import type { Parcels } from "./data";
import type { TileReply, TileRequest, TileShapes } from "./lotWorker";
import type { MapState } from "./renderer";
import { ALL_CITIES } from "./selection";

const BASE = import.meta.env.VITE_DATA_URL ?? "data/";
const MAX_LOADING = 6;
/** Tiles kept, seen or not; the longest unseen go first. */
const MAX_TILES = 80;
const RETRY_MS = 5000;

/** lots.json (scripts/prep_lots.py) */
export interface LotIndex {
  bytes: number;
  /** Grid units across the parcels' bounds, x and y. */
  grid: [number, number];
  /** A tile's side in grid units. */
  side: number;
  columns: number;
  /** [number, bytes in lots.bin, x0, y0, x1, y1], the extent in grid units. */
  tiles: number[][];
  /** Parcels with no lot. */
  loose: number[];
}

export interface LotTile extends TileShapes {
  id: number;
  /** Its south-west corner, in grid units. */
  x: number;
  y: number;
  arrived: number;
  seen: number;
  /** Faded in fully, so its parcels' points can go. */
  isReady: boolean;
}

interface Entry {
  id: number;
  offset: number;
  length: number;
  box: Box;
}

/** One lot: its tile and its place there. */
export interface LotRef {
  tile: LotTile;
  lot: number;
}

/** A box of the data, as shares of its width and height (y up). */
export type Box = [x0: number, y0: number, x1: number, y1: number];

export async function loadLotIndex(): Promise<LotIndex> {
  const response = await fetch(`${BASE}lots.json`);
  if (!response.ok) throw new Error(`lots.json: ${response.status}`);
  return response.json();
}

/** Whether the map shows a parcel: a known value in range, and the picked use and city. */
export function isShown(parcels: Parcels, state: MapState, i: number) {
  const v = parcels.values[state.variable][i]!;
  return (
    v > 0 && v >= state.range[0] && v <= state.range[1] &&
    state.useMask[parcels.use[i]!] === 1 &&
    (state.city === ALL_CITIES || parcels.city[i] === state.city)
  );
}

export class Lots {
  tiles = new Map<number, LotTile>();
  /** 1 for parcels whose lot is on the map, so their points can give way to it. */
  covered: Uint8Array;
  /** Goes up whenever `covered` changes. */
  version = 0;
  /** 1 for parcels with no lot anywhere. */
  loose: Uint8Array;
  private lastUpdate = 0;
  private loading = new Set<number>();
  private failed = new Map<number, number>();
  private entries: Entry[];
  private worker = new Worker(new URL("./lotWorker.ts", import.meta.url), { type: "module" });
  private url = new URL(`${BASE}lots.bin`, document.baseURI).href;

  /** `onChange` runs when a tile arrives, `onDrop` when one is let go. */
  constructor(
    private index: LotIndex,
    private parcels: Parcels,
    private onChange: () => void,
    public onDrop: (tile: LotTile) => void = () => {},
  ) {
    this.covered = new Uint8Array(parcels.meta.count);
    this.loose = new Uint8Array(parcels.meta.count);
    for (const i of index.loose) this.loose[i] = 1;
    const [gx, gy] = index.grid;
    let offset = 0;
    this.entries = index.tiles.map(([id, length, x0, y0, x1, y1]) => {
      const entry = { id: id!, offset, length: length!, box: [x0! / gx, y0! / gy, x1! / gx, y1! / gy] as Box };
      offset += length!;
      return entry;
    });
    this.worker.onmessage = ({ data }: MessageEvent<TileReply>) => this.receive(data);
    this.worker.onerror = (event) => console.error("Lots:", event.message);
  }

  destroy() {
    this.worker.terminate();
    this.tiles.clear();
  }

  get grid() {
    return this.index.grid;
  }

  /** Asks for the tiles a view needs, nearest its middle first, and returns those it has. */
  update(view: Box): LotTile[] {
    const now = (this.lastUpdate = performance.now());
    const [x0, y0, x1, y1] = view;
    const here: LotTile[] = [];
    const wanted: { entry: Entry; distance: number }[] = [];
    const [gx, gy] = this.index.grid;
    for (const entry of this.entries) {
      const [a, b, c, d] = entry.box;
      if (a > x1 || c < x0 || b > y1 || d < y0) continue;
      const tile = this.tiles.get(entry.id);
      if (tile) {
        tile.seen = now;
        here.push(tile);
      } else if (!this.loading.has(entry.id) && now - (this.failed.get(entry.id) ?? -Infinity) > RETRY_MS) {
        wanted.push({ entry, distance: Math.hypot(((a + c - x0 - x1) / 2) * gx, ((b + d - y0 - y1) / 2) * gy) });
      }
    }
    wanted.sort((p, q) => p.distance - q.distance);
    for (const { entry } of wanted.slice(0, Math.max(0, MAX_LOADING - this.loading.size))) {
      this.loading.add(entry.id);
      const { id, offset, length } = entry;
      this.worker.postMessage({ id, url: this.url, offset, length } satisfies TileRequest);
    }
    return here;
  }

  private receive(reply: TileReply) {
    this.loading.delete(reply.id);
    if ("error" in reply) {
      // Its parcels stay points; a later view asks again.
      console.error("Lots:", reply.error);
      this.failed.set(reply.id, performance.now());
    } else {
      const { id, shapes } = reply;
      const { side, columns } = this.index;
      const now = performance.now();
      this.tiles.set(id, { ...shapes, id, x: (id % columns) * side, y: Math.floor(id / columns) * side, arrived: now, seen: now, isReady: false });
      this.prune();
    }
    this.onChange();
  }

  private prune() {
    if (this.tiles.size <= MAX_TILES) return;
    const oldest = [...this.tiles.values()].sort((a, b) => a.seen - b.seen);
    for (const tile of oldest.slice(0, this.tiles.size - MAX_TILES)) {
      if (tile.seen >= this.lastUpdate) break; // on screen
      this.tiles.delete(tile.id);
      if (tile.isReady) this.cover(tile, 0);
      this.onDrop(tile);
    }
  }

  markReady(tile: LotTile) {
    tile.isReady = true;
    this.cover(tile, 1);
  }

  private cover(tile: LotTile, value: 0 | 1) {
    for (const i of tile.members) this.covered[i] = value;
    this.version += 1;
  }

  /** The parcel a lot takes its value from: of those the map shows, the highest. -1 if none. */
  best({ tile, lot }: LotRef, state: MapState) {
    const values = this.parcels.values[state.variable];
    let best = -1;
    for (let k = tile.memberStart[lot]!; k < tile.memberStart[lot + 1]!; k++) {
      const i = tile.members[k]!;
      if (isShown(this.parcels, state, i) && (best < 0 || values[i]! > values[best]!)) best = i;
    }
    return best;
  }

  /** A lot's parcels that the map shows, highest value first. */
  shownIn({ tile, lot }: LotRef, state: MapState) {
    const values = this.parcels.values[state.variable];
    return [...tile.members.subarray(tile.memberStart[lot]!, tile.memberStart[lot + 1]!)]
      .filter((i) => isShown(this.parcels, state, i))
      .sort((a, b) => values[b]! - values[a]! || a - b);
  }

  /** The shown lot at a spot of the data (shares); where lots overlap, the smallest. */
  at(x: number, y: number, state: MapState): LotRef | null {
    const [gx, gy] = this.index.grid;
    let found: LotRef | null = null;
    let foundArea = Infinity;
    for (const { id, box } of this.entries) {
      if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) continue;
      const tile = this.tiles.get(id);
      if (!tile?.isReady) continue;
      const px = x * gx - tile.x;
      const py = y * gy - tile.y;
      const { boxes } = tile;
      for (let lot = 0; lot < tile.lotStart.length - 1; lot++) {
        const x0 = boxes[lot * 4]!, y0 = boxes[lot * 4 + 1]!, x1 = boxes[lot * 4 + 2]!, y1 = boxes[lot * 4 + 3]!;
        if (px < x0 || px > x1 || py < y0 || py > y1) continue;
        const area = (x1 - x0) * (y1 - y0);
        if (area >= foundArea || !contains(tile, lot, px, py) || this.best({ tile, lot }, state) < 0) continue;
        found = { tile, lot };
        foundArea = area;
      }
    }
    return found;
  }

  /** The lot a parcel is on, if its tile is here. */
  of(parcel: number): LotRef | null {
    if (!this.covered[parcel]) return null;
    for (const tile of this.tiles.values()) {
      const k = tile.members.indexOf(parcel);
      if (k < 0) continue;
      let lot = 0;
      while (tile.memberStart[lot + 1]! <= k) lot++;
      return { tile, lot };
    }
    return null;
  }

  /** A lot's rings as shares of the data, [x, y, x, y, …] each. */
  rings({ tile, lot }: LotRef) {
    const [gx, gy] = this.index.grid;
    const xy = new Float32Array(tile.vertices);
    const rings: number[][] = [];
    for (let r = tile.lotStart[lot]!; r < tile.lotStart[lot + 1]!; r++) {
      const ring: number[] = [];
      for (let v = tile.ringStart[r]!; v < tile.ringStart[r + 1]! - 1; v++) {
        ring.push((tile.x + xy[v * 3]!) / gx, (tile.y + xy[v * 3 + 1]!) / gy);
      }
      rings.push(ring);
    }
    return rings;
  }
}

/** Whether a lot holds a point: a line from it crosses the lot's edges an odd number of times. */
function contains(tile: LotTile, lot: number, px: number, py: number) {
  const xy = new Float32Array(tile.vertices);
  let isInside = false;
  for (let r = tile.lotStart[lot]!; r < tile.lotStart[lot + 1]!; r++) {
    for (let v = tile.ringStart[r]!; v < tile.ringStart[r + 1]! - 1; v++) {
      const ax = xy[v * 3]!, ay = xy[v * 3 + 1]!, bx = xy[v * 3 + 3]!, by = xy[v * 3 + 4]!;
      if (ay > py !== by > py && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) isInside = !isInside;
    }
  }
  return isInside;
}
