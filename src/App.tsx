import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ColumnMenu } from "./ColumnMenu";
import { COLORMAPS } from "./colormaps.js";
import { CONFIG } from "./config.js";
import { loadParcels, VARIABLES, type Parcels, type VariableKey } from "./data";
import { FilterPopover } from "./FilterPopover";
import { Legend } from "./Legend";
import { Settings } from "./SettingsPanel";
import { cityMenu, cityName, useMenu, useName, variableMenu } from "./menus";
import { PanZoom } from "./panZoom";
import { Renderer, variableStyle } from "./renderer";
import {
  ALL_CITIES,
  ALL_USES,
  countTable,
  countWhere,
  histogram,
  useMask,
  type UseKey,
} from "./selection";
import { COPY } from "./strings.js";

const SCREEN_MARGIN = 16;
const NO_LIMIT = 3.4e38;

export function App() {
  const [parcels, setParcels] = useState<Parcels | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadParcels(setProgress).then(setParcels, (e: Error) => {
      console.error(e);
      setError(e.message);
    });
  }, []);

  if (error) return <p className="status">{COPY.loadError}</p>;
  if (!parcels) {
    return <p className="status">{COPY.loading.replace("{percent}", String(Math.floor(progress * 100)))}</p>;
  }
  return <ParcelMap parcels={parcels} />;
}

