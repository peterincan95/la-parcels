import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ColumnMenu } from "./ColumnMenu";
import { COLORMAPS } from "./colormaps.js";
import { CONFIG } from "./config.js";
import { AddressSearch } from "./AddressSearch";
import type { SearchResult } from "./findAddress";
import { addressOf, useAddress } from "./addresses";
import { isClassed, loadImage, loadMap, loadOutlines, loadParcels, loadRoads, VARIABLES, type MapData, type Parcels, type VariableKey } from "./data";
import { FilterPopover } from "./FilterPopover";
import { Legend } from "./Legend";
import { loadLotIndex, Lots, type LotRef } from "./lots";
import { MapOverlay } from "./mapOverlay";
import { ParcelPopup, type Selection } from "./ParcelPopup";
import { StatsPanel } from "./StatsPanel";
import { USER } from "./userSettings";
import { Settings } from "./SettingsPanel";
import { cityMenu, cityName, useMenu, useName, variableMenu } from "./menus";
import { PanZoom } from "./panZoom";
import { pointSize, Renderer, variableStyle } from "./renderer";
import {
  ALL_CITIES,
  ALL_USES,
  cityExtent,
  countTable,
  countWhere,
  formatExact,
  histogram,
  rampRange,
  buildRangeSummarizer,
  runInSlices,
  summarize,
  type RangeSummarizer,
  useMask,
  type UseKey,
} from "./selection";
import { ScaleBar, type ScaleBarHandle } from "./ScaleBar";
import { COPY } from "./strings.js";

const SCREEN_MARGIN = 16;
const NO_LIMIT = 3.4e38;

export function App() {
  const [loaded, setLoaded] = useState<{ parcels: Parcels; map: MapData | null } | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // The outlines are small and load alongside; without them the map still works.
    const map = loadMap().catch((e: Error) => {
      console.error(e);
      return null;
    });
    Promise.all([loadParcels(setProgress), map]).then(
      ([parcels, mapData]) => setLoaded({ parcels, map: mapData }),
      (e: Error) => {
        console.error(e);
        setError(e.message);
      },
    );
  }, []);

  if (error) return <p className="status">{COPY.loadError}</p>;
  if (!loaded) {
    return <p className="status">{COPY.loading.replace("{percent}", String(Math.floor(progress * 100)))}</p>;
  }
  return <ParcelMap parcels={loaded.parcels} map={loaded.map} />;
}

