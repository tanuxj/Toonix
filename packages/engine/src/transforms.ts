/**
 * Transform maths for direct manipulation: moving, resizing from a handle, rotating around the
 * pivot, and turning a drag into a new shape. Results are plain values; the caller previews them as
 * overrides and commits them as commands.
 */
import {
  IDENTITY,
  apply,
  applyLinear,
  invert,
  matrixOf,
  pathBounds,
  roundSegments,
  type Mat,
  type NodeId,
  type PathSegment,
  type Point,
  type Rect,
  type SceneNode,
  type Transform,
} from "@toonix/core";
import type { ResolvedNode, ResolvedScene } from "./evaluate.js";

export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export const HANDLES: readonly Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** Where each handle sits on a box, as fractions of width and height. */
export const HANDLE_POSITION: Record<Handle, { fx: number; fy: number }> = {
  nw: { fx: 0, fy: 0 },
  n: { fx: 0.5, fy: 0 },
  ne: { fx: 1, fy: 0 },
  e: { fx: 1, fy: 0.5 },
  se: { fx: 1, fy: 1 },
  s: { fx: 0.5, fy: 1 },
  sw: { fx: 0, fy: 1 },
  w: { fx: 0, fy: 0.5 },
};

export function parentWorldOf(resolved: ResolvedScene, id: NodeId): Mat {
  const item = resolved.byId.get(id);
  if (item?.parentWorld) return item.parentWorld;
  const parent = item?.node.parentId ?? null;
  return parent === null ? IDENTITY : (resolved.byId.get(parent)?.world ?? IDENTITY);
}

/** New local position after moving a node by a world-space delta. */
export function movedPosition(
  transform: Transform,
  parentWorld: Mat,
  worldDelta: Point,
): { x: number; y: number } {
  const local = applyLinear(invert(parentWorld), worldDelta);
  return { x: round(transform.x + local.x), y: round(transform.y + local.y) };
}

/**
 * The transform for a node whose geometry was scaled by (sx, sy) about its local origin (a new width
 * typed in the inspector): the origin stays where it is on screen and the pivot keeps its relative
 * place, so a centred pivot stays centred.
 */
export function keepOriginAfterResize(t: Transform, sx: number, sy: number): Transform {
  const pivotX = t.pivotX * sx;
  const pivotY = t.pivotY * sy;
  const linear = matrixOf({ ...t, x: 0, y: 0, pivotX: 0, pivotY: 0 });
  const d = applyLinear(linear, { x: pivotX - t.pivotX, y: pivotY - t.pivotY });
  return { ...t, pivotX: round(pivotX), pivotY: round(pivotY), x: round(t.x + d.x), y: round(t.y + d.y) };
}

/** Types whose size is a property (resized by changing it) rather than a scale. */
function sizedProps(node: SceneNode, sx: number, sy: number): Record<string, number> | null {
  switch (node.type) {
    case "rect":
    case "image":
    case "svg":
      return { width: round(node.width * sx), height: round(node.height * sy) };
    case "ellipse":
      return { radiusX: round(node.radiusX * sx), radiusY: round(node.radiusY * sy) };
    default:
      return null;
  }
}

export interface ResizeInput {
  item: ResolvedNode;
  /** The node's own box in local space (see `ownBounds`). */
  box: Rect;
  parentWorld: Mat;
  handle: Handle;
  /** Pointer in world units. */
  pointer: Point;
  keepAspect: boolean;
  fromCenter: boolean;
}

export interface ResizeResult {
  transform: Transform;
  /** Size properties for rectangles, ellipses and images; null when the node is scaled instead. */
  props: Record<string, number> | null;
}

