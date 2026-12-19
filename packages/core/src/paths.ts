/**
 * Vector path helpers shared by the pen and pencil tools, point editing, shape conversion, the renderer
 * and hit testing. Paths are stored as SVG-like segments (M, L, C, Q, Z) in the node's local space; the
 * editing tools work on an anchor model (points with optional in/out handles) and convert back.
 */
import { z } from "zod";
import type { Point, Rect } from "./geometry.js";
import { PathSegment } from "./schema.js";

export const MAX_PATH_SEGMENTS = 20_000;

/** Segments accepted from tools and the AI: at least a move and one more segment, starting with M. */
export const PathSegments = z
  .array(PathSegment)
  .min(2)
  .max(MAX_PATH_SEGMENTS)
  .refine((s) => s[0]?.op === "M", "A path starts with a move (M)");

export interface Anchor {
  x: number;
  y: number;
  /** Handle controlling the curve that arrives at this point, or null for a sharp corner. */
  in: Point | null;
  /** Handle controlling the curve that leaves this point. */
  out: Point | null;
}

export interface SubPath {
  anchors: Anchor[];
  closed: boolean;
}

const same = (a: Point, b: Point) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
const handle = (h: Point, anchor: Point): Point | null => (same(h, anchor) ? null : { x: h.x, y: h.y });
const round = (v: number) => Math.round(v * 100) / 100 || 0;

/** Splits stored segments into editable sub-paths of anchors. Quadratic curves become cubic. */
export function anchorsFromSegments(segments: readonly PathSegment[]): SubPath[] {
  const paths: SubPath[] = [];
  let current: SubPath | null = null;
  let last: Point = { x: 0, y: 0 };
  for (const s of segments) {
    if (s.op === "M") {
      current = { anchors: [{ x: s.x, y: s.y, in: null, out: null }], closed: false };
      paths.push(current);
      last = { x: s.x, y: s.y };
      continue;
    }
    if (!current) {
      current = { anchors: [{ x: last.x, y: last.y, in: null, out: null }], closed: false };
      paths.push(current);
    }
    const prev = current.anchors[current.anchors.length - 1];
    if (s.op === "Z") {
      current.closed = true;
      const first = current.anchors[0];
      // A path closed by drawing back onto its first point: merge the duplicate end point.
      if (first && prev && current.anchors.length > 1 && same(first, prev)) {
        first.in = prev.in;
        current.anchors.pop();
      }
      last = first ? { x: first.x, y: first.y } : last;
      current = null;
      continue;
    }
    if (s.op === "L") {
      current.anchors.push({ x: s.x, y: s.y, in: null, out: null });
    } else if (s.op === "C") {
      if (prev) prev.out = handle({ x: s.x1, y: s.y1 }, prev);
      current.anchors.push({ x: s.x, y: s.y, in: handle({ x: s.x2, y: s.y2 }, s), out: null });
    } else {
      const p0 = prev ?? last;
      const c1 = { x: p0.x + ((s.x1 - p0.x) * 2) / 3, y: p0.y + ((s.y1 - p0.y) * 2) / 3 };
      const c2 = { x: s.x + ((s.x1 - s.x) * 2) / 3, y: s.y + ((s.y1 - s.y) * 2) / 3 };
      if (prev) prev.out = handle(c1, prev);
      current.anchors.push({ x: s.x, y: s.y, in: handle(c2, s), out: null });
    }
    last = { x: s.x, y: s.y };
  }
  return paths;
}

function segmentBetween(a: Anchor, b: Anchor): PathSegment {
  if (!a.out && !b.in) return { op: "L", x: b.x, y: b.y };
  const c1 = a.out ?? a;
  const c2 = b.in ?? b;
  return { op: "C", x1: c1.x, y1: c1.y, x2: c2.x, y2: c2.y, x: b.x, y: b.y };
}

