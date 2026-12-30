/**
 * Joins road lines into longer routes, for drawing the roads in. The lines are cut wherever
 * roads meet (a freeway at every interchange), so traced one by one they'd grow as dots.
 */
import type { Roads } from "./data";

/** The sharpest turn a route takes from one line to the next. */
const MAX_BEND = Math.PI / 4;
/** Local streets are too many and too short for joining to be worth the time. */
const TIERS_JOINED = 2;

export interface Routes {
  /** Every segment's length, by its first vertex, in the units `aspect` gives. */
  segmentLengths: Float32Array;
  /** By line: how far along its route it begins, and the whole route's length. */
  starts: Float32Array;
  totals: Float32Array;
  /** 1 for lines the route runs through from last vertex to first. */
  reversed: Uint8Array;
}

/** `aspect` is a grid step's width on the ground as a share of its height. */
export function joinRoutes({ lineStarts, vertices, tierLineCounts }: Roads, aspect: number): Routes {
  const lineCount = lineStarts.length - 1;
  const segmentLengths = new Float32Array(vertices.length / 2);
  const lengths = new Float32Array(lineCount);
  for (let line = 0; line < lineCount; line++) {
    for (let v = lineStarts[line]!; v < lineStarts[line + 1]! - 1; v++) {
      segmentLengths[v] = Math.hypot((vertices[v * 2 + 2]! - vertices[v * 2]!) * aspect, vertices[v * 2 + 3]! - vertices[v * 2 + 1]!);
      lengths[line]! += segmentLengths[v]!;
    }
  }
  const starts = new Float32Array(lineCount);
  const totals = lengths.slice();
  const reversed = new Uint8Array(lineCount);

  let first = 0;
  for (const count of tierLineCounts.slice(0, TIERS_JOINED)) {
    const last = first + count;
    // A line's ends are numbered line × 2 (its first vertex) and line × 2 + 1 (its last).
    const meeting = new Map<number, { end: number; angle: number }[]>();
    for (let end = first * 2; end < last * 2; end++) {
      const line = end >> 1;
      const at = end & 1 ? lineStarts[line + 1]! - 1 : lineStarts[line]!;
      const next = end & 1 ? at - 1 : at + 1;
      const spot = vertices[at * 2]! * 65536 + vertices[at * 2 + 1]!;
      const angle = Math.atan2(vertices[next * 2 + 1]! - vertices[at * 2 + 1]!, (vertices[next * 2]! - vertices[at * 2]!) * aspect);
      const ends = meeting.get(spot);
      if (ends) ends.push({ end, angle });
      else meeting.set(spot, [{ end, angle }]);
    }
    // Where lines meet, the pairs that run on straightest are joined first.
    const joined = new Map<number, number>();
    for (const ends of meeting.values()) {
      const pairs: { bend: number; a: number; b: number }[] = [];
      ends.forEach((a, i) => {
        for (const b of ends.slice(i + 1)) {
          if (a.end >> 1 === b.end >> 1) continue;
          const between = Math.abs(a.angle - b.angle);
          const bend = Math.PI - Math.min(between, 2 * Math.PI - between);
          if (bend < MAX_BEND) pairs.push({ bend, a: a.end, b: b.end });
        }
      });
      pairs.sort((p, q) => p.bend - q.bend);
      for (const { a, b } of pairs) {
        if (joined.has(a) || joined.has(b)) continue;
        joined.set(a, b);
        joined.set(b, a);
      }
    }
    /** How far north-west a line's end is. */
    const northWest = (end: number) => {
      const at = end & 1 ? lineStarts[(end >> 1) + 1]! - 1 : lineStarts[end >> 1]!;
      return vertices[at * 2 + 1]! - vertices[at * 2]! * aspect;
    };
    /** The other end of the route that begins at a loose end. */
    const farEnd = (from: number) => {
      let end = from ^ 1;
      for (let next = joined.get(end); next !== undefined; next = joined.get(end)) end = next ^ 1;
      return end;
    };
    const isDone = new Uint8Array(last - first);
    const follow = (from: number) => {
      const route: number[] = [];
      let length = 0;
      for (let end: number | undefined = from; end !== undefined && !isDone[(end >> 1) - first]; end = joined.get(end ^ 1)) {
        const line = end >> 1;
        isDone[line - first] = 1;
        reversed[line] = end & 1;
        starts[line] = length;
        length += lengths[line]!;
        route.push(line);
      }
      for (const line of route) totals[line] = length;
    };
    // From the loose ends first, each route starting at its north-west, so the two sides of a
    // freeway run together. What's left are loops.
    for (let end = first * 2; end < last * 2; end++) {
      if (joined.has(end) || isDone[(end >> 1) - first]) continue;
      const other = farEnd(end);
      follow(northWest(other) > northWest(end) ? other : end);
    }
    for (let line = first; line < last; line++) if (!isDone[line - first]) follow(line * 2);
    first = last;
  }
  return { segmentLengths, starts, totals, reversed };
}
