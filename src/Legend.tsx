import { Fragment } from "react";
import { isClassed, type VariableKey } from "./data";
import { gradientCss, rampColors, variableStyle } from "./renderer";
import { CONFIG } from "./config.js";
import { TYPE_CLASSES, type TypeGroup } from "./typeClasses";
import { formatValue, parseValue, toT, type Scale } from "./selection";
import { COPY } from "./strings.js";

/** Tick values for a log scale: 1, 10, 100... with 2 and 5 between when there's room. */
function logTicks(min: number, max: number) {
  const decades = Math.log10(max / min);
  const steps = decades <= 2.5 ? [1, 2, 5] : decades <= 4 ? [1, 3] : [1];
  const ticks: number[] = [];
  for (let p = Math.floor(Math.log10(min)); p <= Math.ceil(Math.log10(max)); p++) {
    for (const s of steps) {
      const v = s * 10 ** p;
      if (v >= min * 0.999 && v <= max * 1.001) ticks.push(v);
    }
  }
  return ticks;
}

/** Tick values for a linear scale, on a round step giving 4–7 ticks. `least` is the smallest step. */
function linearTicks(min: number, max: number, least = 0) {
  const rough = (max - min) / 5;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= least && (max - min) / s <= 6) ?? least;
  const ticks: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max; v += step) ticks.push(v);
  return ticks;
}

/**
 * Type's key, after Mockups/ZoneClasses.png: a group's classes under its name, and a
 * class on its own (Institutional) as a swatch beside a name of a group's size. Every row
 * is a swatch column and a name column, so all swatches and all names line up.
 */
function ClassLegend() {
  const rows: { group?: TypeGroup; classes: (typeof TYPE_CLASSES)[number][] }[] = [];
  for (const c of TYPE_CLASSES) {
    const group = "group" in c ? c.group : undefined;
    const last = rows.at(-1);
    if (group && last?.group === group) last.classes.push(c);
    else rows.push({ group, classes: [c] });
  }
  const swatch = (key: (typeof TYPE_CLASSES)[number]["key"]) => (
    <span className="legend-swatch" style={{ background: CONFIG.variables.type.colors[key] }} />
  );
  const name = (text: string) => <span className="legend-name">{text}</span>;
  return (
    <figure className="legend legend-classed" aria-label={COPY.legend}>
      <figcaption className="legend-title">{COPY.variables.type}</figcaption>
      <ul className="legend-classes">
        {rows.map(({ group, classes }) =>
          group ? (
            <Fragment key={group}>
              <li className="legend-group">{name(COPY.typeGroups[group])}</li>
              {classes.map(({ key }) => (
                <li key={key} className="legend-class">
                  {swatch(key)}
                  {name(COPY.typeClasses[key])}
                </li>
              ))}
            </Fragment>
          ) : (
            <li key={classes[0]!.key} className="legend-group legend-single">
              {swatch(classes[0]!.key)}
              {name(COPY.typeClasses[classes[0]!.key])}
            </li>
          ),
        )}
      </ul>
    </figure>
  );
}

/** Round ticks for a ramp's range, however narrow, each one shown exactly by its label. */
function ticksFor(variable: VariableKey, scale: Scale, min: number, max: number) {
  const least = variable === "year" || variable === "units" ? 1 : 0;
  const ticks = scale === "log" ? logTicks(min, max) : [];
  if (ticks.length >= 3) return ticks;
  return linearTicks(min, max, least).filter((v) => Math.abs(parseValue(formatValue(variable, v)) - v) <= v * 1e-6);
}

/** `ramp` is the range fitted to the picked parcels, or null for the variable's own. */
export function Legend({ variable, ramp }: { variable: VariableKey; ramp: [number, number] | null }) {
  if (isClassed(variable)) return <ClassLegend />;
  const style = variableStyle(variable);
  const { scale } = style;
  const [rampMin, rampMax] = ramp ?? [style.rampMin, style.rampMax];
  const ticks = ticksFor(variable, scale, rampMin, rampMax);

  const unit = COPY.legendUnits[variable];

  return (
    <figure className="legend" aria-label={COPY.legend}>
      <figcaption className="legend-title">{COPY.variables[variable]}{unit && ` (${unit})`}</figcaption>
      <div className="legend-bar" style={{ background: gradientCss(rampColors(variable)) }} />
      <div className="legend-ticks">
        {ticks.map((v) => (
          <span key={v} style={{ left: `${toT(v, scale, rampMin, rampMax) * 100}%` }}>
            {formatValue(variable, v)}
          </span>
        ))}
      </div>
    </figure>
  );
}
