import { forwardRef, useImperativeHandle, useRef } from "react";
import { CONFIG } from "./config.js";
import { COPY } from "./strings.js";

const METRES_PER_MILE = 1609.344;
const FEET_PER_MILE = 5280;

export interface ScaleBarHandle {
  /** Fits the bar to the map's scale, in metres of ground per CSS px. */
  update: (metresPerPixel: number) => void;
}

/** The largest 1, 2, 3 or 5 times a power of ten that's no more than `most`. */
function roundDown(most: number) {
  const power = 10 ** Math.floor(Math.log10(most));
  return [5, 3, 2, 1].map((n) => n * power).find((n) => n <= most * (1 + 1e-9)) ?? power;
}

/**
 * A bar as long as a round distance on the map: miles, or feet once a mile would be wider
 * than the bar can be. Updated by ref, since the scale changes with every step of a zoom.
 */
export const ScaleBar = forwardRef<ScaleBarHandle>(function ScaleBar(_, ref) {
  const bar = useRef<HTMLSpanElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  useImperativeHandle(ref, () => ({
    update(metresPerPixel) {
      const most = (CONFIG.scaleBarMaxWidth * metresPerPixel) / METRES_PER_MILE;
      if (!(most > 0) || !Number.isFinite(most)) return;
      const inMiles = most >= 1;
      const length = roundDown(inMiles ? most : most * FEET_PER_MILE);
      const miles = inMiles ? length : length / FEET_PER_MILE;
      bar.current!.style.width = `${(miles * METRES_PER_MILE) / metresPerPixel}px`;
      label.current!.textContent = (inMiles ? COPY.scale.miles : COPY.scale.feet).replace("{value}", length.toLocaleString("en-US"));
    },
  }), []);
  return (
    <div className="scale-bar">
      <span className="scale-bar-line" ref={bar} aria-hidden="true" />
      <span className="scale-bar-label" ref={label} />
    </div>
  );
});
