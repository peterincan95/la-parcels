"""Assessor parcel roll CSV -> addresses.bin, addresses.json, streets.bin and streets.json in public/data.

Usage: python scripts/prep_addresses.py [path/to/roll.csv]   (after prep_data.py, which writes Data/parcel_ains.txt)

The street address of each parcel, for the popup. The app fetches only the block with the
clicked parcel in it, by range request.

addresses.bin is one block after another, each raw-deflated on its own. A block is UTF-8
text: one line for each of BLOCK parcels, in parcels.bin order ("8321 Faust Ave",
"1100 Wilshire Blvd #2805"). A line is empty where the roll has no street. Where it has
one but no house number (vacant land, mostly), the line is the street or rough location.

addresses.json has `block` (parcels per block) and `lengths` (each block's bytes).

streets.bin goes the other way, for the address search: from a street and house number to
its parcels. It's also in raw-deflated blocks, each a run of streets in alphabetical order
with about STREET_BLOCK parcels. A block is LEB128 varints, in three runs over its parcels,
which go street by street and then by house number:

  numbers   house number, as the step from the one before (each street starts from 0)
  prefixes  index into streets.json's `prefixes`: what comes between number and street ("E", "1/2 W")
  parcels   parcel number, as the zigzag step from the one before (each block starts from 0)

streets.json has `names`, `counts` (parcels per street), `prefixes`, and `blocks`
([streets, bytes] for each block). Only parcels with a house number are in it.
"""
import csv
import glob
import json
import re
import sys
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "data"
AINS = ROOT / "Data" / "parcel_ains.txt"
BLOCK = 1024
STREET_BLOCK = 3000
FIELDS = ["AIN", "Address House Number", "Address House Number Fraction", "Direction", "Street", "Unit Number"]
COMPASS = {"NE", "NW", "SE", "SW"}


def clean(s):
    return " ".join(s.split())


def word(w):
    """FAUST -> Faust, 2ND -> 2nd, MCDONALD -> McDonald; R4, E and NW stay as they are."""
    if re.fullmatch(r"\d+(ST|ND|RD|TH)", w):
        return w.lower()
    if len(w) == 1 or w in COMPASS or any(c.isdigit() for c in w):
        return w
    if re.fullmatch(r"MC[A-Z]{3,}", w):
        return "Mc" + w[2:].capitalize()
    return w.capitalize()


def title(s):
    # Rough desert locations run 195 ST E together: 195 STE.
    s = re.sub(r"(\d(?:ST|ND|RD|TH)?) ST([EW])\b", r"\1 ST \2", s.upper())
    s = re.sub(r"[A-Z0-9]+", lambda m: word(m.group()), s)
    return re.sub(r"(?<=\w')\w\b", lambda m: m.group().lower(), s)


def unit_name(s):
    """NO 305, UNIT 305, APT 305 and 305 -> #305; STE 305 and the like keep their word."""
    s = re.sub(r"^(?:(?:NO|UNIT|APT|#)\b\.?|#)\s*", "", s.upper()).strip()
    if not s:
        return ""
    return title(s) if re.match(r"[A-Z]{2,} ", s) else "#" + s


def address(number, fraction, direction, street, unit):
    if not street:
        return ""
    number = number.lstrip("0")
    parts = [number, fraction if number else "", direction, title(street)]
    if unit and number:
        parts.append(unit_name(unit))
    return " ".join(p for p in parts if p)


def varints(values):
    out = bytearray()
    for v in values:
        while v > 127:
            out.append(v & 127 | 128)
            v >>= 7
        out.append(v)
    return bytes(out)


def deflate(raw):
    packer = zlib.compressobj(9, zlib.DEFLATED, -15)
    return packer.compress(raw) + packer.flush()


def write_streets(streets):
    """`streets` is {name: [(house number, prefix, parcel), ...]}."""
    names = sorted(streets, key=lambda s: (s.lower(), s))
    prefixes = sorted({prefix for entries in streets.values() for _, prefix, _ in entries})
    code = {prefix: i for i, prefix in enumerate(prefixes)}
    blocks = []
    with open(OUT / "streets.bin", "wb") as fh:
        at = 0
        while at < len(names):
            numbers, codes, parcels, first, last_parcel = [], [], [], at, 0
            while at < len(names) and len(numbers) < STREET_BLOCK:
                last = 0
                for number, prefix, parcel in sorted(streets[names[at]]):
                    numbers.append(number - last)
                    codes.append(code[prefix])
                    step = parcel - last_parcel
                    parcels.append(step * 2 if step >= 0 else -step * 2 - 1)
                    last, last_parcel = number, parcel
                at += 1
            data = deflate(varints(numbers) + varints(codes) + varints(parcels))
            fh.write(data)
            blocks.append([at - first, len(data)])
    (OUT / "streets.json").write_text(json.dumps({
        "names": names, "counts": [len(streets[name]) for name in names], "prefixes": prefixes, "blocks": blocks,
    }, separators=(",", ":")), encoding="utf-8")
    sizes = sorted(size for _, size in blocks)
    print(f"streets.bin {sum(sizes) / 1e6:.1f} MB: {len(names):,} streets in {len(blocks):,} blocks, "
          f"typically {sizes[len(sizes) // 2] / 1e3:.1f} kB, largest {sizes[-1] / 1e3:.1f} kB")


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else glob.glob(str(ROOT / "Data" / "*.csv"))[0]
    ains = AINS.read_text(encoding="ascii").split("\n")
    count = json.loads((OUT / "meta.json").read_text(encoding="utf-8"))["count"]
    if len(ains) != count:
        sys.exit(f"{AINS.name} has {len(ains)} parcels and meta.json {count}: run prep_data.py again")
    print(f"1/3 reading {count:,} parcels' addresses", flush=True)
    lines = dict.fromkeys(ains, "")
    parcel_of = {ain: i for i, ain in enumerate(ains)}
    streets = {}
    with open(src, encoding="utf-8-sig", newline="") as fh:
        reader = csv.reader(fh)
        header = next(reader)
        at = [header.index(name) for name in FIELDS]
        for row in reader:
            ain, *parts = (clean(row[i]) for i in at)
            if ain in lines:
                lines[ain] = address(*parts)
                number, fraction, direction, street, _ = parts
                if street and number.isdigit() and int(number):
                    prefix = " ".join(p for p in (fraction, direction) if p)
                    streets.setdefault(title(street), []).append((int(number), prefix, parcel_of[ain]))

    print("2/3 packing addresses", flush=True)
    lengths = []
    with open(OUT / "addresses.bin", "wb") as fh:
        for start in range(0, count, BLOCK):
            data = deflate("\n".join(lines[ain] for ain in ains[start:start + BLOCK]).encode("utf-8"))
            fh.write(data)
            lengths.append(len(data))
    (OUT / "addresses.json").write_text(json.dumps({"block": BLOCK, "lengths": lengths}, separators=(",", ":")), encoding="utf-8")
    numbered = sum(line[:1].isdigit() for line in lines.values())
    print(f"addresses.bin {sum(lengths) / 1e6:.1f} MB in {len(lengths):,} blocks, "
          f"typically {sorted(lengths)[len(lengths) // 2] / 1e3:.1f} kB, largest {max(lengths) / 1e3:.1f} kB; "
          f"{sum(map(bool, lines.values())):,} parcels with an address, {numbered:,} starting with a number")
    print("3/3 packing streets", flush=True)
    write_streets(streets)


if __name__ == "__main__":
    main()
