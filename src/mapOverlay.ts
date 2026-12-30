/**
 * The county outline, city outlines and city names, drawn on a 2D canvas over the
 * WebGL map (as in the 311 apps). Paths are built once in the parcels' grid, with x
 * stretched by the map's aspect so a single uniform scale places them and line widths
 * stay even.
 */
import { CONFIG } from "./config.js";
import type { MapData, Outlines, Roads } from "./data";
import type { Camera } from "./renderer";

const GRID = 65535;
const MAX_PIXEL_RATIO = 2;
// From this scale in (metres per CSS px) the finer outlines are drawn, where they're in view.
const FINE_SCALE = 8;
const LABEL_FONT = '500 12px Roboto, sans-serif';
const LABEL_HALF_HEIGHT = 8;
const LABEL_GAP = 6;
// Road names (from the 311 apps)
const ROAD_LABEL_FONT = "400 11.5px Roboto, sans-serif";
const ROAD_LABEL_HALF_HEIGHT = 7;
// Room left along the road past each end of a name, so it doesn't run off a bend.
const ROAD_LABEL_ROOM = 8;
// The same name isn't repeated closer than this, in CSS px.
const ROAD_NAME_REPEAT = 240;

export interface OverlayOptions {
  cityLines: boolean;
  cityLabels: boolean;
  /**
   * The city picked in the menu, by name, or null for the whole county. Its outline is
   * drawn brighter (even with city outlines off) and its name always shown; the other
   * outlines and names fade. A name with no outline (Unincorporated) just fades the rest.
   */
  picked: string | null;
  roads: boolean;
  /** The map's scale, metres per CSS px, for which road names show. */
  metresPerPixel: number;
  /** How far along its length each outline is drawn, 0–1. The names fade in with them. */
  outlinesDrawn: number;
  /** The same for the roads, whose names the overlay draws. */
  roadsDrawn: number;
}

/** Names compared without case, accents or punctuation: "La Canada-flintridge" is "La Cañada Flintridge". */
export const cityKey = (name: string) =>
  name.normalize("NFD").toLowerCase().replace(/[^a-z0-9]/g, "");

