/**
 * The county outline, city outlines and city names, drawn on a 2D canvas over the
 * WebGL map (as in the 311 apps). Paths are built once in the parcels' grid, with x
 * stretched by the map's aspect so a single uniform scale places them and line widths
 * stay even.
 */
import { CONFIG } from "./config.js";
import type { MapData } from "./data";
import type { Camera } from "./renderer";

const GRID = 65535;
const MAX_PIXEL_RATIO = 2;
const LABEL_FONT = '500 12px Roboto, sans-serif';
const LABEL_HALF_HEIGHT = 8;
const LABEL_GAP = 6;

export interface OverlayOptions {
  cityLines: boolean;
  cityLabels: boolean;
  /**
   * The city picked in the menu, by name, or null for the whole county. Its outline is
   * drawn brighter (even with city outlines off) and its name always shown; the other
   * outlines and names fade. A name with no outline (Unincorporated) just fades the rest.
   */
  picked: string | null;
}

/** Names compared without case, accents or punctuation: "La Canada-flintridge" is "La Cañada Flintridge". */
export const cityKey = (name: string) =>
  name.normalize("NFD").toLowerCase().replace(/[^a-z0-9]/g, "");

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
  private labelWidths = new Map<string, number>();

  constructor(private canvas: HTMLCanvasElement, private map: MapData) {
    this.context = canvas.getContext("2d")!;
    void document.fonts.ready.then(() => this.labelWidths.clear());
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
    // With a city picked, everything but that city fades.
    context.globalAlpha = picked === null ? 1 : CONFIG.unpickedOpacity;
    if (options.cityLines) {
      context.strokeStyle = CONFIG.cityLine;
      context.lineWidth = CONFIG.cityLineWidth / scale;
      context.stroke(this.cities);
    }
    context.strokeStyle = CONFIG.countyLine;
    context.lineWidth = CONFIG.countyLineWidth / scale;
    context.stroke(this.county);
    context.globalAlpha = 1;
    const pickedPath = picked === null ? undefined : this.cityPaths.get(picked);
    if (pickedPath) {
      context.strokeStyle = CONFIG.pickedCityLine;
      context.lineWidth = CONFIG.pickedCityLineWidth / scale;
      context.stroke(pickedPath);
    }

    if (options.cityLabels) this.drawLabels(camera, fill, toScreenX, toScreenY, picked);
  }

  /** Larger cities first; a name that would overlap one already placed is skipped. */
  private drawLabels(
    camera: Camera,
    fill: readonly [number, number],
    toScreenX: (share: number) => number,
    toScreenY: (share: number) => number,
    picked: string | null,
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
    const placed: Box[] = [];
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
      context.globalAlpha = picked === null || thisPicked ? 1 : CONFIG.unpickedOpacity;
      context.fillStyle = thisPicked ? CONFIG.pickedCityLabelColor : CONFIG.cityLabelColor;
      context.strokeText(city.name, x, y);
      context.fillText(city.name, x, y);
    }
    context.globalAlpha = 1;
  }
}