/** Turns anchors back into stored segments. Sub-paths with fewer than two points are dropped. */
export function segmentsFromAnchors(paths: readonly SubPath[]): PathSegment[] {
  const out: PathSegment[] = [];
  for (const path of paths) {
    const pts = path.anchors;
    const first = pts[0];
    if (!first || pts.length < 2) continue;
    out.push({ op: "M", x: first.x, y: first.y });
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      if (a && b) out.push(segmentBetween(a, b));
    }
    if (path.closed) {
      const lastPoint = pts[pts.length - 1];
      if (lastPoint && (lastPoint.out || first.in)) out.push(segmentBetween(lastPoint, first));
      out.push({ op: "Z" });
    }
  }
  return out;
}

/** Rounds every coordinate to 0.01 so stored paths stay small and diff cleanly. */
export function roundSegments(segments: readonly PathSegment[]): PathSegment[] {
  return segments.map((s) => {
    switch (s.op) {
      case "Z":
        return s;
      case "M":
      case "L":
        return { op: s.op, x: round(s.x), y: round(s.y) };
      case "C":
        return {
          op: "C",
          x1: round(s.x1),
          y1: round(s.y1),
          x2: round(s.x2),
          y2: round(s.y2),
          x: round(s.x),
          y: round(s.y),
        };
      case "Q":
        return { op: "Q", x1: round(s.x1), y1: round(s.y1), x: round(s.x), y: round(s.y) };
    }
  });
}

// ------------------------------------------------------------------------------- Shape conversion

export function polylineSegments(points: readonly number[], closed: boolean): PathSegment[] {
  const out: PathSegment[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) {
    out.push({ op: i === 0 ? "M" : "L", x: points[i] ?? 0, y: points[i + 1] ?? 0 });
  }
  if (closed) out.push({ op: "Z" });
  return out;
}

/** Circle-quadrant control distance for cubic Béziers. */
const KAPPA = 0.5522847498;

export function ellipseSegments(cx: number, cy: number, rx: number, ry: number): PathSegment[] {
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  return [
    { op: "M", x: cx + rx, y: cy },
    { op: "C", x1: cx + rx, y1: cy + ky, x2: cx + kx, y2: cy + ry, x: cx, y: cy + ry },
    { op: "C", x1: cx - kx, y1: cy + ry, x2: cx - rx, y2: cy + ky, x: cx - rx, y: cy },
    { op: "C", x1: cx - rx, y1: cy - ky, x2: cx - kx, y2: cy - ry, x: cx, y: cy - ry },
    { op: "C", x1: cx + kx, y1: cy - ry, x2: cx + rx, y2: cy - ky, x: cx + rx, y: cy },
    { op: "Z" },
  ];
}

export function rectSegments(x: number, y: number, w: number, h: number, radius: number): PathSegment[] {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  if (r === 0) return polylineSegments([x, y, x + w, y, x + w, y + h, x, y + h], true);
  const k = r * (1 - KAPPA);
  const right = x + w;
  const bottom = y + h;
  return [
    { op: "M", x: x + r, y },
    { op: "L", x: right - r, y },
    { op: "C", x1: right - k, y1: y, x2: right, y2: y + k, x: right, y: y + r },
    { op: "L", x: right, y: bottom - r },
    { op: "C", x1: right, y1: bottom - k, x2: right - k, y2: bottom, x: right - r, y: bottom },
    { op: "L", x: x + r, y: bottom },
    { op: "C", x1: x + k, y1: bottom, x2: x, y2: bottom - k, x, y: bottom - r },
    { op: "L", x, y: y + r },
    { op: "C", x1: x, y1: y + k, x2: x + k, y2: y, x: x + r, y },
    { op: "Z" },
  ];
}

// --------------------------------------------------------------------------------- Measurement

