"""Lot polygons -> public/data/lots.bin + public/data/lots.json, the shapes the map
swaps its points for once zoomed in.

Usage: python scripts/prep_lots.py   (after prep_data.py, which writes Data/parcel_ains.txt)

Lots are simplified and sorted into square tiles of TILE_METRES by the middle of their
extent. A lot is never cut: it's whole in one tile, and the index gives each tile's true
extent. Parcels that share one polygon (condo units, mostly) become one lot that lists
them all. Lots hold shapes and parcel numbers only; their values come from parcels.bin.

lots.bin is the tiles one after another, each compressed on its own (raw deflate), so the
app can fetch just the ones it needs with range requests. Once inflated, a tile is:

  uint32 x 7   counts: lots, rings, vertices, then the byte lengths of streams 1-4
  stream 1     per lot: its number of rings, then its number of parcels
  stream 2     per ring: its number of vertices x 2, plus 1 if it's a hole
  stream 3     parcel numbers (indexes into parcels.bin), each as the step from the one before
  stream 4     x of every vertex, then y of every vertex, each as the step from the one
               before (a ring's first vertex, from the previous ring's first)

Streams are LEB128 varints; steps are zigzag coded. Rings aren't closed. Coordinates are
in units of UNIT metres from the tile's south-west corner: `grid` units span the
parcels' bounds in x and y, the same equirectangular space the map draws in (y up).
"""
import json
import math
import struct
import sys
import time
import zlib
from pathlib import Path

import numpy as np
import pyogrio
import shapely
from pyproj import Transformer

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "Data" / "LACounty_Parcels.gdb" / "a00000071.gdbtable"
AINS = ROOT / "Data" / "parcel_ains.txt"
OUT = ROOT / "public" / "data"

FOOT = 1200 / 3937  # metres in a US survey foot
TOLERANCE = 0.15  # metres; under half a pixel at the closest zoom
UNIT = 0.1  # metres
TILE_METRES = 2000
MIN_LOT = 100  # ft2, as in prep_data.py: smaller polygons are slivers
CHUNK = 200_000


def varints(values):
    """Unsigned integers as LEB128 bytes."""
    v = np.asarray(values, dtype=np.uint64)
    if not len(v):
        return b""
    parts = np.stack([(v >> np.uint64(7 * k)) & np.uint64(127) for k in range(5)], axis=1).astype(np.uint8)
    size = 1 + sum((v >> np.uint64(7 * k) > 0).astype(np.int64) for k in range(1, 5))
    column = np.arange(5)
    parts[column < size[:, None] - 1] |= 128
    return parts[column < size[:, None]].tobytes()


def zigzag(steps):
    s = np.asarray(steps, dtype=np.int64)
    return ((s << 1) ^ (s >> 63)).astype(np.uint64)


def read_lots(parcel_of):
    """Every lot with a parcel in the roll: simplified polygons, parcel numbers and stack keys."""
    total = pyogrio.read_info(SRC)["features"]
    geoms, parcels, keys = [], [], []
    began = time.time()
    for start in range(0, total, CHUNK):
        _, _, wkb, (ains, areas, xs, ys) = pyogrio.raw.read(
            SRC, columns=["AIN", "Shape_Area", "CENTER_X", "CENTER_Y"], skip_features=start, max_features=CHUNK)
        parcel = np.array([parcel_of.get(a.strip(), -1) if isinstance(a, str) else -1 for a in ains], dtype=np.int64)
        keep = (parcel >= 0) & (areas >= MIN_LOT)
        g = shapely.force_2d(shapely.from_wkb(wkb[keep]))
        geoms.append(shapely.simplify(g, TOLERANCE / FOOT, preserve_topology=True))
        parcels.append(parcel[keep])
        keys.append(np.column_stack([np.round(xs[keep], 1), np.round(ys[keep], 1), np.round(areas[keep])]))
        print(f"[1/3] reading lots {min(start + CHUNK, total):,}/{total:,}  {time.time() - began:.0f}s", flush=True)
    return np.concatenate(geoms), np.concatenate(parcels), np.concatenate(keys)


