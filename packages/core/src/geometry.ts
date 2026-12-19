/**
 * 2D affine geometry shared by the document commands (reparenting keeps objects in place) and the
 * engine (rendering, hit testing). Matrices use the canvas convention [a, b, c, d, e, f]:
 *   x' = a·x + c·y + e
 *   y' = b·x + d·y + f
 */
import type { Transform } from "./schema.js";

export type Mat = readonly [number, number, number, number, number, number];
export interface Point {
  x: number;
  y: number;
}
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];
const DEG = Math.PI / 180;

/** `m1 · m2`: applies m2 first, then m1. */
export function multiply(m1: Mat, m2: Mat): Mat {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

export function invert(m: Mat): Mat {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) return IDENTITY;
  const inv = 1 / det;
  return [d * inv, -b * inv, -c * inv, a * inv, (c * f - d * e) * inv, (b * e - a * f) * inv];
}

export function apply(m: Mat, p: Point): Point {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/** Applies only the linear part (for vectors/deltas). */
export function applyLinear(m: Mat, v: Point): Point {
  return { x: m[0] * v.x + m[2] * v.y, y: m[1] * v.x + m[3] * v.y };
}

/** translate(x, y) · rotate(rotation°) · scale(sx, sy) · translate(-pivot) */
export function matrixOf(t: Transform): Mat {
  const r = t.rotation * DEG;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const a = cos * t.scaleX;
  const b = sin * t.scaleX;
  const c = -sin * t.scaleY;
  const d = cos * t.scaleY;
  return [a, b, c, d, t.x - (a * t.pivotX + c * t.pivotY), t.y - (b * t.pivotX + d * t.pivotY)];
}

/**
 * The transform (keeping `pivot`) whose matrix is `m`. Skew cannot be represented and is dropped;
 * it only arises from non-uniformly scaled, rotated parents.
 */
export function transformFromMatrix(m: Mat, pivotX: number, pivotY: number): Transform {
  const [a, b, c, d, e, f] = m;
  const scaleX = Math.hypot(a, b);
  const det = a * d - b * c;
  const scaleY = scaleX === 0 ? Math.hypot(c, d) : det / scaleX;
  const rotation = scaleX === 0 ? 0 : Math.atan2(b, a) / DEG;
  return {
    x: e + a * pivotX + c * pivotY,
    y: f + b * pivotX + d * pivotY,
    rotation: roundTiny(rotation),
    scaleX: roundTiny(scaleX),
    scaleY: roundTiny(scaleY),
    pivotX,
    pivotY,
  };
}

function roundTiny(n: number): number {
  return Math.round(n * 1e9) / 1e9;
}

/** Axis-aligned bounds of points. */
export function boundsOfPoints(points: readonly Point[]): Rect | null {
  if (points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function rectCorners(r: Rect): Point[] {
  return [
    { x: r.x, y: r.y },
    { x: r.x + r.width, y: r.y },
    { x: r.x + r.width, y: r.y + r.height },
    { x: r.x, y: r.y + r.height },
  ];
}

export function unionRects(rects: readonly Rect[]): Rect | null {
  return boundsOfPoints(rects.flatMap(rectCorners));
}

export function transformRect(m: Mat, r: Rect): Rect {
  return boundsOfPoints(rectCorners(r).map((p) => apply(m, p))) ?? r;
}