export function resize(input: ResizeInput): ResizeResult {
  const { item, box, handle, keepAspect, fromCenter } = input;
  const t = item.node.transform;
  const local = apply(invert(item.world), input.pointer);
  const { fx, fy } = HANDLE_POSITION[handle];
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const movesX = fx !== 0.5;
  const movesY = fy !== 0.5;
  const edgeX = box.x + box.width * fx;
  const edgeY = box.y + box.height * fy;
  const anchorX = !movesX || fromCenter ? cx : box.x + box.width * (1 - fx);
  const anchorY = !movesY || fromCenter ? cy : box.y + box.height * (1 - fy);
  const ratio = (pointer: number, edge: number, anchor: number) =>
    Math.abs(edge - anchor) < 1e-9 ? 1 : (pointer - anchor) / (edge - anchor);
  let sx = movesX ? ratio(local.x, edgeX, anchorX) : 1;
  let sy = movesY ? ratio(local.y, edgeY, anchorY) : 1;
  if (keepAspect) {
    if (movesX && movesY) {
      const s = Math.abs(sx) > Math.abs(sy) ? sx : sy;
      sx = s;
      sy = s;
    } else if (movesX) {
      sy = sx;
    } else {
      sx = sy;
    }
  }
  // No flipping through the anchor; keep at least one unit of size.
  sx = Math.max(sx, box.width > 0 ? 1 / box.width : 1);
  sy = Math.max(sy, box.height > 0 ? 1 / box.height : 1);
  const finalAnchorX = keepAspect && !movesX ? cx : anchorX;
  const finalAnchorY = keepAspect && !movesY ? cy : anchorY;

  const anchorWorld = apply(item.world, { x: finalAnchorX, y: finalAnchorY });
  const anchorParent = apply(invert(input.parentWorld), anchorWorld);
  const props = sizedProps(item.node, sx, sy);
  let next: Transform;
  let anchorLocal: Point;
  if (props) {
    // The geometry itself grows about its local origin, so points (and the pivot) scale with it.
    next = { ...t, pivotX: t.pivotX * sx, pivotY: t.pivotY * sy };
    anchorLocal = { x: finalAnchorX * sx, y: finalAnchorY * sy };
  } else {
    next = { ...t, scaleX: t.scaleX * sx, scaleY: t.scaleY * sy };
    anchorLocal = { x: finalAnchorX, y: finalAnchorY };
  }
  const linear = matrixOf({ ...next, x: 0, y: 0, pivotX: 0, pivotY: 0 });
  const offset = applyLinear(linear, { x: anchorLocal.x - next.pivotX, y: anchorLocal.y - next.pivotY });
  next.x = round(anchorParent.x - offset.x);
  next.y = round(anchorParent.y - offset.y);
  next.pivotX = round(next.pivotX);
  next.pivotY = round(next.pivotY);
  next.scaleX = Math.round(next.scaleX * 10000) / 10000;
  next.scaleY = Math.round(next.scaleY * 10000) / 10000;
  return { transform: next, props };
}

/** World position of a node's pivot (the point it rotates around). */
export function pivotWorld(transform: Transform, parentWorld: Mat): Point {
  return apply(parentWorld, { x: transform.x, y: transform.y });
}

function angleOf(from: Point, to: Point): number {
  return (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
}

/** Rotation after dragging the pointer from `start` to `pointer` around the pivot. */
export function rotated(
  startRotation: number,
  pivot: Point,
  start: Point,
  pointer: Point,
  parentWorld: Mat,
  snap: boolean,
): number {
  const flipped = parentWorld[0] * parentWorld[3] - parentWorld[1] * parentWorld[2] < 0;
  let delta = angleOf(pivot, pointer) - angleOf(pivot, start);
  if (flipped) delta = -delta;
  let rotation = startRotation + delta;
  if (snap) rotation = Math.round(rotation / 15) * 15;
  // Keep the stored angle in (-180, 180].
  rotation = ((((rotation + 180) % 360) + 360) % 360) - 180;
  if (rotation === -180) rotation = 180;
  return Math.round(rotation * 1000) / 1000;
}

/** The rectangle spanned by a drag. Shift makes it square, Alt draws from the centre. */
export function dragRect(a: Point, b: Point, square: boolean, fromCenter: boolean): Rect {
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  if (square) {
    const size = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * size;
    dy = Math.sign(dy || 1) * size;
  }
  if (fromCenter) {
    return {
      x: a.x - Math.abs(dx),
      y: a.y - Math.abs(dy),
      width: Math.abs(dx) * 2,
      height: Math.abs(dy) * 2,
    };
  }
  return {
    x: Math.min(a.x, a.x + dx),
    y: Math.min(a.y, a.y + dy),
    width: Math.abs(dx),
    height: Math.abs(dy),
  };
}

/** Line end point constrained to 45° steps. */
export function constrainAngle(a: Point, b: Point): Point {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / step) * step;
  return { x: a.x + Math.cos(angle) * len, y: a.y + Math.sin(angle) * len };
}

