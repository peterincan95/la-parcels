/**
 * Parcels' street addresses (scripts/prep_addresses.py), fetched a block at a time when a
 * popup needs one. Blocks already fetched are kept, so a neighbour's address is often there.
 */
import { useEffect, useState } from "react";
import { BlockFile, loadJson, once, oncePer } from "./blockFile";

const file = new BlockFile("addresses.bin");
/** `block` is the parcels per block, and `lengths` each block's bytes. */
const loadIndex = once(() => loadJson<{ block: number; lengths: number[] }>("addresses.json"));

const loadBlock = oncePer(async (number) => {
  const { lengths } = await loadIndex();
  const offset = lengths.slice(0, number).reduce((sum, n) => sum + n, 0);
  return (await (await file.read(offset, lengths[number]!)).text()).split("\n");
});

/** Addresses fetched so far, by parcel. */
const known = new Map<number, string>();

/** A parcel's address, or "" if it has none. */
export async function addressOf(parcel: number) {
  const { block } = await loadIndex();
  const lines = await loadBlock(Math.floor(parcel / block));
  const address = lines[parcel % block]!;
  known.set(parcel, address);
  return address;
}

/** The parcel's address: undefined while it loads, and "" if it has none or can't load. */
export function useAddress(parcel: number | null) {
  const [, setArrived] = useState(0);
  const [failed, setFailed] = useState<number | null>(null);
  useEffect(() => {
    if (parcel === null || known.has(parcel)) return;
    let isGone = false;
    addressOf(parcel).then(
      () => !isGone && setArrived((n) => n + 1),
      (error: Error) => {
        console.error(error);
        if (!isGone) setFailed(parcel);
      },
    );
    return () => {
      isGone = true;
    };
  }, [parcel]);
  if (parcel === null) return undefined;
  return known.get(parcel) ?? (failed === parcel ? "" : undefined);
}
