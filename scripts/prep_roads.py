"""
Builds public/data/roads.bin and roads.json from the OpenStreetMap roads in
Data/Roads/Roads_Clipped.shp (Geofabrik's roads layer, clipped to the county).
Adapted from the 311 apps' build_streets.py.

Roads are sorted into three tiers, drawn from the furthest zoom to the closest:
  1. Highways: motorways and their links
  2. Major roads: primary and secondary roads and their links
  3. Local streets: tertiary and residential roads and their links
Segments of the same tier and name are dissolved into as few lines as they join up
into, then simplified.

roads.bin holds, in order and each 4-byte aligned:
  line starts   uint32 x (lines + 1)   index of each line's first vertex
  vertices      uint16 x 2 per vertex  x, y on the parcels' grid (y up)
  anchors       uint16 x 4 per anchor  x, y, name index, tier
  anchor reach  int16 x 2 per anchor   half the label's chord, x and y on the grid
Lines run in tier order; anchors most important first. roads.json gives the counts
and the road names.

Run from the repo root after prep_data.py (it reads meta.json's bounds):
  python scripts/prep_roads.py
"""
import json
import math
import struct
from collections import defaultdict
from pathlib import Path

import shapefile  # pyshp
from shapely.geometry import LineString, MultiLineString
from shapely.ops import clip_by_rect, linemerge

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "Data" / "Roads" / "Roads_Clipped"
META = ROOT / "public" / "data" / "meta.json"
OUTPUT_BIN = ROOT / "public" / "data" / "roads.bin"
OUTPUT_JSON = ROOT / "public" / "data" / "roads.json"

GRID = 65535
# By tier: about 3 m for the roads seen close up, more for those also seen further out.
SIMPLIFY_DEGREES = {1: 0.00003, 2: 0.00003, 3: 0.00003}

TIERS = {
    "motorway": 1, "motorway_link": 1,
    "primary": 2, "primary_link": 2, "secondary": 2, "secondary_link": 2,
    "tertiary": 3, "tertiary_link": 3, "residential": 3,
}
# Links (ramps) aren't labelled.
UNLABELED = {"motorway_link", "primary_link", "secondary_link", "tertiary_link"}

# A label is placed on each stretch of about this many metres, by tier. Curvy
# stretches are halved until they're nearly straight, down to MIN_LABEL_METRES.
LABEL_METRES = {1: 1600, 2: 800, 3: 400}
MIN_LABEL_METRES = 60
# Path length over chord length that still counts as straight.
STRAIGHTNESS = 1.08