function ParcelMap({ parcels, map }: { parcels: Parcels; map: MapData | null }) {
  const { meta } = parcels;
  const [useKey, setUseKey] = useState<UseKey>(ALL_USES);
  const [city, setCity] = useState(ALL_CITIES);
  const [variable, setVariable] = useState<VariableKey>("year");
  const [range, setRange] = useState<[number, number] | null>(null);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  // Bumped by the dev editor after it changes copy or config.
  const [version, setVersion] = useState(0);

  const plot = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlayCanvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<Renderer | null>(null);
  const panZoom = useRef<PanZoom | null>(null);
  /** Redraws the outlines and labels; set by the map effect. */
  const drawOverlay = useRef(() => {});
  /** The picked city's name, for the overlay's highlight, or null for the whole county. */
  const pickedCity = useRef<string | null>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const filterPanel = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const marker = useRef<HTMLDivElement>(null);
  /** Re-reads the parcel under the pointer; set by the map effect. */
  const updateHover = useRef(() => {});
  // The clicked parcel, whose popup lists every variable.
  const [selected, setSelected] = useState<Selection | null>(null);
  const selectedRef = useRef<Selection | null>(null);
  selectedRef.current = selected;
  const address = useAddress(selected?.parcel ?? null);
  const popup = useRef<HTMLDivElement>(null);
  const scaleBar = useRef<ScaleBarHandle>(null);
  const selectedMarker = useRef<HTMLDivElement>(null);
  // Outlines of the lot under the pointer and the clicked one, once the map shows lots
  const hoverOutline = useRef<SVGPathElement>(null);
  const selectedOutline = useRef<SVGPathElement>(null);
  /** Moves the popup and its ring to the clicked parcel; set by the map effect. */
  const placePopup = useRef(() => {});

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

  // The stats panel: how many parcels the map shows, and each variable's mean over them.
  // Counting them all takes ~150 ms, too slow to follow a dragged handle, so while the
  // filter is open or set, a summarizer that answers any range in under 1 ms is built in the
  // background. Until it's ready, the count runs deferred, a little behind the handles.
  const [fast, setFast] = useState<{ key: unknown[]; summarize: RangeSummarizer } | null>(null);
  const fastKey = [parcels, variable, mask, city];
  const isFastReady = fast !== null && fast.key.every((part, i) => part === fastKey[i]);
  const needsFast = isFilterOpen || range !== null;
  useEffect(() => {
    if (!needsFast || isFastReady) return;
    const key = [parcels, variable, mask, city];
    const build = runInSlices(buildRangeSummarizer(parcels, variable, mask, city));
    build.done.then((summarize) => setFast({ key, summarize }));
    return build.stop;
  }, [needsFast, isFastReady, parcels, variable, mask, city]);
  const wholeSummary = useMemo(() => summarize(parcels, variable, mask, city, null), [parcels, variable, mask, city]);
  const deferredRange = useDeferredValue(isFastReady ? null : range);
  const slowSummary = useMemo(
    () => (deferredRange ? summarize(parcels, variable, mask, city, deferredRange) : null),
    [parcels, variable, mask, city, deferredRange],
  );
  const summary = useMemo(
    () => (!range ? wholeSummary : isFastReady ? fast!.summarize(range) : (slowSummary ?? wholeSummary)),
    [range, wholeSummary, isFastReady, fast, slowSummary],
  );

  const style = variableStyle(variable);
  const usesSelectedRange = USER.selectedRange ?? false;
  const hist = useMemo(
    () => (isFilterOpen ? histogram(parcels, variable, mask, city, CONFIG.histogramBins, style.scale, usesSelectedRange) : null),
    // version: the bin count and scale come from config
    [isFilterOpen, parcels, variable, mask, city, style.scale, usesSelectedRange, version],
  );
  // The ramp's ends: CONFIG's (null), or fitted to the picked use and city once there's a pick.
  const fitsRamp = usesSelectedRange && !isClassed(variable) && (useKey !== ALL_USES || city !== ALL_CITIES);
  const ramp = useMemo(
    () => (fitsRamp ? rampRange(parcels, variable, mask, city, CONFIG.selectedRangeTrim) : null),
    [fitsRamp, parcels, variable, mask, city, CONFIG.selectedRangeTrim],
  );

  // The map: one renderer and camera for the component's life.
  useEffect(() => {
    const r = new Renderer(canvas.current!, parcels);
    renderer.current = r;
    const element = plot.current!;
    let size = { width: 1, height: 1 };

    // Hillshade under the points, and outlines and labels over them.
    if (map) r.setHillshade(map.hillshade, loadImage);
    const overlay = map ? new MapOverlay(overlayCanvas.current!, map) : null;
    let overlayFrame = 0;
    const redrawOverlay = () => {
      if (!overlay || overlayFrame) return;
      overlayFrame = requestAnimationFrame(() => {
        overlayFrame = 0;
        overlay.draw(r.camera, r.fill, {
          cityLines: USER.cityOutlines ?? true,
          cityLabels: USER.cityLabels ?? true,
          picked: pickedCity.current,
          roads: USER.roads ?? true,
          metresPerPixel: r.metresPerPixel(),
        });
      });
    };

    // Roads load after the parcels and show when they arrive; the map works without them.
    let isGone = false;
    loadRoads().then(
      (roads) => {
        if (isGone) return;
        r.setRoads(roads);
        overlay?.setRoads(roads);
        redrawOverlay();
      },
      (e: Error) => console.error(e),
    );
    drawOverlay.current = redrawOverlay;

    // The finer outlines only matter zoomed in.
    if (overlay) {
      loadOutlines().then(
        (outlines) => {
          if (isGone) return;
          overlay.setOutlines(outlines);
          redrawOverlay();
        },
        (e: Error) => console.error(e),
      );
    }

    // So do the lots' index and, zoomed in, their tiles; without them parcels stay points.
    let lots: Lots | null = null;
    loadLotIndex().then(
      (index) => {
        if (isGone) return;
        lots = new Lots(index, parcels, () => {
          r.requestRender();
          place(); // the clicked parcel's outline may have come
        });
        r.setLots(lots);
      },
      (e: Error) => console.error(e),
    );
    r.onLotsReady = () => {
      update();
      place();
    };

    // Hover tooltip: past CONFIG.tooltipMinZoom, the shown parcel nearest the pointer.
    let pointer: { x: number; y: number } | null = null;
    const hide = () => {
      tooltip.current?.classList.remove("shown");
      marker.current?.classList.remove("shown");
      hoverOutline.current?.setAttribute("d", "");
    };
    const view = () => ({ camera: r.camera, fill: r.fill, ...size });
    const dotSize = () => Math.min(CONFIG.pointSizeMax, pointSize() * r.camera.zoom ** CONFIG.pointGrowth);
    /** The map reads as lots rather than points. */
    const showsLots = () => lots !== null && r.lotsShown() >= 0.5;
    /** The spot of the data (shares) under a point on the map, and back. */
    const shareAt = (x: number, y: number): [number, number] => [
      r.camera.x + (x / size.width - 0.5) / (r.fill[0] * r.camera.zoom),
      r.camera.y - (y / size.height - 0.5) / (r.fill[1] * r.camera.zoom),
    ];
    const screenAt = (x: number, y: number) => ({
      x: size.width * (0.5 + (x - r.camera.x) * r.fill[0] * r.camera.zoom),
      y: size.height * (0.5 - (y - r.camera.y) * r.fill[1] * r.camera.zoom),
    });
    const outline = (path: SVGPathElement, lot: LotRef | null) => {
      const rings = lot ? lots!.rings(lot) : [];
      path.setAttribute("d", rings.map((ring) => {
        let d = "";
        for (let k = 0; k < ring.length; k += 2) {
          const { x, y } = screenAt(ring[k]!, ring[k + 1]!);
          d += `${k ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
        }
        return `${d}Z`;
      }).join(""));
    };
    /**
     * The shown parcel under a point on the map, and its lot once the map shows lots; only
     * from the tooltip's zoom in. A lot's parcel is the one that gives it its colour.
     */
    const pick = (x: number, y: number): { parcel: number; lot: LotRef | null } | null => {
      if (!r.state || r.camera.zoom < CONFIG.tooltipMinZoom) return null;
      const lot = showsLots() ? lots!.at(...shareAt(x, y), r.state) : null;
      if (lot) return { parcel: lots!.best(lot, r.state), lot };
      const radius = Math.max(CONFIG.tooltipPickRadius, dotSize() / 2 + 2);
      const parcel = r.picker.nearest(x, y, radius, view(), r.state, showsLots() ? lots!.covered : undefined);
      return parcel < 0 ? null : { parcel, lot: null };
    };
    const update = () => {
      const state = r.state;
      const isMoving = element.classList.contains("panning") || element.classList.contains("drifting");
      const isBusy = isMoving || document.body.dataset.devEditorMode;
      if (!pointer || !state || isBusy) return hide();
      const picked = pick(pointer.x, pointer.y);
      // The clicked parcel's popup already shows its value.
      if (!picked || selectedRef.current?.units.includes(picked.parcel)) return hide();
      const { parcel: i, lot } = picked;
      // A point's tooltip sits over the point, and a lot's follows the pointer.
      const at = lot ? pointer : r.picker.screenOf(i, view());
      const dot = lot ? 0 : dotSize();
      const tip = tooltip.current!;
      tip.querySelector(".tooltip-label")!.textContent = COPY.variables[state.variable];
      tip.querySelector(".tooltip-value")!.textContent = formatExact(state.variable, parcels.values[state.variable][i]!);
      tip.style.setProperty("--x", `${at.x}px`);
      tip.style.setProperty("--y", `${at.y - dot / 2}px`);
      tip.classList.add("shown");
      outline(hoverOutline.current!, lot);
      const ring = marker.current!;
      if (lot) return ring.classList.remove("shown");
      ring.style.setProperty("--x", `${at.x}px`);
      ring.style.setProperty("--y", `${at.y}px`);
      ring.style.setProperty("--size", `${dot + 6}px`);
      ring.classList.add("shown");
    };
    updateHover.current = update;

    // Click popup: anchored above the clicked parcel, or below it near the top of the map.
    // On a lot, that's the spot that was clicked.
    const place = () => {
      const selection = selectedRef.current;
      const box = popup.current!;
      const ring = selectedMarker.current!;
      const lot = selection && showsLots() ? lots!.of(selection.parcel) : null;
      outline(selectedOutline.current!, lot);
      if (!selection) return ring.classList.remove("shown");
      const at = selection.anchor ? screenAt(...selection.anchor) : r.picker.screenOf(selection.parcel, view());
      const dot = lot ? 0 : dotSize();
      const isBelow = at.y - dot / 2 - box.offsetHeight - 14 < 0;
      box.classList.toggle("below", isBelow);
      box.style.setProperty("--x", `${Math.min(size.width - box.offsetWidth / 2 - 8, Math.max(box.offsetWidth / 2 + 8, at.x))}px`);
      box.style.setProperty("--y", `${isBelow ? at.y + dot / 2 : at.y - dot / 2}px`);
      ring.style.setProperty("--x", `${at.x}px`);
      ring.style.setProperty("--y", `${at.y}px`);
      ring.style.setProperty("--size", `${dot + 6}px`);
      ring.classList.toggle("shown", !lot);
    };
    placePopup.current = place;
    // A click is a press and release that barely moves; drags pan instead.
    let pressed: { x: number; y: number } | null = null;
    const onDown = (event: PointerEvent) => {
      pressed = event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
    };
    const onUp = (event: PointerEvent) => {
      if (!pressed || document.body.dataset.devEditorMode) return;
      const moved = Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y);
      pressed = null;
      if (moved > 4) return;
      const { left, top } = element.getBoundingClientRect();
      const [x, y] = [event.clientX - left, event.clientY - top];
      const picked = pick(x, y);
      if (!picked) return setSelected(null);
      const { parcel, lot } = picked;
      setSelected(lot
        ? { parcel, units: lots!.shownIn(lot, r.state!), anchor: shareAt(x, y) }
        : { parcel, units: [parcel], anchor: null });
    };
    element.addEventListener("pointerdown", onDown);
    element.addEventListener("pointerup", onUp);
    // The popup sits on the map, so its own presses and wheel mustn't pan, zoom or pick.
    const keepToPopup = (event: Event) => event.stopPropagation();
    for (const type of ["pointerdown", "pointerup", "pointermove", "wheel"]) {
      popup.current!.addEventListener(type, keepToPopup);
    }
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      // Over the settings button or panel, which float on the map.
      if ((event.target as Element).closest(".settings")) return onLeave();
      const { left, top } = element.getBoundingClientRect();
      pointer = { x: event.clientX - left, y: event.clientY - top };
      update();
    };
    const onLeave = () => {
      pointer = null;
      hide();
    };
    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerleave", onLeave);

    const camera = new PanZoom(element, -1, CONFIG.maxZoom, (c) => {
      r.camera = c;
      r.requestRender();
      scaleBar.current?.update(r.metresAcross());
      redrawOverlay();
      update();
      place();
    }, () => (matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : CONFIG.panMomentum));
    panZoom.current = camera;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      size = { width, height };
      r.resize(width, height);
      overlay?.resize(width, height, r.fill);
      camera.setLayout(width, height, r.fill);
      place();
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      camera.destroy();
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerleave", onLeave);
      element.removeEventListener("pointerdown", onDown);
      element.removeEventListener("pointerup", onUp);
      for (const type of ["pointerdown", "pointerup", "pointermove", "wheel"]) {
        popup.current?.removeEventListener(type, keepToPopup);
      }
      cancelAnimationFrame(overlayFrame);
      isGone = true;
      lots?.destroy();
      updateHover.current = () => {};
      placePopup.current = () => {};
      drawOverlay.current = () => {};
      panZoom.current = null;
      renderer.current = null;
    };
  }, [parcels, map]);

  // Picking a city flies to it. Clearing the pick leaves the view where it is.
  useEffect(() => {
    if (city === ALL_CITIES) return;
    const extent = cityExtent(parcels, city);
    if (extent) panZoom.current?.fitBox(...extent);
  }, [parcels, city]);

  useEffect(() => {
    const r = renderer.current;
    if (!r) return;
    r.state = { variable, useMask: mask, city, range: range ?? [0, NO_LIMIT], ramp };
    pickedCity.current = city === ALL_CITIES ? null : meta.cities[city]!.name;
    r.requestRender();
    drawOverlay.current();
    updateHover.current();
  }, [variable, mask, city, range, ramp, version]);

  // Place the popup once it has its content (and so its size), and close it with Escape.
  useLayoutEffect(() => {
    placePopup.current();
    updateHover.current();
    if (selected === null) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelected(null);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [selected, address, variable, version]);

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
        "CONFIG.pointStacking": { type: "select", options: ["average", "random", "highest"].map((value) => ({ value, label: value })) },
        "CONFIG.pointOpacity": { min: 0.05, max: 1, step: 0.05 },
        "CONFIG.glowNear": { min: 0, max: 2, step: 0.05 },
        "CONFIG.glowFar": { min: 0, max: 2, step: 0.05 },
        "CONFIG.pointSizeMax": { min: 1, max: 40, step: 0.5, unit: "px" },
        "CONFIG.roundPointsFrom": { min: 1, max: 20, step: 0.5, unit: "px" },
        "CONFIG.mapFill": { min: 0.5, max: 1, step: 0.01 },
        "CONFIG.searchViewWidth": { min: 50, max: 2000, step: 50, unit: "m" },
        "CONFIG.scaleBarMaxWidth": { min: 40, max: 300, step: 10, unit: "px" },
        "CONFIG.maxZoom": { min: 10, max: 2000, step: 10 },
        "CONFIG.panMomentum": { min: 0, max: 500, step: 10, unit: "ms" },
        "CONFIG.lotsLoadFrom": { min: 0.5, max: 5, step: 0.1, unit: "m/px" },
        "CONFIG.lotsFadeFrom": { min: 0.5, max: 5, step: 0.1, unit: "m/px" },
        "CONFIG.lotsFadeTo": { min: 0.25, max: 5, step: 0.05, unit: "m/px" },
        "CONFIG.lotOpacity": { min: 0.05, max: 1, step: 0.05 },
        "CONFIG.lotGapWidth": { min: 0, max: 4, step: 0.25, unit: "px" },
        "CONFIG.lotGapFadeFrom": { min: 0.25, max: 5, step: 0.05, unit: "m/px" },
        "CONFIG.lotGapFadeTo": { min: 0.25, max: 5, step: 0.05, unit: "m/px" },
        "CONFIG.lotGlow": { min: 0, max: 1, step: 0.05 },
        "CONFIG.selectedRangeTrim": { min: 0, max: 0.2, step: 0.005 },
        "CONFIG.histogramBins": { min: 10, max: 120, step: 1 },
        "CONFIG.tooltipMinZoom": { min: 1, max: 100, step: 1 },
        "CONFIG.tooltipPickRadius": { min: 2, max: 30, step: 1, unit: "px" },
        "CONFIG.hillshadeOpacity": { min: 0, max: 1, step: 0.05 },
        "CONFIG.hillshadeGround": { min: 0, max: 120, step: 1 },
        "CONFIG.hillshadeShadow": { min: 0, max: 1, step: 0.05 },
        "CONFIG.hillshadeHighlight": { min: 0, max: 150, step: 1 },
        "CONFIG.hillshadeDetail": { min: 0.5, max: 6, step: 0.1, unit: "px" },
        "CONFIG.hillshadeFadeFrom": { min: 1, max: 200, step: 1, unit: "m/px" },
        "CONFIG.hillshadeFadeTo": { min: 1, max: 200, step: 1, unit: "m/px" },
        "CONFIG.countyLineWidth": { min: 0.5, max: 4, step: 0.25, unit: "px" },
        "CONFIG.cityLineWidth": { min: 0.25, max: 3, step: 0.25, unit: "px" },
        "CONFIG.cityLabelMinWidth": { min: 10, max: 300, step: 5, unit: "px" },
        "CONFIG.pickedCityLineWidth": { min: 0.5, max: 6, step: 0.25, unit: "px" },
        "CONFIG.unpickedOpacity": { min: 0, max: 1, step: 0.05 },
      };
      for (const tier of Object.keys(CONFIG.roadTiers)) {
        fields[`CONFIG.roadTiers.${tier}.width`] = { min: 0, max: 8, step: 0.25, unit: "px" };
        fields[`CONFIG.roadTiers.${tier}.brightness`] = { min: 0, max: 1, step: 0.01 };
        for (const key of ["fadeFrom", "fadeTo", "labelFrom"]) {
          fields[`CONFIG.roadTiers.${tier}.${key}`] = { min: 1, max: 1000, step: 1, unit: "m/px" };
        }
      }
      fields["CONFIG.roadLabelMax"] = { min: 0, max: 500, step: 10 };
      for (const key of VARIABLES) {
        if (isClassed(key)) continue;
        fields[`CONFIG.variables.${key}.colormap`] = { type: "select", options: colormaps };
        const { rampMax } = variableStyle(key);
        const range = key === "year" ? { min: 1800, max: 2030, step: 1 } : key === "lot" ? { min: 0.01, max: 1000, step: 0.01 } : { min: 1, max: rampMax * 10, step: 1 };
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
    if (isClassed(v)) setIsFilterOpen(false);
  };

  /** Goes to a searched address and opens its popup, or shows all of a street. */
  const goTo = async (result: SearchResult, unit: string | null) => {
    const found = result.parcels;
    const spot = (i: number) => [parcels.x[i]! / 65535, parcels.y[i]! / 65535] as const;
    if (result.kind === "street") {
      const xs = found.map((i) => spot(i)[0]);
      const ys = found.map((i) => spot(i)[1]);
      setSelected(null);
      panZoom.current?.fitBox(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
      return;
    }
    const values = parcels.values[variable];
    const units = [...found].sort((a, b) => values[b]! - values[a]!);
    const [x, y] = spot(units[0]!);
    const [lon0, lat0, lon1, lat1] = meta.bounds;
    const half = CONFIG.searchViewWidth / 2 / 111_320;
    const halfX = half / Math.cos(((lat0 + y * (lat1 - lat0)) * Math.PI) / 180) / (lon1 - lon0);
    // Wide and flat, so the width decides the zoom
    panZoom.current?.fitBox(x - halfX, y, x + halfX, y, 1);
    setSelected({ parcel: units[0]!, units, anchor: null });
    if (!unit || units.length < 2) return;
    try {
      const addresses = await Promise.all(units.map(addressOf));
      const at = addresses.findIndex((address) => address.endsWith(`#${unit}`));
      if (at >= 0) setSelected((s) => (s?.units === units ? { ...s, parcel: units[at]! } : s));
    } catch (error) {
      console.error(error); // the popup stays on the first unit
    }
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
            unsortedColumns={[0]}
            searchable={false}
          />
          <button
            type="button"
            ref={filterButton}
            className={range ? "filter-button active" : "filter-button"}
            disabled={isClassed(variable)}
            aria-label={COPY.filter.button}
            title={COPY.filter.button}
            aria-expanded={isFilterOpen}
            onClick={() => setIsFilterOpen(!isFilterOpen)}
          >
            {/* "funnel" from Pinhead (pinhead.ink), public domain, with room for its outline */}
            <svg viewBox="-1 1 17 15" aria-hidden="true">
              <path d="M0 2L15 2L9 9L9 13L6 15L6 9z" />
            </svg>
          </button>
        </h1>
        <AddressSearch parcels={parcels} onChoose={goTo} />
      </header>

      <div className="map" ref={plot}>
        <canvas ref={canvas} role="img" aria-label={COPY.map} />
        <canvas ref={overlayCanvas} className="map-overlay" aria-hidden="true" />
        <svg className="map-overlay lot-outlines" aria-hidden="true">
          <path ref={hoverOutline} />
          <path ref={selectedOutline} className="selected" />
        </svg>
        <StatsPanel summary={summary} variable={variable} />
        <Settings variable={variable} onChange={() => setVersion((v) => v + 1)} />
        <div className="hover-marker" ref={marker} aria-hidden="true" />
        <div className="hover-marker selected" ref={selectedMarker} aria-hidden="true" />
        <ParcelPopup ref={popup} parcels={parcels} selection={selected} address={address} variable={variable} onStep={(parcel) => setSelected((s) => s && { ...s, parcel })} onClose={() => setSelected(null)} />
        <div className="tooltip" ref={tooltip} aria-hidden="true">
          <span className="tooltip-label" />
          <span className="tooltip-value" />
        </div>
        <div className="map-key">
          <ScaleBar ref={scaleBar} />
          <Legend variable={variable} ramp={ramp} key={version} />
        </div>
        <footer className="credits">
          <p className="credits-byline">{COPY.credits.byline}</p>
          <p className="credits-data">{COPY.credits.data}</p>
        </footer>
      </div>

      {isFilterOpen && (
        <div className="filter-panel" ref={filterPanel} role="dialog" aria-label={COPY.filter.button}>
          <FilterPopover variable={variable} histogram={hist} range={range} onChange={setRange} />
        </div>
      )}
    </div>
  );
}
