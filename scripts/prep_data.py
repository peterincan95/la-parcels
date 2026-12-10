"""Assessor parcel roll CSV (+ lot polygons) -> public/data/parcels.bin + public/data/meta.json.

Usage: python scripts/prep_data.py [path/to/roll.csv]

Needs pyogrio (pip install pyogrio) to read the lot polygons' table,
Data/LACounty_Parcels.gdb/a00000071.gdbtable (the county's parcel layer in State Plane
zone 5, US feet), joined to the roll on AIN.

parcels.bin holds one column after another (column-major), so the app can hand
each column to WebGL as its own buffer. Column order, types and byte offsets
are in meta.json ("columns"). Every column has `count` entries:

  x, y    uint16  longitude / latitude scaled to 0-65535 across meta.bounds
  land    uint32  Land Value ($; under MIN_LAND is stored as 0, unknown)
  impr    uint32  Improvement Value ($)
  sqft    uint32  Square Footage (building area, ft²; under MIN_SQFT is stored as 0, unknown)
  lot     uint32  Lot Size (the lot polygon's area, ft²; 0 if there's no polygon or it's under MIN_LOT)
  lpsf    float32 Land Value per ft² of lot ($, to 3 significant figures). Condo units and the like share one stacked
                  lot polygon, so for them it's the stack's combined land value over the lot.
  total   uint32  Total Value ($): land, improvements, fixtures and personal property
  year    uint16  Year Built (0 = unknown)
  units   uint16  Number of Units (capped at 65535)
  use     uint16  index into meta.useCodes.combos (the 4 use-code levels)
  city    uint8   index into meta.cities (City Tax Rate Area)

Also writes Data/parcel_ains.txt, each parcel's AIN in file order, for prep_lots.py.

The raw export has an empty row after every record, and some parcels have no
coordinates; both are dropped.
"""
import csv
import glob
import json
import math
import os
import struct
import sys
from array import array

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "public", "data")
AINS = os.path.join(ROOT, "Data", "parcel_ains.txt")

LEVELS = ["Use Code 1st Digit", "Use Code 2nd Digit", "Use Code 3rd Digit", "Use Code 4th Digit"]
CITY = "City Tax Rate Area"
LAT, LON = "Location Latitude", " Location Longitude"
MIN_SQFT = 75  # smaller building areas are data errors, so they're treated as unknown
MIN_LAND = 1000  # $; smaller land values are data errors, so they're treated as unknown
MIN_LOT = 100  # ft²; smaller lot polygons are slivers, so they're treated as unknown
LOTS = os.path.join(ROOT, "Data", "LACounty_Parcels.gdb", "a00000071.gdbtable")
VALUES = {"land": "Land Value", "impr": "Improvement Value", "total": "Total Value", "sqft": "Square Footage",
          "year": "Year Built", "units": "Number of Units"}


def clean(s):
    return " ".join(s.split())


def title(s):
    """LOS ANGELES -> Los Angeles; keeps short joining words lower-case."""
    small = {"of", "the", "and", "de", "la", "del"}
    words = s.lower().split()
    return " ".join(w if (i and w in small) else w[:1].upper() + w[1:] for i, w in enumerate(words))


def num(s):
    try:
        return max(0, int(float(s)))
    except ValueError:
        return 0


def land_value(s):
    v = num(s)
    return v if v >= MIN_LAND else 0


def building_area(s):
    v = num(s)
    return v if v >= MIN_SQFT else 0


def three_figures(v):
    """Rounded to 3 significant figures, so the float column compresses far better."""
    return 0.0 if v <= 0 else round(v, 2 - math.floor(math.log10(v)))