def main():
    lon0, lat0, lon1, lat1 = json.loads(META.read_text(encoding="utf-8"))["bounds"]
    middle = math.radians((lat0 + lat1) / 2)
    metres_x = 111_320 * math.cos(middle)
    metres_y = 110_540

    def grid(lon, lat):
        return (lon - lon0) / (lon1 - lon0) * GRID, (lat - lat0) / (lat1 - lat0) * GRID

    def metres(a, b):
        return math.hypot((b[0] - a[0]) * metres_x, (b[1] - a[1]) * metres_y)

    # Segments grouped by what they'll be merged into: same tier, labelling and name.
    groups = defaultdict(list)
    reader = shapefile.Reader(str(SOURCE))
    fields = [f[0] for f in reader.fields[1:]]
    fclass_at, name_at = fields.index("fclass"), fields.index("name")
    for shape_record in reader.iterShapeRecords():
        record = shape_record.record
        tier = TIERS.get(record[fclass_at])
        if tier is None:
            continue
        name = (record[name_at] or "").strip()
        labeled = bool(name) and record[fclass_at] not in UNLABELED
        shape = shape_record.shape
        parts = list(shape.parts) + [len(shape.points)]
        for start, end in zip(parts, parts[1:]):
            if end - start >= 2:
                groups[(tier, labeled, name)].append(LineString(shape.points[start:end]))

    names = []
    name_index = {}
    lines = []  # (tier, [(lon, lat), ...])
    anchors = []  # (tier, -chord, x, y, dx, dy, name)

    def add_anchors(tier, name, coords):
        """Places labels along a line, on stretches straight enough for straight text."""
        lengths = [0.0]
        for a, b in zip(coords, coords[1:]):
            lengths.append(lengths[-1] + metres(a, b))
        total = lengths[-1]
        if total < MIN_LABEL_METRES:
            return

        def point_at(distance):
            for index in range(1, len(lengths)):
                if lengths[index] >= distance:
                    a, b = coords[index - 1], coords[index]
                    span = lengths[index] - lengths[index - 1]
                    t = 0 if span == 0 else (distance - lengths[index - 1]) / span
                    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
            return coords[-1]

        def place(start, end):
            a, b = point_at(start), point_at(end)
            chord = metres(a, b)
            length = end - start
            if length > 2 * MIN_LABEL_METRES and (chord == 0 or length / chord > STRAIGHTNESS):
                halfway = (start + end) / 2
                place(start, halfway)
                place(halfway, end)
                return
            if chord < MIN_LABEL_METRES:
                return
            center = grid(*point_at((start + end) / 2))
            ga, gb = grid(*a), grid(*b)
            if name not in name_index:
                name_index[name] = len(names)
                names.append(name)
            anchors.append((
                tier, -chord, round(center[0]), round(center[1]),
                round((gb[0] - ga[0]) / 2), round((gb[1] - ga[1]) / 2), name_index[name],
            ))

        count = max(1, round(total / LABEL_METRES[tier]))
        step = total / count
        for index in range(count):
            place(index * step, (index + 1) * step)

    for (tier, labeled, name), parts in groups.items():
        merged = linemerge(MultiLineString(parts))
        # The grid only covers the parcels' bounds, so roads are cut at its edges.
        clipped = clip_by_rect(merged, lon0, lat0, lon1, lat1)
        if clipped.is_empty:
            continue
        pieces = clipped.geoms if hasattr(clipped, "geoms") else [clipped]
        for piece in pieces:
            if piece.geom_type != "LineString" or len(piece.coords) < 2:
                continue
            simplified = list(piece.simplify(SIMPLIFY_DEGREES[tier]).coords)
            lines.append((tier, simplified))
            if labeled:
                add_anchors(tier, name, list(piece.coords))

    lines.sort(key=lambda line: line[0])
    # More important roads, then longer labels, claim their space first.
    anchors.sort(key=lambda anchor: (anchor[0], anchor[1]))

    tier_line_counts = [sum(1 for tier, _ in lines if tier == t) for t in (1, 2, 3)]
    line_starts = [0]
    vertices = []
    for _, coords in lines:
        for lon, lat in coords:
            x, y = grid(lon, lat)
            vertices += [min(GRID, max(0, round(x))), min(GRID, max(0, round(y)))]
        line_starts.append(len(vertices) // 2)

    def padded(data):
        return data + b"\0" * (-len(data) % 4)

    with open(OUTPUT_BIN, "wb") as out:
        out.write(padded(struct.pack(f"<{len(line_starts)}I", *line_starts)))
        out.write(padded(struct.pack(f"<{len(vertices)}H", *vertices)))
        flat = []
        reach = []
        for tier, _, x, y, dx, dy, name in anchors:
            flat += [x, y, name, tier]
            reach += [dx, dy]
        out.write(padded(struct.pack(f"<{len(flat)}H", *flat)))
        out.write(padded(struct.pack(f"<{len(reach)}h", *reach)))

    OUTPUT_JSON.write_text(
        json.dumps(
            {
                "lineCount": len(lines),
                "vertexCount": len(vertices) // 2,
                "anchorCount": len(anchors),
                "tierLineCounts": tier_line_counts,
                "names": names,
            },
            separators=(",", ":"),
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    print(
        f"{len(lines)} lines ({tier_line_counts}), {len(vertices) // 2} vertices, "
        f"{len(anchors)} labels, {len(names)} names; "
        f"{OUTPUT_BIN.name} {OUTPUT_BIN.stat().st_size / 1e6:.2f} MB, "
        f"{OUTPUT_JSON.name} {OUTPUT_JSON.stat().st_size / 1e6:.2f} MB"
    )


if __name__ == "__main__":
    main()
