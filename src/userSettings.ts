/**
 * What a visitor changes in the settings panel: point size and opacity, city outlines
 * and labels, and each variable's colour ramp. Kept apart from CONFIG (the app's defaults, which the dev
 * editor writes), and remembered in this browser. Anything not set uses CONFIG.
 */
import { COLORMAPS } from "./colormaps.js";
import type { VariableKey } from "./data";

export interface RampChoice {
  colormap: string;
  reverseColormap: boolean;
}

export interface UserSettings {
  pointSize?: number;
  pointOpacity?: number;
  /** Both on unless turned off. */
  cityOutlines?: boolean;
  cityLabels?: boolean;
  roads?: boolean;
  /** The ramp and the filter slider span the picked use and city, rather than the whole county. Off unless turned on. */
  selectedRange?: boolean;
  ramps: Partial<Record<VariableKey, RampChoice>>;
}

const STORE = "la-parcels:settings";

// Sequential and diverging ramps, in that order. Multi-sequential ones (topo, fes...) are left
// out, and so is cmocean's oxy: its ends are warning colours, not a ramp.
const LEFT_OUT = new Set(["cmocean/oxy"]);
export const RAMP_GROUPS = (["sequential", "diverging"] as const).map((type) => ({
  type,
  maps: COLORMAPS.filter((m) => m.type === type && !LEFT_OUT.has(m.id)),
}));

function load(): UserSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? "null");
    if (saved && typeof saved === "object") return { ramps: {}, ...saved };
  } catch {
    // Unreadable settings are dropped.
  }
  return { ramps: {} };
}

export const USER: UserSettings = load();

export function saveUser() {
  try {
    localStorage.setItem(STORE, JSON.stringify(USER));
  } catch {
    // Private browsing can refuse storage; the settings still apply until reload.
  }
}

export function resetUser() {
  delete USER.pointSize;
  delete USER.pointOpacity;
  USER.ramps = {};
  saveUser();
}

const luminance = (hex: string) =>
  [0, 2, 4].reduce((sum, i, k) => sum + parseInt(hex.slice(i, i + 2), 16) * [0.2126, 0.7152, 0.0722][k]!, 0);

/** Whether a ramp needs reversing to run dark to light, so low values fade into the black map. */
export function darkFirstReverse(id: string) {
  const map = COLORMAPS.find((m) => m.id === id);
  if (!map) return false;
  return luminance(map.stops.slice(0, 6)) > luminance(map.stops.slice(-6));
}
