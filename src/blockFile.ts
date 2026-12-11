import { BASE } from "./data";

export async function loadJson<T>(name: string): Promise<T> {
  const response = await fetch(`${BASE}${name}`);
  if (!response.ok) throw new Error(`${name}: ${response.status}`);
  return response.json();
}

/** A data file of raw-deflated blocks, read a block at a time by range request. */
export class BlockFile {
  /** The whole file, if the server ignored a range request and sent it all. */
  private whole: ArrayBuffer | null = null;

  constructor(private name: string) {}

  /** The block at these bytes, inflated. */
  async read(offset: number, length: number): Promise<Response> {
    let bytes = this.whole?.slice(offset, offset + length);
    if (!bytes) {
      const response = await fetch(`${BASE}${this.name}`, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
      if (!response.ok) throw new Error(`${this.name}: ${response.status}`);
      bytes = await response.arrayBuffer();
      if (response.status !== 206) {
        this.whole = bytes;
        bytes = bytes.slice(offset, offset + length);
      }
    }
    if (bytes.byteLength !== length) throw new Error(`${this.name}: expected ${length} bytes, got ${bytes.byteLength}`);
    return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")));
  }
}

/** Runs `make` once and keeps its result; after a failure, the next call tries again. */
export function once<T>(make: () => Promise<T>) {
  let kept: Promise<T> | null = null;
  return () => {
    if (!kept) {
      kept = make();
      kept.catch(() => (kept = null));
    }
    return kept;
  };
}

/** `once` for each number. */
export function oncePer<T>(make: (n: number) => Promise<T>) {
  const made = new Map<number, () => Promise<T>>();
  return (n: number) => {
    if (!made.has(n)) made.set(n, once(() => make(n)));
    return made.get(n)!();
  };
}