def main():
    meta = json.loads((OUT / "meta.json").read_text(encoding="utf-8"))
    lon0, lat0, lon1, lat1 = meta["bounds"]
    ains = AINS.read_text(encoding="ascii").split("\n")
    if len(ains) != meta["count"]:
        sys.exit(f"{AINS.name} has {len(ains)} parcels and meta.json {meta['count']}: run prep_data.py again")
    parcel_of = {ain: i for i, ain in enumerate(ains)}
    geoms, parcels, keys = read_lots(parcel_of)

    # Every polygon row of one parcel or one stack becomes one lot. Sorting by parcel first
    # keeps neighbours (and so small steps) together.
    print("[2/3] grouping stacks and projecting", flush=True)
    by_parcel = np.argsort(parcels, kind="stable")
    geoms, parcels, keys = geoms[by_parcel], parcels[by_parcel], keys[by_parcel]
    _, first, group = np.unique(keys, axis=0, return_index=True, return_inverse=True)
    group = group.ravel()
    lots = geoms[first]
    lot_first_parcel = parcels[first]

    parts, part_lot = shapely.get_parts(lots, return_index=True)
    rings, ring_part = shapely.get_rings(parts, return_index=True)
    ring_lot = part_lot[ring_part]
    is_hole = np.concatenate([[False], ring_part[1:] == ring_part[:-1]])
    coords, coord_ring = shapely.get_coordinates(rings, return_index=True)
    # Rings repeat their first vertex at the end; drop it.
    last = np.concatenate([coord_ring[1:] != coord_ring[:-1], [True]])
    coords, coord_ring = coords[~last], coord_ring[~last]

    lon, lat = Transformer.from_crs(2229, 4326, always_xy=True).transform(coords[:, 0], coords[:, 1])
    metres_per_degree = 111_320
    mid_cos = math.cos(math.radians((lat0 + lat1) / 2))
    grid_x = round((lon1 - lon0) * metres_per_degree * mid_cos / UNIT)
    grid_y = round((lat1 - lat0) * metres_per_degree / UNIT)
    xy = np.column_stack([
        np.round((lon - lon0) / (lon1 - lon0) * grid_x),
        np.round((lat - lat0) / (lat1 - lat0) * grid_y),
    ]).astype(np.int64)

    # Rounding can leave a vertex on top of the one before it.
    same = np.concatenate([[False], (xy[1:] == xy[:-1]).all(axis=1) & (coord_ring[1:] == coord_ring[:-1])])
    xy, coord_ring = xy[~same], coord_ring[~same]
    ring_size = np.bincount(coord_ring, minlength=len(rings))
    good = ring_size >= 3
    xy = xy[good[coord_ring]]
    ring_lot, is_hole, ring_size = ring_lot[good], is_hole[good], ring_size[good]
    lot_rings = np.bincount(ring_lot, minlength=len(lots))
    print(f"      {len(parcels):,} parcels on {int((lot_rings > 0).sum()):,} lots, {len(ring_size):,} rings, {len(xy):,} vertices")

    # Each lot's extent and tile
    ring_start = np.concatenate([[0], np.cumsum(ring_size)])
    ring_min = np.minimum.reduceat(xy, ring_start[:-1], axis=0)
    ring_max = np.maximum.reduceat(xy, ring_start[:-1], axis=0)
    lot_min = np.full((len(lots), 2), 2**62, dtype=np.int64)
    lot_max = np.full((len(lots), 2), -(2**62), dtype=np.int64)
    np.minimum.at(lot_min, ring_lot, ring_min)
    np.maximum.at(lot_max, ring_lot, ring_max)
    side = round(TILE_METRES / UNIT)
    tiles_x, tiles_y = math.ceil(grid_x / side), math.ceil(grid_y / side)
    used = np.flatnonzero(lot_rings)
    middle = (lot_min[used] + lot_max[used]) // 2
    column = np.clip(middle[:, 0] // side, 0, tiles_x - 1)
    row = np.clip(middle[:, 1] // side, 0, tiles_y - 1)
    tile = row * tiles_x + column
    order = np.lexsort([lot_first_parcel[used], tile])
    used, tile = used[order], tile[order]

    lot_ring_start = np.concatenate([[0], np.cumsum(lot_rings)])  # rings are in lot order
    member_order = np.argsort(group, kind="stable")  # parcels by lot, rising within each
    members = parcels[member_order]
    member_start = np.concatenate([[0], np.cumsum(np.bincount(group, minlength=len(lots)))])

    def ranges(starts, sizes):
        """The numbers in each [start, start + size), one range after another."""
        ends = np.cumsum(sizes)
        return np.repeat(starts - (ends - sizes), sizes) + np.arange(ends[-1])

    print("[3/3] writing tiles", flush=True)
    names, at = np.unique(tile, return_index=True)
    at = np.append(at, len(tile))
    index = []
    offset = 0
    placed = np.zeros(meta["count"], dtype=bool)
    with open(OUT / "lots.bin", "wb") as fh:
        for t, (a, b) in zip(names, zip(at, at[1:])):
            ids = used[a:b]
            corner = np.array([t % tiles_x, t // tiles_x]) * side
            which_rings = ranges(lot_ring_start[ids], lot_rings[ids])
            sizes = ring_size[which_rings]
            v = xy[ranges(ring_start[which_rings], sizes)] - corner
            starts = np.concatenate([[0], np.cumsum(sizes)[:-1]])
            steps = np.diff(v, axis=0, prepend=np.zeros((1, 2), dtype=np.int64))
            steps[starts] = np.diff(v[starts], axis=0, prepend=np.zeros((1, 2), dtype=np.int64))
            stack = member_start[ids + 1] - member_start[ids]
            mine = members[ranges(member_start[ids], stack)]
            placed[mine] = True
            streams = [
                varints(np.concatenate([lot_rings[ids], stack])),
                varints(sizes * 2 + is_hole[which_rings]),
                varints(zigzag(np.diff(mine, prepend=0))),
                varints(zigzag(np.concatenate([steps[:, 0], steps[:, 1]]))),
            ]
            raw = struct.pack("<7I", len(ids), len(which_rings), len(v), *map(len, streams)) + b"".join(streams)
            packer = zlib.compressobj(9, zlib.DEFLATED, -15)
            data = packer.compress(raw) + packer.flush()
            fh.write(data)
            low, high = lot_min[ids].min(axis=0), lot_max[ids].max(axis=0)
            index.append([int(t), len(data), *map(int, low), *map(int, high)])
            offset += len(data)
    loose = np.flatnonzero(~placed)
    (OUT / "lots.json").write_text(json.dumps({
        "bytes": offset,
        "grid": [grid_x, grid_y],
        "side": side,
        "columns": tiles_x,
        # Each tile's number (row x columns + column), bytes in lots.bin, and extent x0, y0, x1, y1
        "tiles": index,
        # Parcels with no lot, which stay points at every zoom
        "loose": loose.tolist(),
    }, separators=(",", ":")), encoding="utf-8")
    largest = max(i[1] for i in index)
    print(f"lots.bin {offset / 1e6:.1f} MB in {len(index):,} tiles, largest {largest / 1e3:.0f} kB; "
          f"{len(loose):,} parcels without a lot")


if __name__ == "__main__":
    main()
