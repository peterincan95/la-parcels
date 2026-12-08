# LA County Parcels

A dark, single-screen map of every LA County parcel, coloured by one variable.
The headline is the control panel: "Plot [use code] parcels in [city] by [variable]",
with a filter button that opens a histogram and a range slider for the variable.

Stack and approach follow the 311 apps (`../nyc-311-calls/docs/building-a-311-app.md`):
Vite, React and TypeScript, a hand-written WebGL2 point renderer, static binary data.

## Data

Source: the LA County Assessor parcel data roll (2026), a 1.1 GB CSV in `Data/` (not in git).

```powershell
python scripts/prep_data.py
```

writes `public/data/parcels.bin` (column-major, about 46 MB) and `public/data/meta.json`.
The script's docstring lists the columns. Notes on the source:

- Every record is followed by an empty row, and about 10k parcels have no coordinates. Both are dropped (2,417,838 parcels remain).
- City is `City Tax Rate Area` (88 cities plus Unincorporated).
- Use code is the four `Use Code 1st–4th Digit` description fields, as four linked menu columns. A blank level shows as `COPY.useMenu.blank`, unless nothing below it has a name.
- Values of 0 are hidden for each variable (unknown year, vacant land, no units).
- Square footage under 75 ft² (238 parcels) and land value under $1,000 (17,232 parcels) are treated as unknown (0): those values are data errors. The cut-offs are `MIN_SQFT` and `MIN_LAND` in the prep script.

## Run

```powershell
npm run dev
```

The dev server includes the in-app editor (`../carto-dev-editor`): copy is in `src/strings.js`,
the map's look in `src/config.js` (each variable's colour ramp, scale and ramp ends), styles in `src/styles.css`.

## Map

- Each variable has its own ramp from cmocean or Scientific colour maps (`src/colormaps.js`), on a log or linear scale.
- Points are depth-tested on their value, so where points overlap the highest value is drawn on top.
- The filter's histogram covers the picked parcels' values above 0, on the variable's scale. Drag a handle, type a value (`122k`, `1.5M`, `1955`), or double-click the plot to clear it. Switching variables clears the filter.

## Hosting

- **App:** GitHub Pages. `.github/workflows/deploy-pages.yml` builds and deploys on every push to `main`.
- **Data:** Cloudflare R2 bucket `la-parcels-data`, served at `https://la-parcels-data.peteratwoodmaps.com/<version>/`. The workflow points `VITE_DATA_URL` there and leaves `data/` out of the Pages build.
- **New data:** after rebuilding, upload it to a new version folder with `.\scripts\upload_data.ps1 -Bucket la-parcels-data -Version <yyyy-mm>`, then change the address in the workflow. Files are cached for a year, so never overwrite a folder.
