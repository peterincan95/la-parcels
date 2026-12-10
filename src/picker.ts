/** Finds the shown parcel nearest a point on the map, through a grid over the data. */
import type { Parcels } from "./data";
import { isShown, type Box } from "./lots";
import type { Camera, MapState } from "./renderer";

// The grid splits the 0–65535 coordinates into 512 × 512 cells.
const SHIFT = 7;
const SIDE = 65536 >> SHIFT;

export interface View {
  camera: Camera;
  fill: [number, number];
  width: number;
  height: number;
}

export class Picker {
  /** Parcel indices grouped by cell; cell c's parcels are order[start[c]] to order[start[c + 1]]. */
  private start = new Uint32Array(SIDE * SIDE + 1);
  private order: Uint32Array;

  constructor(private parcels: Parcels) {
    const { x, y } = parcels;
    const n = x.length;
    const cellOf = (i: number) => (y[i]! >> SHIFT) * SIDE + (x[i]! >> SHIFT);
    for (let i = 0; i < n; i++) this.start[cellOf(i) + 1]! += 1;
    for (let c = 0; c < SIDE * SIDE; c++) this.start[c + 1]! += this.start[c]!;
    const next = this.start.slice(0, SIDE * SIDE);
    this.order = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.order[next[cellOf(i)]!++] = i;
  }

  /** Map pixels per data unit (0–65535) along x and y. */
  private scale({ camera, fill, width, height }: View) {
    return [(fill[0] * camera.zoom * width) / 65535, (fill[1] * camera.zoom * height) / 65535] as const;
  }

  /** Where a parcel sits on the map, in CSS px from its top left. */
  screenOf(i: number, view: View) {
    const [sx, sy] = this.scale(view);
    const { camera, width, height } = view;
    return {
      x: width / 2 + (this.parcels.x[i]! - camera.x * 65535) * sx,
      y: height / 2 - (this.parcels.y[i]! - camera.y * 65535) * sy,
    };
  }

  /** Every parcel in a box of the data (shares), give or take a grid cell. */
  within([x0, y0, x1, y1]: Box) {
    const cell = (share: number) => Math.min(SIDE - 1, Math.max(0, Math.floor(share * 65535) >> SHIFT));
    const found: number[] = [];
    for (let cy = cell(y0); cy <= cell(y1); cy++) {
      const row = cy * SIDE;
      for (let k = this.start[row + cell(x0)]!; k < this.start[row + cell(x1) + 1]!; k++) found.push(this.order[k]!);
    }
    return found;
  }

  /** The shown parcel nearest (px, py) within `radius` CSS px, or -1. `skip` marks parcels to pass over. */
  nearest(px: number, py: number, radius: number, view: View, state: MapState, skip?: Uint8Array) {
    const [sx, sy] = this.scale(view);
    const { camera, width, height } = view;
    const dataX = camera.x * 65535 + (px - width / 2) / sx;
    const dataY = camera.y * 65535 - (py - height / 2) / sy;
    const reachX = radius / sx;
    const reachY = radius / sy;
    const clampCell = (v: number) => Math.min(SIDE - 1, Math.max(0, v >> SHIFT));
    const x0 = clampCell(dataX - reachX), x1 = clampCell(dataX + reachX);
    const y0 = clampCell(dataY - reachY), y1 = clampCell(dataY + reachY);
    // Too many cells means too far out to tell parcels apart.
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) return -1;

    const { x, y } = this.parcels;
    let best = -1;
    let bestDistance = radius * radius;
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const cell = cy * SIDE + cx;
        for (let k = this.start[cell]!; k < this.start[cell + 1]!; k++) {
          const i = this.order[k]!;
          if (skip?.[i] || !isShown(this.parcels, state, i)) continue;
          const dx = (x[i]! - dataX) * sx;
          const dy = (y[i]! - dataY) * sy;
          const distance = dx * dx + dy * dy;
          if (distance < bestDistance) {
            bestDistance = distance;
            best = i;
          }
        }
      }
    }
    return best;
  }
}