function cubicAt(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

/** Parameters in (0, 1) where a cubic's coordinate has a turning point. */
function cubicExtrema(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = 3 * (-p0 + 3 * p1 - 3 * p2 + p3);
  const b = 6 * (p0 - 2 * p1 + p2);
  const c = 3 * (p1 - p0);
  const roots: number[] = [];
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) roots.push(-c / b);
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      roots.push((-b + sq) / (2 * a), (-b - sq) / (2 * a));
    }
  }
  return roots.filter((t) => t > 0 && t < 1);
}

/** Exact bounds of the drawn curve (not of its control points). Null for an empty path. */
export function pathBounds(segments: readonly PathSegment[]): Rect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (x: number, y: number) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  let last: Point = { x: 0, y: 0 };
  let start: Point = { x: 0, y: 0 };
  for (const s of segments) {
    if (s.op === "Z") {
      last = start;
      continue;
    }
    if (s.op === "C") {
      for (const t of [...cubicExtrema(last.x, s.x1, s.x2, s.x), ...cubicExtrema(last.y, s.y1, s.y2, s.y)]) {
        add(cubicAt(last.x, s.x1, s.x2, s.x, t), cubicAt(last.y, s.y1, s.y2, s.y, t));
      }
    } else if (s.op === "Q") {
      for (const [p0, p1, p2] of [
        [last.x, s.x1, s.x],
        [last.y, s.y1, s.y],
      ] as const) {
        const d = p0 - 2 * p1 + p2;
        const t = Math.abs(d) < 1e-12 ? -1 : (p0 - p1) / d;
        if (t > 0 && t < 1) {
          const u = 1 - t;
          add(
            u * u * last.x + 2 * u * t * s.x1 + t * t * s.x,
            u * u * last.y + 2 * u * t * s.y1 + t * t * s.y,
          );
        }
      }
    } else if (s.op === "M") {
      start = { x: s.x, y: s.y };
    }
    add(s.x, s.y);
    last = { x: s.x, y: s.y };
  }
  if (minX === Infinity) return null;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export interface Polyline {
  points: Point[];
  closed: boolean;
}

/** Flattens a path into polylines, `steps` points per curve. Used for hit testing and marquee. */
export function flattenPath(segments: readonly PathSegment[], steps = 16): Polyline[] {
  const out: Polyline[] = [];
  let current: Polyline | null = null;
  let last: Point = { x: 0, y: 0 };
  for (const s of segments) {
    if (s.op === "M") {
      current = { points: [{ x: s.x, y: s.y }], closed: false };
      out.push(current);
      last = { x: s.x, y: s.y };
      continue;
    }
    if (!current) {
      current = { points: [last], closed: false };
      out.push(current);
    }
    if (s.op === "Z") {
      current.closed = true;
      last = current.points[0] ?? last;
      current = null;
      continue;
    }
    if (s.op === "L") current.points.push({ x: s.x, y: s.y });
    else if (s.op === "C") {
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        current.points.push({
          x: cubicAt(last.x, s.x1, s.x2, s.x, t),
          y: cubicAt(last.y, s.y1, s.y2, s.y, t),
        });
      }
    } else {
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const u = 1 - t;
        current.points.push({
          x: u * u * last.x + 2 * u * t * s.x1 + t * t * s.x,
          y: u * u * last.y + 2 * u * t * s.y1 + t * t * s.y,
        });
      }
    }
    last = { x: s.x, y: s.y };
  }
  return out;
}

// ------------------------------------------------------------------------------------- Editing

const lerp = (a: Point, b: Point, t: number): Point => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

/**
 * Inserts a point on the curve between anchor `index` and the next one (wrapping for closed paths) at
 * parameter `t`, keeping the shape exactly as it was. Returns the new anchor's index.
 */
