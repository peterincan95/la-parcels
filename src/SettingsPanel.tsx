import { useEffect, useRef, useState } from "react";
import { isClassed, type VariableKey } from "./data";
import { colorsOf, gradientCss, pointOpacity, pointSize, variableStyle } from "./renderer";
import { COPY } from "./strings.js";
import { darkFirstReverse, RAMP_GROUPS, resetUser, saveUser, USER } from "./userSettings";

const SIZE = { min: 0.2, max: 4, step: 0.1 };
const OPACITY = { min: 0.05, max: 1, step: 0.05 };

function Slider({
  id,
  label,
  value,
  range,
  format,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  range: { min: number; max: number; step: number };
  format: (value: number) => string;
  onChange: (value: number) => void;
}) {
  return (
    <div className="settings-slider">
      <label htmlFor={id}>{label}</label>
      <output htmlFor={id}>{format(value)}</output>
      <input
        id={id}
        type="range"
        {...range}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </div>
  );
}

/** The sliders button floating over the map's top left, and the panel it opens. */
export function Settings({ variable, onChange }: { variable: VariableKey; onChange: () => void }) {
  const [isOpen, setIsOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  // It floats on the map, so its presses and wheel mustn't pan, zoom or pick parcels.
  useEffect(() => {
    const element = root.current!;
    const keepHere = (event: Event) => event.stopPropagation();
    const types = ["pointerdown", "pointerup", "wheel", "dblclick"];
    for (const type of types) element.addEventListener(type, keepHere);
    return () => {
      for (const type of types) element.removeEventListener(type, keepHere);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setIsOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setIsOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [isOpen]);

  const apply = (change: () => void) => {
    change();
    saveUser();
    onChange();
  };

  const { colormap, reverseColormap } = variableStyle(variable);
  // Type has a colour per class (set in config), so its ramps are greyed out.
  const rampsOff = isClassed(variable);
  const chooseRamp = (id: string) =>
    apply(() => (USER.ramps[variable] = { colormap: id, reverseColormap: darkFirstReverse(id) }));

  return (
    <div className="settings" ref={root}>
      <button
        type="button"
        ref={button}
        className="settings-button"
        aria-label={COPY.settings.button}
        title={COPY.settings.button}
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
      >
        {/* Sliders: three tracks, each with a knob */}
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 6h18M3 12h18M3 18h18" />
          <circle cx="8" cy="6" r="2.4" />
          <circle cx="16" cy="12" r="2.4" />
          <circle cx="10" cy="18" r="2.4" />
        </svg>
      </button>

      {isOpen && (
        <div className="settings-panel" role="dialog" aria-label={COPY.settings.button}>
          <Slider
            id="point-size"
            label={COPY.settings.pointSize}
            value={pointSize()}
            range={SIZE}
            format={(v) => `${v.toFixed(1)} px`}
            onChange={(v) => apply(() => (USER.pointSize = v))}
          />
          <Slider
            id="point-opacity"
            label={COPY.settings.pointOpacity}
            value={pointOpacity()}
            range={OPACITY}
            format={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => apply(() => (USER.pointOpacity = v))}
          />

          <div className="settings-toggles">
            <label className="settings-toggle">
              <input
                type="checkbox"
                checked={USER.cityOutlines ?? true}
                onChange={(event) => apply(() => (USER.cityOutlines = event.target.checked))}
              />
              {COPY.settings.cityOutlines}
            </label>
            <label className="settings-toggle">
              <input
                type="checkbox"
                checked={USER.cityLabels ?? true}
                onChange={(event) => apply(() => (USER.cityLabels = event.target.checked))}
              />
              {COPY.settings.cityLabels}
            </label>
            <label className="settings-toggle">
              <input
                type="checkbox"
                checked={USER.roads ?? true}
                onChange={(event) => apply(() => (USER.roads = event.target.checked))}
              />
              {COPY.settings.roads}
            </label>
            <label className="settings-toggle">
              <input
                type="checkbox"
                checked={USER.selectedRange ?? false}
                onChange={(event) => apply(() => (USER.selectedRange = event.target.checked))}
              />
              {COPY.settings.selectedRange}
            </label>
          </div>

          <fieldset className="settings-colors" disabled={rampsOff}>
          <div className="settings-ramps-head">
            <h2>{COPY.settings.colors.replace("{variable}", COPY.variables[variable])}</h2>
            <label className="settings-reverse">
              <input
                type="checkbox"
                checked={reverseColormap}
                onChange={(event) =>
                  apply(() => (USER.ramps[variable] = { colormap, reverseColormap: event.target.checked }))
                }
              />
              {COPY.settings.reverse}
            </label>
          </div>
          <div className="settings-ramps" role="radiogroup" aria-label={COPY.settings.colors.replace("{variable}", COPY.variables[variable])}>
            {RAMP_GROUPS.map(({ type, maps }) => [
              <h3 key={type} className="settings-ramp-group">{COPY.settings.rampGroups[type]}</h3>,
              ...maps.map((map) => {
              const isChosen = !rampsOff && map.id === colormap;
              const reverse = isChosen ? reverseColormap : darkFirstReverse(map.id);
              return (
                <button
                  type="button"
                  key={map.id}
                  role="radio"
                  aria-checked={isChosen}
                  className="settings-ramp"
                  onClick={() => chooseRamp(map.id)}
                >
                  <span className="settings-ramp-bar" style={{ background: gradientCss(colorsOf(map.id, reverse)) }} />
                  <span className="settings-ramp-name">{map.name}</span>
                </button>
              );
              }),
            ])}
          </div>
          </fieldset>

          <button type="button" className="settings-reset" onClick={() => apply(resetUser)}>
            {COPY.settings.reset}
          </button>
        </div>
      )}
    </div>
  );
}
