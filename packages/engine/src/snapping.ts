/**
 * Snapping and alignment guides. Moving boxes and dragged points snap to the edges and centres of
 * other objects and of the page, then to the grid. Thresholds are in world units, so callers divide
 * the on-screen distance by the zoom.
 */
import type { NodeId, Point, Rect } from "@toonix/core";
import type { ResolvedScene } from "./evaluate.js";
import { worldBounds } from "./spatial.js";

/** A candidate line, and the extent of what it belongs to along the other axis (for drawing guides). */
export interface SnapLine {
  value: number;
  from: number;
  to: number;
}

export interface SnapTargets {
  /** Vertical lines (x positions). */
  xs: SnapLine[];
  /** Horizontal lines (y positions). */
  ys: SnapLine[];
}

/** A guide to draw, in world units: vertical when `axis` is "x". */
export interface Guide {
  axis: "x" | "y";
  value: number;
  from: number;
  to: number;
}

export interface SnapSettings {
  objects: boolean;
  /** Grid spacing in world units, or null when grid snapping is off. */
  grid: number | null;
  /** Maximum snapping distance, in world units. */
  threshold: number;
}

function linesOf(box: Rect): SnapTargets {
  const yr = { from: box.y, to: box.y + box.height };
  const xr = { from: box.x, to: box.x + box.width };
  return {
    xs: [box.x, box.x + box.width / 2, box.x + box.width].map((value) => ({ value, ...yr })),
    ys: [box.y, box.y + box.height / 2, box.y + box.height].map((value) => ({ value, ...xr })),
  };
}

/**
 * Lines of every visible object (except `exclude` and their contents) and of the page. Only objects
 * at the top level and inside the current scope are used, as in most editors.
 */
export function collectSnapTargets(
  resolved: ResolvedScene,
  exclude: ReadonlySet<NodeId>,
  page: Rect,
  scopeChildren: readonly NodeId[] = resolved.scene.rootIds,
): SnapTargets {
  const targets: SnapTargets = linesOf(page);
  const ids = new Set([...resolved.scene.rootIds, ...scopeChildren]);
  for (const id of ids) {
    if (exclude.has(id)) continue;
    const item = resolved.byId.get(id);
    if (!item?.visible) continue;
    let excluded = false;
    let parent = item.node.parentId;
    while (parent !== null && !excluded) {
      if (exclude.has(parent)) excluded = true;
      parent = resolved.byId.get(parent)?.node.parentId ?? null;
    }
    if (excluded) continue;
    const box = worldBounds(resolved, id);
    if (!box) continue;
    const lines = linesOf(box);
    targets.xs.push(...lines.xs);
    targets.ys.push(...lines.ys);
  }
  return targets;
}

interface AxisSnap {
  delta: number;
  value: number | null;
}

/** The smallest correction that puts one of `edges` on a line, within `threshold`. */
function snapAxis(edges: readonly number[], lines: readonly SnapLine[], threshold: number): AxisSnap {
  let best: AxisSnap = { delta: 0, value: null };
  let bestDistance = threshold;
  for (const edge of edges) {
    for (const line of lines) {
      const d = line.value - edge;
      if (Math.abs(d) <= bestDistance) {
        if (Math.abs(d) < bestDistance || best.value === null) best = { delta: d, value: line.value };
        bestDistance = Math.abs(d);
      }
    }
  }
  return best;
}

function gridAxis(edge: number, grid: number): number {
  return Math.round(edge / grid) * grid - edge;
}

function guidesFor(
  axis: "x" | "y",
  value: number,
  lines: readonly SnapLine[],
  span: { from: number; to: number },
): Guide {
  let from = span.from;
  let to = span.to;
  for (const line of lines) {
    if (Math.abs(line.value - value) > 1e-6) continue;
    from = Math.min(from, line.from);
    to = Math.max(to, line.to);
  }
  return { axis, value, from, to };
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: Guide[];
}

/** Snaps a box moved by (dx, dy). */
export function snapMove(
  box: Rect,
  dx: number,
  dy: number,
  targets: SnapTargets,
  settings: SnapSettings,
): SnapResult {
  const moved = { ...box, x: box.x + dx, y: box.y + dy };
  const guides: Guide[] = [];
  let sx = 0;
  let sy = 0;
  let snappedX = false;
  let snappedY = false;
  if (settings.objects) {
    const ax = snapAxis(
      [moved.x, moved.x + moved.width / 2, moved.x + moved.width],
      targets.xs,
      settings.threshold,
    );
    const ay = snapAxis(
      [moved.y, moved.y + moved.height / 2, moved.y + moved.height],
      targets.ys,
      settings.threshold,
    );
    if (ax.value !== null) {
      sx = ax.delta;
      snappedX = true;
    }
    if (ay.value !== null) {
      sy = ay.delta;
      snappedY = true;
    }
  }
  if (settings.grid !== null && settings.grid > 0) {
    if (!snappedX) sx = gridAxis(moved.x, settings.grid);
    if (!snappedY) sy = gridAxis(moved.y, settings.grid);
  }
  const final = { ...moved, x: moved.x + sx, y: moved.y + sy };
  if (snappedX) {
    for (const value of new Set([final.x, final.x + final.width / 2, final.x + final.width])) {
      if (targets.xs.some((l) => Math.abs(l.value - value) < 1e-6)) {
        guides.push(guidesFor("x", value, targets.xs, { from: final.y, to: final.y + final.height }));
      }
    }
  }
  if (snappedY) {
    for (const value of new Set([final.y, final.y + final.height / 2, final.y + final.height])) {
      if (targets.ys.some((l) => Math.abs(l.value - value) < 1e-6)) {
        guides.push(guidesFor("y", value, targets.ys, { from: final.x, to: final.x + final.width }));
      }
    }
  }
  return { dx: dx + sx, dy: dy + sy, guides };
}

/** Snaps a single point (a corner being drawn or a resize handle). */
export function snapPoint(
  p: Point,
  targets: SnapTargets,
  settings: SnapSettings,
): { point: Point; guides: Guide[] } {
  const guides: Guide[] = [];
  let x = p.x;
  let y = p.y;
  let snappedX = false;
  let snappedY = false;
  if (settings.objects) {
    const ax = snapAxis([p.x], targets.xs, settings.threshold);
    const ay = snapAxis([p.y], targets.ys, settings.threshold);
    if (ax.value !== null) {
      x = ax.value;
      snappedX = true;
    }
    if (ay.value !== null) {
      y = ay.value;
      snappedY = true;
    }
  }
  if (settings.grid !== null && settings.grid > 0) {
    if (!snappedX) x = Math.round(x / settings.grid) * settings.grid;
    if (!snappedY) y = Math.round(y / settings.grid) * settings.grid;
  }
  if (snappedX) guides.push(guidesFor("x", x, targets.xs, { from: y, to: y }));
  if (snappedY) guides.push(guidesFor("y", y, targets.ys, { from: x, to: x }));
  return { point: { x, y }, guides };
}
