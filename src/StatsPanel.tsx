import { VARIABLES, isClassed, type VariableKey } from "./data";
import { formatMean, type Summary } from "./selection";
import { COPY } from "./strings.js";

/** Top right of the map: how many parcels it shows, and each variable's mean over them (Type has none). */
export function StatsPanel({ summary, variable }: { summary: Summary; variable: VariableKey }) {
  const { count, means } = summary;
  return (
    <section className="stats-panel" aria-live="polite">
      <p className="stats-count">
        <strong>{count.toLocaleString("en-US")}</strong> {count === 1 ? COPY.count.one : COPY.count.other}
      </p>
      <h2 className="stats-heading">{COPY.stats.mean}</h2>
      <dl className="stats-means">
        {VARIABLES.filter((key) => !isClassed(key)).map((key) => (
          <div key={key} className={key === variable ? "current" : undefined}>
            <dt>{COPY.variables[key]}</dt>
            <dd>{formatMean(key, means[key])}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