/**
 * Local points and a transform for a polyline drawn at world positions inside a parent: the pivot is
 * the centre of its bounding box, so it rotates around its middle.
 */
export function polylinePlacement(
  worldPoints: readonly Point[],
  parentWorld: Mat,
): { points: number[]; transform: Partial<Transform> } {
  const toParent = invert(parentWorld);
  const pts = worldPoints.map((p) => apply(toParent, p));
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  return {
    points: pts.flatMap((p) => [round(p.x - minX), round(p.y - minY)]),
    transform: { x: round(cx), y: round(cy), pivotX: round(cx - minX), pivotY: round(cy - minY) },
  };
}

/**
 * A path drawn in world space as local segments and a transform inside a parent: the local origin is
 * the path's top-left and the pivot its centre, like polylines.
 */
export function pathPlacement(
  worldSegments: readonly PathSegment[],
  parentWorld: Mat,
): { segments: PathSegment[]; transform: Partial<Transform> } | null {
  const toParent = invert(parentWorld);
  const local = mapSegments(worldSegments, (p) => apply(toParent, p));
  const b = pathBounds(local);
  if (!b) return null;
  const shifted = roundSegments(mapSegments(local, (p) => ({ x: p.x - b.x, y: p.y - b.y })));
  return {
    segments: shifted,
    transform: {
      x: round(b.x + b.width / 2),
      y: round(b.y + b.height / 2),
      pivotX: round(b.width / 2),
      pivotY: round(b.height / 2),
    },
  };
}

/** Applies a point mapping to every coordinate of a path (exact for affine maps). */
export function mapSegments(segments: readonly PathSegment[], map: (p: Point) => Point): PathSegment[] {
  return segments.map((s) => {
    switch (s.op) {
      case "Z":
        return s;
      case "M":
      case "L": {
        const q = map(s);
        return { op: s.op, x: q.x, y: q.y };
      }
      case "C": {
        const c1 = map({ x: s.x1, y: s.y1 });
        const c2 = map({ x: s.x2, y: s.y2 });
        const q = map(s);
        return { op: "C", x1: c1.x, y1: c1.y, x2: c2.x, y2: c2.y, x: q.x, y: q.y };
      }
      case "Q": {
        const c = map({ x: s.x1, y: s.y1 });
        const q = map(s);
        return { op: "Q", x1: c.x, y1: c.y, x: q.x, y: q.y };
      }
    }
  });
}

/** A world rectangle as a local transform for a box-shaped node inside a parent (pivot at its centre). */
export function boxPlacement(
  rect: Rect,
  parentWorld: Mat,
  centred: boolean,
): { width: number; height: number; transform: Partial<Transform> } {
  const toParent = invert(parentWorld);
  const centre = apply(toParent, { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
  const sx = Math.hypot(toParent[0], toParent[1]);
  const sy = Math.hypot(toParent[2], toParent[3]);
  const width = round(rect.width * sx);
  const height = round(rect.height * sy);
  return {
    width,
    height,
    transform: {
      x: round(centre.x),
      y: round(centre.y),
      // Cancel the parent's rotation so the shape looks the way it was drawn.
      rotation: round((Math.atan2(toParent[1], toParent[0]) * 180) / Math.PI),
      pivotX: centred ? 0 : width / 2,
      pivotY: centred ? 0 : height / 2,
    },
  };
}

function round(n: number): number {
  // `|| 0` turns -0 into 0 so stored documents never contain negative zero.
  return Math.round(n * 100) / 100 || 0;
}
