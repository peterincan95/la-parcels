import { forwardRef } from "react";
import { VARIABLES, type Parcels, type VariableKey } from "./data";
import { formatExact } from "./selection";
import { COPY } from "./strings.js";

/** The clicked parcel. */
export interface Selection {
  /** The parcel the popup lists. */
  parcel: number;
  /** Every parcel shown on the same lot (condo units, say), highest value first. */
  units: number[];
  /** The spot clicked on the lot, as shares of the data, or null for a point. */
  anchor: [number, number] | null;
}

interface Props {
  /** Null until they load. */
  parcels: Parcels | null;
  /** Null when the popup is closed. */
  selection: Selection | null;
  /** The parcel's address: undefined while it loads, "" if it has none. */
  address: string | undefined;
  /** The variable the map shows, marked in the list. */
  variable: VariableKey;
  /** Moves to another parcel of the lot. */
  onStep: (parcel: number) => void;
  onClose: () => void;
}

/**
 * Every variable for one parcel, under its address, city and use code. Always rendered (hidden
 * when closed) so the map can position it by ref as the view moves.
 */
export const ParcelPopup = forwardRef<HTMLDivElement, Props>(function ParcelPopup(
  { parcels, selection, address, variable, onStep, onClose },
  ref,
) {
  const parcel = parcels && selection ? selection.parcel : null;
  const units = selection?.units ?? [];
  const unit = parcel === null ? 0 : units.indexOf(parcel);
  const step = (by: number) => onStep(units[(unit + by + units.length) % units.length]!);
  let useCode = "";
  let city = "";
  if (parcels && parcel !== null) {
    const { meta } = parcels;
    const combo = meta.useCodes.combos[parcels.use[parcel]!]!;
    useCode = [0, 1, 2, 3]
      .map((level) => meta.useCodes.levels[level]![combo[level]!])
      .filter((name) => name && name !== "(missing)")
      .join(" › ");
    city = meta.cities[parcels.city[parcel]!]!.name;
  }

  return (
    <div
      className={parcel === null ? "parcel-popup" : "parcel-popup shown"}
      ref={ref}
      role="dialog"
      aria-label={address || useCode}
      aria-hidden={parcel === null}
    >
      {parcels && parcel !== null && (
        <>
          <div className="parcel-head">
            <div>
              {/* Its line is held while it loads, so the popup doesn't jump. With no address, the city leads. */}
              <p className="parcel-title">{address === "" ? city : (address ?? "\u00a0")}</p>
              {address !== "" && <p className="parcel-city">{city}</p>}
              <p className="parcel-use">{useCode || COPY.useMenu.blank}</p>
            </div>
            <button type="button" className="parcel-close" aria-label={COPY.popup.close} title={COPY.popup.close} onClick={onClose}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </div>
          {units.length > 1 && (
            <div className="parcel-units">
              <button type="button" aria-label={COPY.popup.previousUnit} title={COPY.popup.previousUnit} onClick={() => step(-1)}>
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3L5 8l5 5" /></svg>
              </button>
              <span aria-live="polite">
                {COPY.popup.unitCount.replace("{index}", (unit + 1).toLocaleString("en-US")).replace("{count}", units.length.toLocaleString("en-US"))}
              </span>
              <button type="button" aria-label={COPY.popup.nextUnit} title={COPY.popup.nextUnit} onClick={() => step(1)}>
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5" /></svg>
              </button>
            </div>
          )}
          <dl className="parcel-values">
            {VARIABLES.map((key) => {
              const value = parcels.values[key][parcel]!;
              return (
                <div key={key} className={key === variable ? "current" : undefined}>
                  <dt>{COPY.variables[key]}</dt>
                  <dd>{value > 0 ? formatExact(key, value) : COPY.popup.unknown}</dd>
                </div>
              );
            })}
          </dl>
        </>
      )}
    </div>
  );
});
