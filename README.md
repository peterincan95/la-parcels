# LA County Parcels

A dark, single-screen map of every LA County parcel, coloured by one variable.
The headline is the control panel: "Plot [use code] parcels in [city] by [variable]",
with a filter button that opens a histogram and a range slider for the variable.

Stack and approach follow the 311 apps (`../nyc-311-calls/docs/building-a-311-app.md`):
Vite, React and TypeScript, a hand-written WebGL2 point renderer, static binary data.

## Data

Sources, all in `Data/` (not in git):

- The LA County Assessor parcel data roll (2026), a 1.1 GB CSV.
- `LACounty_Parcels.gdb`: the county's lot polygons (State Plane zone 5, US feet). Only its one table, `a00000071.gdbtable`, is there, without the geodatabase's catalog, so it's read directly with `pyogrio` (`pip install pyogrio`).
- `LACountyBoundary.geojson` and `IncorporatedPlaces/` (Census incorporated places, a shapefile), both in Web Mercator. `CDP/` (unincorporated census places) isn't used yet.
- `Roads/Roads_Clipped.shp`: OpenStreetMap roads (Geofabrik's roads layer), clipped to the county.
- `DEM_Mosaic.tif`: a 1 arc-second (about 30 m) elevation mosaic in longitude/latitude, 119°W–117°W and 33°N–35°N.

```powershell
python scripts/prep_data.py
```

writes `public/data/parcels.bin` (column-major, about 75 MB) and `public/data/meta.json`.
The script's docstring lists the columns. Notes on the source:

- Every record is followed by an empty row, and about 10k parcels have no coordinates. Both are dropped (2,417,838 parcels remain).
- City is `City Tax Rate Area` (88 cities plus Unincorporated).
- Use code is the four `Use Code 1st–4th Digit` description fields, as four linked menu columns. A blank level shows as `COPY.useMenu.blank`, unless nothing below it has a name.
- Values of 0 are hidden for each variable (unknown year, vacant land, no units).
- Square footage under 75 ft² (238 parcels) and land value under $1,000 (17,232 parcels) are treated as unknown (0): those values are data errors. The cut-offs are `MIN_SQFT` and `MIN_LAND` in the prep script.
- Lot Size is the lot polygon's area (`Shape_Area`), joined on AIN: 2,413,597 parcels (99.8%) have one. Polygons under 100 ft² are slivers and count as unknown. The file holds ft², and the app converts to acres on load. Parcels that share one stacked polygon (condo units, mostly) each get the whole complex's lot.
- Total Value per Sq Ft isn't in the file: the app works it out on load (total value ÷ square footage, whole dollars), where both are known. Square Footage is the building's area.
- Type isn't in the file either: `src/typeClasses.ts` sorts each use code's first two levels into 15 classes on load (after `Mockups/ZoneClasses.png`, with Industrial split in three). Manufacturing takes light and heavy manufacturing, food and mineral processing; Warehousing takes warehousing and open storage; the rest, mostly parcels coded only as Industrial, go to Industrial - Other. Store takes Store and Store Combination, Office Building takes Office Building and Professional Building, 2–5 Units takes two to four units, and a missing use code has no class.

```powershell
python scripts/prep_lots.py
```

writes `lots.bin` (30.5 MB) and `lots.json` (its index): the lot polygons the map swaps points for once zoomed in. It needs `Data/parcel_ains.txt`, which `prep_data.py` writes, so rerun it whenever the parcels change. Lots are simplified to 0.15 m and sorted into 2,805 tiles of about 2 km, none over 71 kB, each compressed on its own so the app can fetch one with a range request. A lot is never cut: it's whole in one tile. The 358k parcels that share stacked polygons become one lot that lists them all. 3,102 parcels have no lot (or one under 100 ft²) and stay points at every zoom. The script's docstring describes the format.

```powershell
python scripts/prep_addresses.py
```

writes `addresses.bin` (8.6 MB) and `addresses.json` (its index): each parcel's street address from the roll, for the popup, in blocks of 1,024 parcels that the app fetches one at a time by range request (about 4 kB each). It also needs `Data/parcel_ains.txt`, so rerun it whenever the parcels change. 92% of parcels have a house number and street, and 3% only a street or rough location; the rest have none. It also writes `streets.bin` (4.6 MB) and `streets.json` (37,331 street names, about 180 kB gzipped) for the address search, which go from a street and house number to its parcels.

```powershell
python scripts/prep_map.py
```

then writes the backdrop into `public/data`: `map.json` (county and city outlines and label points, about 140 kB), three hillshades, a county mask, and `outlines.json` (the outlines again to about 1 m, for zooming in). The DEM is already in the map's equirectangular grid, so it's cropped rather than warped, and shaded with each row's true cell width. The hillshades come from the DEM averaged over 8 × 8, 3 × 3 and 1 × 1 cells (about 240 m, 90 m and 30 m), so zoomed out the relief is generalized rather than noisy; the map blends between them by zoom (`CONFIG.hillshadeDetail`). The DEM stops at 33°N, so San Clemente Island has an outline but no hillshade.

```powershell
python scripts/prep_roads.py
```

writes `roads.bin` (3.6 MB) and `roads.json` (road names), as the 311 apps' `build_streets.py` does. Roads go in three tiers: highways (motorways and links), major roads (primary and secondary) and local streets (tertiary and residential). Segments of one tier and name are dissolved into as few lines as they join into, then simplified to about 3 m: 212,097 segments become 90,333 lines. Each named road gets label spots along its straighter stretches.

## Run

```powershell
npm run dev
```

The dev server includes the in-app editor (`../carto-dev-editor`): copy is in `src/strings.js`,
the map's look in `src/config.js` (each variable's colour ramp, scale and ramp ends), styles in `src/styles.css`.