export function insertAnchor(path: SubPath, index: number, t: number): number {
  const n = path.anchors.length;
  const a = path.anchors[index];
  const nextIndex = (index + 1) % n;
  const b = path.anchors[nextIndex];
  if (!a || !b || (!path.closed && index >= n - 1)) return -1;
  const p0: Point = a;
  const p1: Point = a.out ?? a;
  const p2: Point = b.in ?? b;
  const p3: Point = b;
  if (!a.out && !b.in) {
    const mid = lerp(p0, p3, t);
    path.anchors.splice(index + 1, 0, { x: mid.x, y: mid.y, in: null, out: null });
    return index + 1;
  }
  // de Casteljau split.
  const q0 = lerp(p0, p1, t);
  const q1 = lerp(p1, p2, t);
  const q2 = lerp(p2, p3, t);
  const r0 = lerp(q0, q1, t);
  const r1 = lerp(q1, q2, t);
  const s = lerp(r0, r1, t);
  a.out = handle(q0, a);
  b.in = handle(q2, b);
  path.anchors.splice(index + 1, 0, { x: s.x, y: s.y, in: handle(r0, s), out: handle(r1, s) });
  return index + 1;
}

/** Distance from a point to the segment a–b. */
export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * The curve between two anchors closest to `p`: which anchor it starts at, the parameter, and the
 * distance. Used to add a point where the user double-clicks a path.
 */
export function nearestOnPath(
  paths: readonly SubPath[],
  p: Point,
): { path: number; index: number; t: number; distance: number } | null {
  let best: { path: number; index: number; t: number; distance: number } | null = null;
  const steps = 32;
  paths.forEach((path, pi) => {
    const n = path.anchors.length;
    const count = path.closed ? n : n - 1;
    for (let i = 0; i < count; i++) {
      const a = path.anchors[i];
      const b = path.anchors[(i + 1) % n];
      if (!a || !b) continue;
      const p1 = a.out ?? a;
      const p2 = b.in ?? b;
      let prev: Point = a;
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        const pt = { x: cubicAt(a.x, p1.x, p2.x, b.x, t), y: cubicAt(a.y, p1.y, p2.y, b.y, t) };
        const d = distanceToSegment(p, prev, pt);
        if (!best || d < best.distance) best = { path: pi, index: i, t: t - 0.5 / steps, distance: d };
        prev = pt;
      }
    }
  });
  return best;
}

/** Ramer–Douglas–Peucker: drops points that lie within `tolerance` of the simplified line. */
export function simplifyPoints(points: readonly Point[], tolerance: number): Point[] {
  if (points.length < 3) return [...points];
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const range = stack.pop();
    if (!range) break;
    const [from, to] = range;
    const a = points[from];
    const b = points[to];
    if (!a || !b) continue;
    let worst = -1;
    let worstAt = -1;
    for (let i = from + 1; i < to; i++) {
      const pt = points[i];
      if (!pt) continue;
      const d = distanceToSegment(pt, a, b);
      if (d > worst) {
        worst = d;
        worstAt = i;
      }
    }
    if (worst > tolerance && worstAt > 0) {
      keep[worstAt] = 1;
      stack.push([from, worstAt], [worstAt, to]);
    }
  }
  return points.filter((_, i) => keep[i] === 1);
}

/**
 * A freehand stroke as a smooth path: the raw pointer samples are simplified, then every interior
 * point gets handles along the line through its neighbours (Catmull-Rom), so the curve passes through
 * the kept points without corners.
 */
export function smoothFreehand(points: readonly Point[], tolerance: number, closed = false): SubPath {
  const kept = simplifyPoints(points, tolerance);
  const n = kept.length;
  const anchors: Anchor[] = kept.map((p, i) => {
    const prev = kept[closed ? (i - 1 + n) % n : i - 1];
    const next = kept[closed ? (i + 1) % n : i + 1];
    if (!prev || !next || n < 3) return { x: p.x, y: p.y, in: null, out: null };
    const tx = (next.x - prev.x) / 6;
    const ty = (next.y - prev.y) / 6;
    return { x: p.x, y: p.y, in: { x: p.x - tx, y: p.y - ty }, out: { x: p.x + tx, y: p.y + ty } };
  });
  return { anchors, closed };
}
