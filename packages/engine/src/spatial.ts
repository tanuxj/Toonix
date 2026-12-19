/**
 * Questions about where things are: bounds in any space, what is under a point, what a marquee
 * touches, and which object a click should select given the group the user has entered.
 */
import {
  apply,
  boundsOfPoints,
  distanceToSegment,
  flattenPath,
  invert,
  multiply,
  rectCorners,
  unionRects,
  type Mat,
  type NodeId,
  type Point,
  type Rect,
} from "@toonix/core";
import type { ResolvedNode, ResolvedScene } from "./evaluate.js";

/** A node and everything inside it (for a placed character, its parts). */
export function descendantsOf(resolved: ResolvedScene, id: NodeId): ResolvedNode[] {
  const out: ResolvedNode[] = [];
  const stack = [id];
  while (stack.length > 0) {
    const next = stack.pop();
    const item = next === undefined ? undefined : resolved.byId.get(next);
    if (!item) continue;
    out.push(item);
    if (item.node.type === "group") stack.push(...item.node.children);
    else if (item.node.type === "character") out.push(...(resolved.partsOf.get(item.node.id) ?? []));
  }
  return out;
}

/**
 * Bounds of a node (with everything inside it, for groups) in the space given by `space`, a matrix
 * from world to that space. Null when there is nothing with geometry.
 */
export function boundsIn(resolved: ResolvedScene, id: NodeId, space: Mat): Rect | null {
  const rects: Rect[] = [];
  for (const item of descendantsOf(resolved, id)) {
    if (!item.bounds) continue;
    const toSpace = multiply(space, item.world);
    const corners = rectCorners(item.bounds).map((p) => apply(toSpace, p));
    const box = boundsOfPoints(corners);
    if (box) rects.push(box);
  }
  return unionRects(rects);
}

/** Axis-aligned world bounds. */
export function worldBounds(resolved: ResolvedScene, id: NodeId): Rect | null {
  return boundsIn(resolved, id, [1, 0, 0, 1, 0, 0]);
}

/** Bounds in the node's own local space (for groups, the union of their contents). */
export function ownBounds(resolved: ResolvedScene, id: NodeId): Rect | null {
  const item = resolved.byId.get(id);
  if (!item) return null;
  if (item.bounds && item.node.type !== "group") return item.bounds;
  return boundsIn(resolved, id, invert(item.world));
}

/** The four world corners of a node's box: rotated and scaled with it. */
export function worldCorners(resolved: ResolvedScene, id: NodeId): Point[] | null {
  const item = resolved.byId.get(id);
  const box = ownBounds(resolved, id);
  if (!item || !box) return null;
  return rectCorners(box).map((p) => apply(item.world, p));
}

export function selectionWorldBounds(resolved: ResolvedScene, ids: readonly NodeId[]): Rect | null {
  return unionRects(ids.flatMap((id) => worldBounds(resolved, id) ?? []));
}

function insidePolygon(p: Point, pts: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (!a || !b) continue;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function strokeWidthOf(item: ResolvedNode): number {
  const n = item.node;
  if ("stroke" in n && n.stroke.paint.kind !== "none") return n.stroke.width;
  return 0;
}

function hasFill(item: ResolvedNode): boolean {
  const n = item.node;
  return "fill" in n && n.fill.kind !== "none";
}

/** Whether a world point touches a node's own geometry. `tolerance` is in world units. */
export function hitsNode(item: ResolvedNode, world: Point, tolerance: number): boolean {
  if (!item.bounds) return false;
  const local = apply(invert(item.world), world);
  const det = Math.abs(item.world[0] * item.world[3] - item.world[1] * item.world[2]);
  const tol = tolerance / Math.max(1e-6, Math.sqrt(det));
  const edge = tol + strokeWidthOf(item) / 2;
  const n = item.node;
  // Shapes with neither fill nor stroke are still clickable by their area, or they could never be found.
  const filled = hasFill(item) || strokeWidthOf(item) === 0;
  switch (n.type) {
    case "rect": {
      const inX = local.x >= -edge && local.x <= n.width + edge;
      const inY = local.y >= -edge && local.y <= n.height + edge;
      if (!inX || !inY) return false;
      if (filled) return true;
      return (
        Math.abs(local.x) <= edge ||
        Math.abs(local.x - n.width) <= edge ||
        Math.abs(local.y) <= edge ||
        Math.abs(local.y - n.height) <= edge
      );
    }
    case "ellipse": {
      const rx = Math.max(1e-6, n.radiusX);
      const ry = Math.max(1e-6, n.radiusY);
      const r = Math.hypot(local.x / rx, local.y / ry);
      const edgeNorm = edge / Math.min(rx, ry);
      return filled ? r <= 1 + edgeNorm : Math.abs(r - 1) <= edgeNorm;
    }
    case "polygon": {
      const pts: Point[] = [];
      for (let i = 0; i + 1 < n.points.length; i += 2)
        pts.push({ x: n.points[i] ?? 0, y: n.points[i + 1] ?? 0 });
      if (n.closed && hasFill(item) && insidePolygon(local, pts)) return true;
      const count = n.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < count; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if (a && b && distanceToSegment(local, a, b) <= Math.max(edge, tol + 1)) return true;
      }
      return false;
    }
    case "path": {
      const lines = flattenPath(n.segments, 12);
      if (hasFill(item)) {
        // Even-odd across sub-paths, so holes (the inside of an "O") are not hits.
        let inside = false;
        for (const line of lines) if (insidePolygon(local, line.points)) inside = !inside;
        if (inside) return true;
      }
      for (const line of lines) {
        const pts = line.points;
        const count = line.closed ? pts.length : pts.length - 1;
        for (let i = 0; i < count; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];
          if (a && b && distanceToSegment(local, a, b) <= Math.max(edge, tol + 1)) return true;
        }
      }
      return false;
    }
    default: {
      const b = item.bounds;
      return (
        local.x >= b.x - tol &&
        local.x <= b.x + b.width + tol &&
        local.y >= b.y - tol &&
        local.y <= b.y + b.height + tol
      );
    }
  }
}