function ParcelMap({ parcels }: { parcels: Parcels }) {
  const { meta } = parcels;
  const [useKey, setUseKey] = useState<UseKey>(ALL_USES);
  const [city, setCity] = useState(ALL_CITIES);
  const [variable, setVariable] = useState<VariableKey>("land");
  const [range, setRange] = useState<[number, number] | null>(null);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  // Bumped by the dev editor after it changes copy or config.
  const [version, setVersion] = useState(0);

  const plot = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<Renderer | null>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const filterPanel = useRef<HTMLDivElement>(null);

  const counts = useMemo(() => countTable(parcels), [parcels]);
  const mask = useMemo(() => useMask(parcels, useKey), [parcels, useKey]);
  const cityCount = meta.cities.length;

  // Menus, rebuilt when copy changes.
  const useItems = useMemo(() => useMenu(meta), [meta, version]);
  const cityItems = useMemo(() => cityMenu(meta), [meta, version]);
  const variableItems = useMemo(() => variableMenu(), [version]);

  // Counts of parcels each menu item would show, given the other two menus.
  const useCounts = useMemo(() => {
    const table = counts[variable];
    const totals = new Map<UseKey, number>();
    meta.useCodes.combos.forEach((combo, i) => {
      let n = 0;
      if (city === ALL_CITIES) for (let c = 0; c < cityCount; c++) n += table[i * cityCount + c]!;
      else n = table[i * cityCount + city]!;
      const keys = [ALL_USES, ...[1, 2, 3, 4].map((depth) => combo.slice(0, depth).join("/"))];
      for (const key of keys) totals.set(key, (totals.get(key) ?? 0) + n);
    });
    return totals;
  }, [counts, variable, city, meta, cityCount]);
  const countOfUse = useCallback((key: UseKey) => useCounts.get(key) ?? 0, [useCounts]);
  const countOfCity = useCallback(
    (c: number) => countWhere(counts[variable], cityCount, mask, c),
    [counts, variable, cityCount, mask],
  );
  const countOfVariable = useCallback(
    (v: VariableKey) => countWhere(counts[v], cityCount, mask, city),
    [counts, cityCount, mask, city],
  );

  const style = variableStyle(variable);
  const hist = useMemo(
    () => (isFilterOpen ? histogram(parcels, variable, mask, city, CONFIG.histogramBins, style.scale) : null),
    // version: the bin count and scale come from config
    [isFilterOpen, parcels, variable, mask, city, style.scale, version],
  );

  // The map: one renderer and camera for the component's life.
  useEffect(() => {
    const r = new Renderer(canvas.current!, parcels);
    renderer.current = r;
    const camera = new PanZoom(plot.current!, -1, CONFIG.maxZoom, (c) => {
      r.camera = c;
      r.requestRender();
    });
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      r.resize(width, height);
      camera.setLayout(width, height, r.fill);
    });
    observer.observe(plot.current!);
    return () => {
      observer.disconnect();
      camera.destroy();
      renderer.current = null;
    };
  }, [parcels]);

  useEffect(() => {
    const r = renderer.current;
    if (!r) return;
    r.state = { variable, useMask: mask, city, range: range ?? [0, NO_LIMIT] };
    r.requestRender();
  }, [variable, mask, city, range, version]);

  // The dev editor (dev server only) edits copy and config, then calls refresh.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    let unregister: (() => void) | undefined;
    let isCancelled = false;
    // @ts-ignore: a local JS package without types
    import("carto-dev-editor").then(({ editor }) => {
      if (isCancelled) return;
      const colormaps = COLORMAPS.map((m) => ({ value: m.id, label: `${m.library} · ${m.name}` }));
      const fields: Record<string, unknown> = {
        "CONFIG.pointSize": { min: 0.2, max: 6, step: 0.1, unit: "px" },
        "CONFIG.pointGrowth": { min: 0, max: 1, step: 0.05 },
        "CONFIG.pointOpacity": { min: 0.05, max: 1, step: 0.05 },
        "CONFIG.glowNear": { min: 0, max: 2, step: 0.05 },
        "CONFIG.glowFar": { min: 0, max: 2, step: 0.05 },
        "CONFIG.pointSizeMax": { min: 1, max: 40, step: 0.5, unit: "px" },
        "CONFIG.roundPointsFrom": { min: 1, max: 20, step: 0.5, unit: "px" },
        "CONFIG.mapFill": { min: 0.5, max: 1, step: 0.01 },
        "CONFIG.maxZoom": { min: 10, max: 1000, step: 10 },
        "CONFIG.histogramBins": { min: 10, max: 120, step: 1 },
      };
      for (const key of VARIABLES) {
        fields[`CONFIG.variables.${key}.colormap`] = { type: "select", options: colormaps };
        const { rampMax } = variableStyle(key);
        const range = key === "year" ? { min: 1800, max: 2030, step: 1 } : { min: 1, max: rampMax * 10, step: 1 };
        fields[`CONFIG.variables.${key}.rampMin`] = range;
        fields[`CONFIG.variables.${key}.rampMax`] = range;
      }
      unregister = editor.register("settings", {
        refresh: () => {
          document.title = COPY.pageTitle;
          setVersion((v) => v + 1);
          renderer.current?.requestRender();
        },
        fields,
      });
    });
    return () => {
      isCancelled = true;
      unregister?.();
    };
  }, []);

  const chooseVariable = (v: VariableKey) => {
    setVariable(v);
    setRange(null);
  };

  // The filter panel: kept on screen, with its arrow under the button.
  useLayoutEffect(() => {
    if (!isFilterOpen) return;
    const place = () => {
      const button = filterButton.current!.getBoundingClientRect();
      const panel = filterPanel.current!;
      const center = button.left + button.width / 2;
      const left = Math.max(
        SCREEN_MARGIN,
        Math.min(center - panel.offsetWidth / 2, window.innerWidth - panel.offsetWidth - SCREEN_MARGIN),
      );
      panel.style.setProperty("--panel-left", `${left}px`);
      panel.style.setProperty("--panel-top", `${button.bottom + 14}px`);
      panel.style.setProperty("--arrow-left", `${center - left}px`);
    };
    place();
    window.addEventListener("resize", place);
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!filterPanel.current?.contains(target) && !filterButton.current?.contains(target)) setIsFilterOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsFilterOpen(false);
        filterButton.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [isFilterOpen]);

  return (
    <div className="app">
      <header className="header">
        <h1 className="headline">
          <ColumnMenu
            id="use"
            label={COPY.headline.beforeUse}
            items={useItems}
            columnNames={COPY.useMenu.columns}
            searchLabel={COPY.useMenu.search}
            selected={useKey}
            selectedName={useName(meta, useKey)}
            onSelect={setUseKey}
            countOf={countOfUse}
          />
          <ColumnMenu
            id="city"
            label={COPY.headline.beforeCity}
            items={cityItems}
            columnNames={[COPY.cityMenu.column]}
            searchLabel={COPY.cityMenu.search}
            selected={city}
            selectedName={cityName(meta, city)}
            onSelect={setCity}
            countOf={countOfCity}
          />
          <ColumnMenu
            id="variable"
            label={COPY.headline.beforeVariable}
            items={variableItems}
            columnNames={[COPY.variableMenu.column]}
            searchLabel={COPY.variableMenu.search}
            selected={variable}
            selectedName={COPY.variables[variable]}
            onSelect={chooseVariable}
            countOf={countOfVariable}
            unsortedColumns={[0]}
            searchable={false}
          />
          <button
            type="button"
            ref={filterButton}
            className={range ? "filter-button active" : "filter-button"}
            aria-label={COPY.filter.button}
            title={COPY.filter.button}
            aria-expanded={isFilterOpen}
            onClick={() => setIsFilterOpen(!isFilterOpen)}
          >
            <svg viewBox="0 0 24 32" aria-hidden="true">
              <path d="M2 3h20l-7 11v15h-6V14z" />
            </svg>
          </button>
        </h1>
        <Settings variable={variable} onChange={() => setVersion((v) => v + 1)} />
      </header>

      <div className="map" ref={plot}>
        <canvas ref={canvas} role="img" aria-label={COPY.map} />
        <Legend variable={variable} key={version} />
      </div>

      {isFilterOpen && (
        <div className="filter-panel" ref={filterPanel} role="dialog" aria-label={COPY.filter.button}>
          <FilterPopover variable={variable} histogram={hist} range={range} onChange={setRange} />
        </div>
      )}
    </div>
  );
}