/** A finely drawn ring, and its extent in the grid, so only those in view are drawn. */
interface FineRing {
  ring: number[];
  path: Path2D | null;
  box: [number, number, number, number];
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export class MapOverlay {
  private context: CanvasRenderingContext2D;
  private width = 1;
  private height = 1;
  private ratio = 1;
  private aspect = 1;
  private county: Path2D | null = null;
  private cities: Path2D | null = null;
  private cityPaths = new Map<string, Path2D>();
  private fine: { county: FineRing[]; cities: FineRing[][] } | null = null;
  private labelWidths = new Map<string, number>();
  private roads: Roads | null = null;
  /** Each road name's width, measured when first drawn. Negative until then. */
  private roadNameWidths = new Float32Array(0);

  constructor(private canvas: HTMLCanvasElement, private map: MapData) {
    this.context = canvas.getContext("2d")!;
    void document.fonts.ready.then(() => {
      this.labelWidths.clear();
      this.roadNameWidths.fill(-1);
    });
  }

  setRoads(roads: Roads) {
    this.roads = roads;
    this.roadNameWidths = new Float32Array(roads.names.length).fill(-1);
  }

  setOutlines({ county, cities }: Outlines) {
    const measure = (ring: number[]): FineRing => {
      const box: FineRing["box"] = [Infinity, Infinity, -Infinity, -Infinity];
      for (let i = 0; i < ring.length; i += 2) {
        box[0] = Math.min(box[0], ring[i]!);
        box[1] = Math.min(box[1], ring[i + 1]!);
        box[2] = Math.max(box[2], ring[i]!);
        box[3] = Math.max(box[3], ring[i + 1]!);
      }
      return { ring, path: null, box };
    };
    this.fine = { county: county.map(measure), cities: cities.map((rings) => rings.map(measure)) };
  }

  /** Strokes the fine rings that cross the view. */
  private strokeFine(rings: FineRing[], view: FineRing["box"]) {
    for (const r of rings) {
      if (r.box[0] > view[2] || r.box[2] < view[0] || r.box[1] > view[3] || r.box[3] < view[1]) continue;
      this.context.stroke((r.path ??= this.path([r.ring])));
    }
  }

  resize(width: number, height: number, fill: readonly [number, number]) {
    this.ratio = Math.min(MAX_PIXEL_RATIO, window.devicePixelRatio || 1);
    this.width = width;
    this.height = height;
    this.canvas.width = Math.max(1, Math.round(width * this.ratio));
    this.canvas.height = Math.max(1, Math.round(height * this.ratio));
    const aspect = (width * fill[0]) / (height * fill[1]);
    if (aspect !== this.aspect || !this.county) {
      this.aspect = aspect;
      this.county = this.path(this.map.county);
      this.cities = this.path(this.map.cities.flatMap((c) => c.rings));
      for (const r of [...(this.fine?.county ?? []), ...(this.fine?.cities.flat() ?? [])]) r.path = null;
      this.cityPaths = new Map(this.map.cities.map((c) => [cityKey(c.name), this.path(c.rings)]));
    }
  }

  private path(rings: number[][]) {
    const path = new Path2D();
    for (const ring of rings) {
      path.moveTo((ring[0]! / GRID) * this.aspect, ring[1]! / GRID);
      for (let i = 2; i < ring.length; i += 2) path.lineTo((ring[i]! / GRID) * this.aspect, ring[i + 1]! / GRID);
      path.closePath();
    }
    return path;
  }

  /** The first `share` of each ring's length, for drawing the outlines in. */
  private partialPath(rings: number[][], share: number) {
    const path = new Path2D();
    for (const ring of rings) {
      const n = ring.length / 2;
      const x = (i: number) => (ring[(i % n) * 2]! / GRID) * this.aspect;
      const y = (i: number) => ring[(i % n) * 2 + 1]! / GRID;
      let length = 0;
      for (let i = 0; i < n; i++) length += Math.hypot(x(i + 1) - x(i), y(i + 1) - y(i));
      let left = length * share;
      path.moveTo(x(0), y(0));
      for (let i = 0; i < n && left > 0; i++) {
        const step = Math.hypot(x(i + 1) - x(i), y(i + 1) - y(i));
        const part = step > left ? left / step : 1;
        path.lineTo(x(i) + (x(i + 1) - x(i)) * part, y(i) + (y(i + 1) - y(i)) * part);
        left -= step;
      }
    }
    return path;
  }

  draw(camera: Camera, fill: readonly [number, number], options: OverlayOptions) {
    const { context, canvas, ratio, width, height } = this;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (!this.county || !this.cities) return;

    // Pixels per share of the data's height; x shares are stretched by the aspect to match.
    const scale = height * fill[1] * camera.zoom;
    const toScreenX = (share: number) => width / 2 + (share - camera.x) * width * fill[0] * camera.zoom;
    const toScreenY = (share: number) => height / 2 - (share - camera.y) * scale;
    context.setTransform(scale * ratio, 0, 0, -scale * ratio, toScreenX(0) * ratio, toScreenY(0) * ratio);
    context.lineJoin = "round";
    const picked = options.picked === null ? null : cityKey(options.picked);
    const drawn = options.outlinesDrawn;
    const isPartial = drawn < 1;
    const fine = options.metresPerPixel <= FINE_SCALE && !isPartial ? this.fine : null;
    const halfX = GRID * (0.5 / (fill[0] * camera.zoom));
    const halfY = GRID * (0.5 / (fill[1] * camera.zoom));
    const view: FineRing["box"] = [camera.x * GRID - halfX, camera.y * GRID - halfY, camera.x * GRID + halfX, camera.y * GRID + halfY];
    // With a city picked, everything but that city fades.
    context.globalAlpha = picked === null ? 1 : CONFIG.unpickedOpacity;
    if (options.cityLines) {
      context.strokeStyle = CONFIG.cityLine;
      context.lineWidth = CONFIG.cityLineWidth / scale;
      if (fine) this.strokeFine(fine.cities.flat(), view);
      else context.stroke(isPartial ? this.partialPath(this.map.cities.flatMap((c) => c.rings), drawn) : this.cities);
    }
    context.strokeStyle = CONFIG.countyLine;
    context.lineWidth = CONFIG.countyLineWidth / scale;
    if (fine) this.strokeFine(fine.county, view);
    else context.stroke(isPartial ? this.partialPath(this.map.county, drawn) : this.county);
    context.globalAlpha = 1;
    const pickedPath = picked === null ? undefined : this.cityPaths.get(picked);
    if (pickedPath) {
      context.strokeStyle = CONFIG.pickedCityLine;
      context.lineWidth = CONFIG.pickedCityLineWidth / scale;
      const index = this.map.cities.findIndex((c) => cityKey(c.name) === picked);
      if (fine) this.strokeFine(fine.cities[index]!, view);
      else context.stroke(isPartial ? this.partialPath(this.map.cities[index]!.rings, drawn) : pickedPath);
    }

    // City names claim their space first; road names fit around them.
    const placed: Box[] = [];
    if (options.cityLabels) this.drawLabels(camera, fill, toScreenX, toScreenY, picked, placed, drawn);
    if (options.roads && this.roads) {
      context.globalAlpha = (picked === null ? 1 : CONFIG.unpickedOpacity) * options.roadsDrawn;
      this.drawRoadLabels(camera, fill, toScreenX, toScreenY, options.metresPerPixel, placed);
      context.globalAlpha = 1;
    }
  }

  /**
   * Names roads along their direction. Spots come most important first, and a name is
   * skipped if it won't fit its stretch of road, would overlap a label already placed,
   * or would repeat too close to the same name.
   */
  private drawRoadLabels(
    camera: Camera,
    fill: readonly [number, number],
    toScreenX: (share: number) => number,
    toScreenY: (share: number) => number,
    metresPerPixel: number,
    placed: Box[],
  ) {
    const { context, ratio, width, height, roadNameWidths } = this;
    const { anchors, reach, anchorCount, names } = this.roads!;
    const labelFrom = Object.values(CONFIG.roadTiers).map((t) => t.labelFrom);
    if (metresPerPixel > Math.max(...labelFrom)) return;
    const xScale = (width * fill[0] * camera.zoom) / GRID;
    const yScale = (height * fill[1] * camera.zoom) / GRID;
    const shownByName = new Map<number, { x: number; y: number }[]>();
    let count = 0;

    context.font = ROAD_LABEL_FONT;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.lineJoin = "round";
    context.lineWidth = 3;
    context.strokeStyle = "rgb(0 0 0 / 80%)";
    context.fillStyle = CONFIG.roadLabelColor;

    for (let index = 0; index < anchorCount && count < CONFIG.roadLabelMax; index += 1) {
      const tier = anchors[index * 4 + 3]!;
      // Spots run in tier order, so the rest are too far out as well.
      if (metresPerPixel > labelFrom[tier - 1]!) break;
      const x = toScreenX(anchors[index * 4]! / GRID);
      const y = toScreenY(anchors[index * 4 + 1]! / GRID);
      if (x < -200 || x > width + 200 || y < -200 || y > height + 200) continue;

      const reachX = reach[index * 2]! * xScale;
      const reachY = -reach[index * 2 + 1]! * yScale;
      const name = anchors[index * 4 + 2]!;
      let textWidth = roadNameWidths[name]!;
      if (textWidth < 0) {
        textWidth = context.measureText(names[name]!).width;
        roadNameWidths[name] = textWidth;
      }
      if (textWidth + 2 * ROAD_LABEL_ROOM > 2 * Math.hypot(reachX, reachY)) continue;

      // Turned to run along the road, but never upside down.
      let angle = Math.atan2(reachY, reachX);
      if (angle > Math.PI / 2) angle -= Math.PI;
      else if (angle < -Math.PI / 2) angle += Math.PI;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const halfWidth = textWidth / 2 + LABEL_GAP;
      const halfHeight = ROAD_LABEL_HALF_HEIGHT + LABEL_GAP;
      const spanX = halfWidth * Math.abs(cos) + halfHeight * Math.abs(sin);
      const spanY = halfWidth * Math.abs(sin) + halfHeight * Math.abs(cos);
      const box = { left: x - spanX, right: x + spanX, top: y - spanY, bottom: y + spanY };
      if (box.right < 0 || box.left > width || box.bottom < 0 || box.top > height) continue;
      if (placed.some((o) => box.left < o.right && box.right > o.left && box.top < o.bottom && box.bottom > o.top)) continue;
      const shown = shownByName.get(name) ?? [];
      if (shown.some((other) => Math.hypot(other.x - x, other.y - y) < ROAD_NAME_REPEAT)) continue;

      placed.push(box);
      shown.push({ x, y });
      shownByName.set(name, shown);
      count += 1;
      context.setTransform(ratio * cos, ratio * sin, -ratio * sin, ratio * cos, ratio * x, ratio * y);
      context.strokeText(names[name]!, 0, 0);
      context.fillText(names[name]!, 0, 0);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  /** Larger cities first; a name that would overlap one already placed is skipped. */
  private drawLabels(
    camera: Camera,
    fill: readonly [number, number],
    toScreenX: (share: number) => number,
    toScreenY: (share: number) => number,
    picked: string | null,
    placed: Box[],
    opacity: number,
  ) {
    const { context, ratio, width, height } = this;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.font = LABEL_FONT;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.lineJoin = "round";
    context.lineWidth = 3;
    context.strokeStyle = "rgb(0 0 0 / 75%)";
    context.fillStyle = CONFIG.cityLabelColor;
    const pixelsPerGridX = (width * fill[0] * camera.zoom) / GRID;
    // The picked city's name goes first, so it always shows and the others make way for it.
    const isPicked = (name: string) => picked !== null && cityKey(name) === picked;
    const cities = [...this.map.cities.filter((c) => isPicked(c.name)), ...this.map.cities.filter((c) => !isPicked(c.name))];
    for (const city of cities) {
      const thisPicked = isPicked(city.name);
      if (!thisPicked && city.width * pixelsPerGridX < CONFIG.cityLabelMinWidth) continue;
      const x = toScreenX(city.label[0] / GRID);
      const y = toScreenY(city.label[1] / GRID);
      let textWidth = this.labelWidths.get(city.name);
      if (textWidth === undefined) {
        textWidth = context.measureText(city.name).width;
        this.labelWidths.set(city.name, textWidth);
      }
      const box = {
        left: x - textWidth / 2 - LABEL_GAP,
        right: x + textWidth / 2 + LABEL_GAP,
        top: y - LABEL_HALF_HEIGHT - LABEL_GAP,
        bottom: y + LABEL_HALF_HEIGHT + LABEL_GAP,
      };
      if (box.right < 0 || box.left > width || box.bottom < 0 || box.top > height) continue;
      if (placed.some((o) => box.left < o.right && box.right > o.left && box.top < o.bottom && box.bottom > o.top)) continue;
      placed.push(box);
      context.globalAlpha = opacity * (picked === null || thisPicked ? 1 : CONFIG.unpickedOpacity);
      context.fillStyle = thisPicked ? CONFIG.pickedCityLabelColor : CONFIG.cityLabelColor;
      context.strokeText(city.name, x, y);
      context.fillText(city.name, x, y);
    }
    context.globalAlpha = 1;
  }
}
