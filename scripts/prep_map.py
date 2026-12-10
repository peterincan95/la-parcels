"""
Builds the map's backdrop from the files in Data/ into public/data/:

  map.json              county outline, city outlines and label points, and where the
                        hillshade and mask images sit
  outlines.json         the same outlines to about a metre, for zooming in to lots
  hillshade-1.webp      hillshade from the full 1 arc-second DEM (about 30 m)
  hillshade-3.webp      from the DEM averaged over 3 × 3 cells (about 90 m)
  hillshade-8.webp      from the DEM averaged over 8 × 8 cells (about 240 m)
  county-mask.png       the county's land, to clip the hillshade to

Outlines are in the parcels' grid: 0–65535 across meta.json's bounds, y up. The DEM
is already in longitude/latitude, the same equirectangular grid the map draws in, so
the hillshade needs no warping: it's cropped to the county and shaded with each
row's true cell width in metres. The coarser hillshades come from an averaged DEM,
so they show generalized relief at small scales instead of noise.

Run from the repo root after prep_data.py (it reads meta.json's bounds):
  python scripts/prep_map.py
"""
import json
import math
from pathlib import Path

import numpy as np
import shapefile  # pyshp
from PIL import Image, ImageDraw
from pyproj import Transformer
from shapely.geometry import MultiPolygon, Polygon
from shapely.ops import polylabel, unary_union

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "Data"
OUT = ROOT / "public" / "data"

GRID = 65535
# Simplification, in degrees: about 20 m for the county, 15 m for cities.
COUNTY_TOLERANCE = 0.0002
CITY_TOLERANCE = 0.00015
# For outlines.json: about 1 m, on a grid FINE times finer.
FINE_TOLERANCE = 0.00001
FINE = 32

DEM_FILE = DATA / "DEM_Mosaic.tif"
NODATA_ABOVE = 1e30
METRES_PER_ARCSECOND = 30.87  # of latitude
# (averaging factor, vertical exaggeration). Averaging flattens slopes, so coarser
# levels get more exaggeration to keep the relief reading at the same strength.
LEVELS = [(1, 1.0), (3, 1.6), (8, 2.6)]
AZIMUTH = 315  # degrees clockwise from north
ALTITUDE = 45  # degrees above the horizon
MASK_FACTOR = 3  # the mask is drawn at the 90 m level's grid
MASK_SUPERSAMPLE = 4
WEBP_QUALITY = 82