## Map

- There's no loading screen. The interface shows as soon as `meta.json` is in. The hillshade then fades in (`CONFIG.hillshadeFadeTime`), and the outlines and roads draw themselves in as each arrives, every line traced from its start to its end (highways and major roads as whole routes, joined in `src/roadRoutes.ts`) over `CONFIG.drawInTime`, and the parcels (75 MB unzipped, fetched at low priority) fade in over `CONFIG.parcelFadeTime`. Until then the stats show dashes, the menus have no counts and the filter is off. Visitors who prefer reduced motion get the lines whole.
- Type is coloured per class instead (`CONFIG.variables.type.colors`), with a classed legend; it has no filter, mean or ramp choice, so those are greyed out or left out while it's shown.
- Each variable has its own ramp from cmocean or Scientific colour maps (`src/colormaps.js`), on a log or linear scale.
- Where points overlap, `CONFIG.pointStacking` picks what shows. `average` (the default) gives each pixel the colour at its points' average place on the ramp, so on a log scale it's a geometric mean, and colours stay true to the legend. `random` puts a random point on top, in an order that stays fixed. `highest` puts the highest value on top, which makes dense areas look higher than they are. Type's classes have no average, so it uses `random` instead, as does a device without float render targets.
- Zoomed in, points fade into lot polygons between 3 and 2 metres per CSS px (`CONFIG.lots*`, `lot*`). Tiles start loading at 4, in a web worker (`src/lotWorker.ts`), and up to 80 are kept (`src/lots.ts`); a parcel stays a point until its tile is in, and everything stays points if the lots can't load. Tiles hold only shapes: colours come from the values already loaded, so changing the variable, menus or filter downloads nothing. `src/lotLayer.ts` draws them, with a thin gap cut along each edge.
- A lot shared by several parcels takes the highest value the map shows among them. Clicking it opens that parcel, with arrows to step through the rest.
- Road lines fade out as lots come in, since the gaps between lots show the streets; their names stay.
- From 5 metres per px in, only the points near the view are drawn, not all 2.4 million, which more than halves the time a frame takes.
- Under the points, a hillshade clipped to the county (greys in `CONFIG.hillshade*`); over them, the county outline, city outlines and city names. The settings panel can turn city outlines and names off.
- Roads, as in the 311 apps: grey lines (each tier `width` CSS px wide, drawn as thin quads since WebGL lines are 1 pixel) that show where the map is darker than they are, each tier fading in by map scale, with names along them closer in (`CONFIG.roadTiers`). The settings panel can hide them.
- Picking a city flies the map to its parcels, brightens its outline and name, and fades the other outlines and names (`CONFIG.pickedCity*`, `unpickedOpacity`). Menu and outline names are matched ignoring case and accents. Clearing the pick leaves the view where it is.
- The scale bar over the legend shows the longest round distance that fits in `CONFIG.scaleBarMaxWidth`: miles, then feet once a mile no longer fits. It's true along the middle of the view.
- The address search (`src/AddressSearch.tsx`, `src/findAddress.ts`) runs in the browser on the roll's own addresses, so nothing typed is sent anywhere. Street names load when the box is first used, then only the blocks of matching streets. It reads common street-type spellings, a direction, a unit (`#305`) and a trailing city. With no such house number it lists the nearest ones; with no number, streets by city. Choosing an address flies there and opens its popup, whatever the menus and filter show.
- A clicked parcel's popup gives its address, fetched then (`src/addresses.ts`), with nothing loaded up front.
- The stats panel (top right) shows how many parcels the map shows and each variable's mean over them, leaving out unknowns. On phones it shows only the count.
- The filter's histogram counts the picked parcels' values above 0, on the variable's scale. The slider spans the whole county's values.
- "Set range using selected data" in the settings panel fits the ranges to the picked use and city instead. The slider then spans their lowest to highest value. The ramp leaves out 2% at each end (`CONFIG.selectedRangeTrim`), so a few extremes don't flatten the rest, and keeps `rampMin` and `rampMax` while nothing is picked.
- Drag a handle, type a value (`122k`, `1.5M`, `1955`), or double-click the plot to clear it. Switching variables clears the filter.

## Hosting

- **App:** GitHub Pages. `.github/workflows/deploy-pages.yml` builds and deploys on every push to `main`.
- **Data:** Cloudflare R2 bucket `la-parcels-data`, served at `https://la-parcels-data.peteratwoodmaps.com/<version>/`. The workflow points `VITE_DATA_URL` there and leaves `data/` out of the Pages build.
- **New data:** after rebuilding, upload it to a new version folder with `.\scripts\upload_data.ps1 -Bucket la-parcels-data -Version <yyyy-mm>`, then change the address in the workflow. Files are cached for a year, so never overwrite a folder. Files go up gzipped except `lots.bin`, which the app reads in byte ranges. (If a server ignores the ranges and sends the whole file, the app uses that.)
