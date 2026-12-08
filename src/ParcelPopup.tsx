import { forwardRef } from "react";
import { VARIABLES, type Parcels, type VariableKey } from "./data";
import { formatExact } from "./selection";
import { COPY } from "./strings.js";

interface Props {
  parcels: Parcels;
  /** The clicked parcel's index, or null when the popup is closed. */
  parcel: number | null;
  /** The variable the map shows, marked in the list. */
  variable: VariableKey;
  onClose: () => void;
}

/**
 * Every variable for one parcel, under its use code and city. Always rendered (hidden
 * when closed) so the map can position it by ref as the view moves.
 */
export const ParcelPopup = forwardRef<HTMLDivElement, Props>(function ParcelPopup(
  { parcels, parcel, variable, onClose },
  ref,
) {
  const { meta } = parcels;
  let useCode = "";
  let city = "";
  if (parcel !== null) {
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
      aria-label={useCode}
      aria-hidden={parcel === null}
    >
      {parcel !== null && (
        <>
          <div className="parcel-head">
            <div>
              <p className="parcel-use">{useCode || COPY.useMenu.blank}</p>
              <p className="parcel-city">{city}</p>
            </div>
            <button type="button" className="parcel-close" aria-label={COPY.popup.close} title={COPY.popup.close} onClick={onClose}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </div>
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