def read_lots():
    """AIN -> (lot area in ft², stack key). Parcels sharing an identical polygon (same
    centre and area: condo units, mostly) share a stack key."""
    import pyogrio

    _, table = pyogrio.read_arrow(LOTS, columns=["AIN", "Shape_Area", "CENTER_X", "CENTER_Y"], read_geometry=False)
    ains = table.column("AIN").to_pylist()
    areas = table.column("Shape_Area").to_pylist()
    xs = table.column("CENTER_X").to_pylist()
    ys = table.column("CENTER_Y").to_pylist()
    lots = {}
    for ain, area, x, y in zip(ains, areas, xs, ys):
        if ain and area and x is not None and y is not None:
            lots[ain.strip()] = (area, (round(x, 1), round(y, 1), round(area)))
    print(f"{len(lots)} lot polygons")
    return lots


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else glob.glob(os.path.join(ROOT, "Data", "*.csv"))[0]
    lots = read_lots()
    rows = []  # (lon, lat, land, impr, year, units, combo, city, sqft, total, ain)
    combos, cities = {}, {}
    with open(src, encoding="utf-8-sig", newline="") as fh:
        for r in csv.DictReader(fh):
            if not r["AIN"].strip():
                continue
            try:
                lat, lon = float(r[LAT]), float(r[LON])
            except ValueError:
                continue
            if not (32 < lat < 35.5 and -119.5 < lon < -117):
                continue
            combo = tuple(clean(r[c]) for c in LEVELS)
            ci = combos.setdefault(combo, len(combos))
            city = title(clean(r[CITY])) or "Unknown"
            cy = cities.setdefault(city, len(cities))
            rows.append((lon, lat, land_value(r["Land Value"]), num(r["Improvement Value"]),
                         num(r["Year Built"]), min(65535, num(r["Number of Units"])), ci, cy,
                         building_area(r["Square Footage"]), num(r["Total Value"]), r["AIN"].strip()))
    n = len(rows)
    print(f"{n} parcels")
    with open(AINS, "w", encoding="ascii") as fh:
        fh.write("\n".join(r[10] for r in rows))

    # Each stack's combined land value, so a condo unit's land value per ft² is its complex's.
    stack_land = {}
    for row in rows:
        lot = lots.get(row[10])
        if lot and row[2] > 0:
            stack_land[lot[1]] = stack_land.get(lot[1], 0) + row[2]

    lon0 = min(r[0] for r in rows); lon1 = max(r[0] for r in rows)
    lat0 = min(r[1] for r in rows); lat1 = max(r[1] for r in rows)

    # Sorted lookups: cities alphabetically, combos by level names (case-insensitive)
    city_names = sorted(cities, key=str.lower)
    city_map = {cities[c]: i for i, c in enumerate(city_names)}
    level_names = [sorted({c[k] for c in combos}, key=lambda s: (s == "", s.lower())) for k in range(4)]
    level_idx = [{name: i for i, name in enumerate(names)} for names in level_names]
    combo_list = sorted(combos, key=lambda c: tuple(level_idx[k][c[k]] for k in range(4)))
    combo_map = {combos[c]: i for i, c in enumerate(combo_list)}
    combo_counts = [0] * len(combo_list)
    city_counts = [0] * len(city_names)

    cols = {k: array(t) for k, t in [("x", "H"), ("y", "H"), ("land", "I"), ("impr", "I"), ("sqft", "I"), ("total", "I"),
                                     ("lot", "I"), ("lpsf", "f"),
                                     ("year", "H"), ("units", "H"), ("use", "H"), ("city", "B")]}
    sx, sy = 65535 / (lon1 - lon0), 65535 / (lat1 - lat0)
    matched = 0
    for lon, lat, land, impr, year, units, ci, cy, sqft, total, ain in rows:
        lot = lots.get(ain)
        area = lot[0] if lot and lot[0] >= MIN_LOT else 0
        matched += area > 0
        cols["lot"].append(min(2**32 - 1, round(area)))
        cols["lpsf"].append(three_figures(stack_land.get(lot[1], 0) / area) if area and land > 0 else 0)
        u, c = combo_map[ci], city_map[cy]
        combo_counts[u] += 1
        city_counts[c] += 1
        cols["x"].append(round((lon - lon0) * sx))
        cols["y"].append(round((lat - lat0) * sy))
        cols["land"].append(land); cols["impr"].append(impr); cols["sqft"].append(sqft); cols["total"].append(total)
        cols["year"].append(year); cols["units"].append(units)
        cols["use"].append(u); cols["city"].append(c)

    os.makedirs(OUT, exist_ok=True)
    columns, offset = [], 0
    with open(os.path.join(OUT, "parcels.bin"), "wb") as fh:
        # 4-byte columns first, so every column starts on its own type's alignment
        for k in ["land", "impr", "sqft", "total", "lot", "lpsf", "x", "y", "year", "units", "use", "city"]:
            a = cols[k]
            if sys.byteorder != "little":
                a.byteswap()
            fh.write(a.tobytes())
            columns.append({"name": k, "type": {"H": "uint16", "I": "uint32", "B": "uint8", "f": "float32"}[a.typecode],
                            "offset": offset})
            offset += len(a) * a.itemsize
    meta = {
        "count": n,
        "bytes": offset,
        "bounds": [lon0, lat0, lon1, lat1],
        "columns": columns,
        "cities": [{"name": c, "count": city_counts[i]} for i, c in enumerate(city_names)],
        "useCodes": {
            "levels": level_names,
            # each combo: [level0, level1, level2, level3, count]
            "combos": [[level_idx[k][c[k]] for k in range(4)] + [combo_counts[i]] for i, c in enumerate(combo_list)],
        },
    }
    with open(os.path.join(OUT, "meta.json"), "w", encoding="utf-8") as fh:
        json.dump(meta, fh, separators=(",", ":"))
    print(f"{matched} parcels with a lot size")
    for key in ("land", "sqft", "lot", "lpsf"):
        kept = sorted(v for v in cols[key] if v > 0)
        print(f"{key} kept:", len(kept), "min/p1/p50/max:",
              [kept[0], kept[len(kept) // 100], kept[len(kept) // 2], kept[-1]])
    print(f"wrote {offset / 1e6:.1f} MB, {len(combo_list)} use-code combos, {len(city_names)} cities")


if __name__ == "__main__":
    main()