def main():
    meta = json.loads((OUT / "meta.json").read_text())
    lon0, lat0, lon1, lat1 = meta["bounds"]
    to_lonlat = Transformer.from_crs(3857, 4326, always_xy=True).transform

    def grid(lon, lat):
        return round((lon - lon0) / (lon1 - lon0) * GRID), round((lat - lat0) / (lat1 - lat0) * GRID)

    def fine_rings(geometry):
        """Rings on the finer grid, each as [x, y, then the step to each next vertex]."""
        rings = []
        simple = geometry.simplify(FINE_TOLERANCE, preserve_topology=True)
        for polygon in simple.geoms if isinstance(simple, MultiPolygon) else [simple]:
            for ring in [polygon.exterior, *polygon.interiors]:
                flat, before = [], (0, 0)
                for lon, lat in ring.coords:
                    at = (round((lon - lon0) / (lon1 - lon0) * GRID * FINE), round((lat - lat0) / (lat1 - lat0) * GRID * FINE))
                    flat += [at[0] - before[0], at[1] - before[1]]
                    before = at
                rings.append(flat)
        return rings

    def rings_of(geometry):
        """A polygon or multipolygon's rings as flat [x, y, x, y, …] lists in the grid."""
        polygons = geometry.geoms if isinstance(geometry, MultiPolygon) else [geometry]
        rings = []
        for polygon in polygons:
            for ring in [polygon.exterior, *polygon.interiors]:
                flat = []
                for lon, lat in ring.coords:
                    flat.extend(grid(lon, lat))
                rings.append(flat)
        return rings

    # County: one feature, Web Mercator.
    county_json = json.loads((DATA / "LACountyBoundary.geojson").read_text())
    geometry = county_json["features"][0]["geometry"]
    polygons = geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]
    county = unary_union([
        Polygon(
            [to_lonlat(x, y) for x, y in polygon[0]],
            [[to_lonlat(x, y) for x, y in hole] for hole in polygon[1:]],
        )
        for polygon in polygons
    ])
    county_simple = county.simplify(COUNTY_TOLERANCE, preserve_topology=True)

    # Cities: incorporated places, Web Mercator. Names end in " city".
    mid_cos = math.cos(math.radians((lat0 + lat1) / 2))
    cities = []
    reader = shapefile.Reader(str(DATA / "IncorporatedPlaces" / "IncorporatedPlace_Clip"))
    for shape, record in zip(reader.shapes(), reader.records()):
        parts = list(shape.parts) + [len(shape.points)]
        rings = [[to_lonlat(x, y) for x, y in shape.points[a:b]] for a, b in zip(parts, parts[1:])]
        # Shapefile outer rings run clockwise and holes counterclockwise.
        outers, holes = [], []
        for ring in rings:
            area = sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(ring, ring[1:] + ring[:1]))
            (outers if area < 0 else holes).append(ring)
        shells = [Polygon(ring) for ring in outers]
        for hole in holes:
            for i, shell in enumerate(shells):
                if shell.contains(Polygon(hole).representative_point()):
                    shells[i] = Polygon(shell.exterior.coords, [*map(lambda r: r.coords, shell.interiors), hole])
                    break
        place = unary_union(shells).buffer(0)
        simple = place.simplify(CITY_TOLERANCE, preserve_topology=True)
        name = record["NAME"].removesuffix(" city")

        # Label at the largest part's pole of inaccessibility, worked out with x in
        # ground units so it isn't pulled east–west.
        largest = max(place.geoms, key=lambda g: g.area) if isinstance(place, MultiPolygon) else place
        stretched = Polygon([(x * mid_cos, y) for x, y in largest.exterior.coords])
        pole = polylabel(stretched, tolerance=0.0005)
        min_x, min_y, max_x, max_y = largest.bounds
        cities.append({
            "name": name,
            "rings": rings_of(simple),
            "fine": fine_rings(place),
            "label": list(grid(pole.x / mid_cos, pole.y)),
            # The largest part's width in grid units, so labels show once it's wide enough on screen.
            "width": round((max_x - min_x) / (lon1 - lon0) * GRID),
            "area": round(place.area * 1e6),
        })
    cities.sort(key=lambda c: -c["area"])

    hillshade = build_hillshades(county, grid, lon0, lat0, lon1, lat1)

    out = {
        "county": rings_of(county_simple),
        "cities": [{k: c[k] for k in ("name", "rings", "label", "width")} for c in cities],
        "hillshade": hillshade,
    }
    (OUT / "map.json").write_text(json.dumps(out, separators=(",", ":")))
    fine = {"scale": FINE, "county": fine_rings(county), "cities": [c["fine"] for c in cities]}
    (OUT / "outlines.json").write_text(json.dumps(fine, separators=(",", ":")))
    print(f"outlines.json: {(OUT / 'outlines.json').stat().st_size / 1e3:.0f} kB")
    points = sum(len(r) // 2 for c in out["cities"] for r in c["rings"]) + sum(len(r) // 2 for r in out["county"])
    print(f"map.json: {len(cities)} cities, {points} outline points, "
          f"{(OUT / 'map.json').stat().st_size / 1e3:.0f} kB")


def build_hillshades(county, grid, lon0, lat0, lon1, lat1):
    Image.MAX_IMAGE_PIXELS = None
    world = [float(v) for v in (DEM_FILE.with_suffix(".tfw")).read_text().split()]
    cell = world[0]  # degrees per cell (square cells)
    # The world file gives the centre of the top-left cell.
    dem_west = world[4] - cell / 2
    dem_north = world[5] + cell / 2
    dem = np.asarray(Image.open(DEM_FILE), dtype=np.float32)
    dem_rows, dem_cols = dem.shape

    # Crop to the county with a little margin, in whole cells, sized to divide by every factor.
    margin = 0.01
    c_west, c_south, c_east, c_north = county.bounds
    col0 = max(0, math.floor((c_west - margin - dem_west) / cell))
    col1 = min(dem_cols, math.ceil((c_east + margin - dem_west) / cell))
    row0 = max(0, math.floor((dem_north - (c_north + margin)) / cell))
    row1 = min(dem_rows, math.ceil((dem_north - (c_south - margin)) / cell))
    step = math.lcm(*(f for f, _ in LEVELS), MASK_FACTOR)
    col1 = col0 + (col1 - col0) // step * step
    row1 = row0 + (row1 - row0) // step * step
    crop = dem[row0:row1, col0:col1].copy()
    del dem
    crop[crop > NODATA_ABOVE] = 0
    crop[crop < 0] = 0  # the sea, and a few cells just below it at the coast
    west = dem_west + col0 * cell
    east = dem_west + col1 * cell
    north = dem_north - row0 * cell
    south = dem_north - row1 * cell
    rows, cols = crop.shape
    print(f"DEM crop: {cols} × {rows} cells, {west:.4f} to {east:.4f}, {south:.4f} to {north:.4f}")

    flat = math.sin(math.radians(ALTITUDE))
    levels = []
    for factor, exaggeration in LEVELS:
        z = crop.reshape(rows // factor, factor, cols // factor, factor).mean(axis=(1, 3)) if factor > 1 else crop
        shade = hillshade(z, factor, cell, north, exaggeration)
        image = Image.fromarray(np.round(shade * 255).astype(np.uint8), "L")
        path = OUT / f"hillshade-{factor}.webp"
        image.save(path, "WEBP", quality=WEBP_QUALITY, method=6)
        print(f"{path.name}: {image.width} × {image.height}, {path.stat().st_size / 1e6:.1f} MB")
        levels.append({"file": path.name, "factor": factor, "width": image.width, "height": image.height})

    # Mask: the county's land at the mask factor's grid, drawn large and shrunk so edges are soft.
    mask_cols, mask_rows = cols // MASK_FACTOR, rows // MASK_FACTOR
    big = Image.new("L", (mask_cols * MASK_SUPERSAMPLE, mask_rows * MASK_SUPERSAMPLE), 0)
    draw = ImageDraw.Draw(big)
    sx = big.width / (east - west)
    sy = big.height / (north - south)
    polygons = county.geoms if isinstance(county, MultiPolygon) else [county]
    for polygon in polygons:
        draw.polygon([((x - west) * sx, (north - y) * sy) for x, y in polygon.exterior.coords], fill=255)
        for hole in polygon.interiors:
            draw.polygon([((x - west) * sx, (north - y) * sy) for x, y in hole.coords], fill=0)
    mask = big.resize((mask_cols, mask_rows), Image.Resampling.BOX)
    mask.save(OUT / "county-mask.png", optimize=True)
    print(f"county-mask.png: {mask.width} × {mask.height}, {(OUT / 'county-mask.png').stat().st_size / 1e3:.0f} kB")

    # Where the images sit, as shares of the parcels' bounds (y up).
    share = lambda lon, lat: [(lon - lon0) / (lon1 - lon0), (lat - lat0) / (lat1 - lat0)]
    return {
        "extent": [*share(west, south), *share(east, north)],
        "flat": round(flat * 255),
        "levels": levels,
        "mask": "county-mask.png",
    }


def hillshade(z, factor, cell, north, exaggeration):
    """Horn's method, with each row's cell width in metres. Returns 0–1, flat ground at sin(altitude)."""
    rows, cols = z.shape
    padded = np.pad(z, 1, mode="edge")
    a, b, c = padded[:-2, :-2], padded[:-2, 1:-1], padded[:-2, 2:]
    d, f = padded[1:-1, :-2], padded[1:-1, 2:]
    g, h, i = padded[2:, :-2], padded[2:, 1:-1], padded[2:, 2:]
    size = cell * factor
    latitudes = north - (np.arange(rows) + 0.5) * size
    dx = (size * 3600 * METRES_PER_ARCSECOND * np.cos(np.radians(latitudes)))[:, None]
    dy = size * 3600 * METRES_PER_ARCSECOND
    dz_dx = ((c + 2 * f + i) - (a + 2 * d + g)) / (8 * dx) * exaggeration
    dz_dy = ((g + 2 * h + i) - (a + 2 * b + c)) / (8 * dy) * exaggeration  # rows run south
    slope = np.arctan(np.hypot(dz_dx, dz_dy))
    aspect = np.arctan2(dz_dy, -dz_dx)
    zenith = math.radians(90 - ALTITUDE)
    azimuth = math.radians((360 - AZIMUTH + 90) % 360)
    shade = math.cos(zenith) * np.cos(slope) + math.sin(zenith) * np.sin(slope) * np.cos(azimuth - aspect)
    return np.clip(shade, 0, 1).astype(np.float32)


if __name__ == "__main__":
    main()