/**
 * The top-most visible, unlocked drawn item under a world point, including character parts. Groups
 * and placed characters are never hit themselves; their contents are.
 */
export function hitPart(resolved: ResolvedScene, world: Point, tolerance: number): ResolvedNode | null {
  for (let i = resolved.order.length - 1; i >= 0; i--) {
    const item = resolved.order[i];
    if (!item || !item.visible || item.locked) continue;
    if (hitsNode(item, world, tolerance)) return item;
  }
  return null;
}

/** The top-most object of the space under a world point: a hit character part counts as its character. */
export function hitTest(resolved: ResolvedScene, world: Point, tolerance: number): ResolvedNode | null {
  const item = hitPart(resolved, world, tolerance);
  if (!item || item.owner === null) return item;
  return resolved.byId.get(item.owner) ?? null;
}

/** Ancestors from the node's parent up to the scene root. */
export function ancestorsOf(resolved: ResolvedScene, id: NodeId): NodeId[] {
  const out: NodeId[] = [];
  let parent = resolved.byId.get(id)?.node.parentId ?? null;
  while (parent !== null) {
    out.push(parent);
    parent = resolved.byId.get(parent)?.node.parentId ?? null;
  }
  return out;
}

/**
 * What a click on `hitId` selects when the user is working inside `scope` (an entered group, or null
 * for the scene): the hit's ancestor that sits directly in the scope. When the hit is outside the
 * scope, the scope no longer applies and its top-level ancestor is selected.
 */
export function selectionTarget(
  resolved: ResolvedScene,
  hitId: NodeId,
  scope: NodeId | null,
): { id: NodeId; scope: NodeId | null } {
  const chain = [hitId, ...ancestorsOf(resolved, hitId)];
  if (scope !== null) {
    const at = chain.indexOf(scope);
    if (at > 0) return { id: chain[at - 1] ?? hitId, scope };
  }
  return { id: chain[chain.length - 1] ?? hitId, scope: null };
}

/** Children of the scope (or root objects) whose world bounds touch the marquee. */
export function marqueeSelect(resolved: ResolvedScene, marquee: Rect, scope: NodeId | null): NodeId[] {
  const scopeNode = scope === null ? null : resolved.byId.get(scope)?.node;
  const candidates =
    scopeNode?.type === "group" ? scopeNode.children : scope === null ? resolved.scene.rootIds : [];
  const hits: NodeId[] = [];
  for (const id of candidates) {
    const item = resolved.byId.get(id);
    if (!item || !item.visible || item.locked) continue;
    const b = worldBounds(resolved, id);
    if (!b) continue;
    const touches =
      b.x <= marquee.x + marquee.width &&
      b.x + b.width >= marquee.x &&
      b.y <= marquee.y + marquee.height &&
      b.y + b.height >= marquee.y;
    if (touches) hits.push(id);
  }
  return hits;
}

/** The selectable objects at the scope level, for Select all. */
export function selectableInScope(resolved: ResolvedScene, scope: NodeId | null): NodeId[] {
  const scopeNode = scope === null ? null : resolved.byId.get(scope)?.node;
  const ids = scopeNode?.type === "group" ? scopeNode.children : resolved.scene.rootIds;
  return ids.filter((id) => {
    const item = resolved.byId.get(id);
    return item !== undefined && item.visible && !item.locked;
  });
}
