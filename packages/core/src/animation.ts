/**
 * Keyframe animation: easing curves, interpolating a property track at any frame, and applying a
 * scene's tracks to its nodes. Pure functions shared by the editor, playback and (later) export, so
 * what plays is what renders.
 */
import type {
  AnimatableProperty,
  Easing,
  Keyframe,
  NodeId,
  PropertyTrack,
  SceneNode,
  TrackId,
} from "./schema.js";

export const ANIMATABLE_PROPERTIES = ["x", "y", "rotation", "scaleX", "scaleY", "opacity"] as const;

export const PROPERTY_LABEL: Record<AnimatableProperty, string> = {
  x: "Position X",
  y: "Position Y",
  rotation: "Rotation",
  scaleX: "Scale X",
  scaleY: "Scale Y",
  opacity: "Opacity",
};

/** The named easings as cubic-bezier control points (CSS values). */
export const EASING_CURVES = {
  linear: [0, 0, 1, 1],
  easeIn: [0.42, 0, 1, 1],
  easeOut: [0, 0, 0.58, 1],
  easeInOut: [0.42, 0, 0.58, 1],
} as const;

export const EASING_LABEL: Record<Easing["kind"], string> = {
  linear: "Linear",
  easeIn: "Ease in",
  easeOut: "Ease out",
  easeInOut: "Ease in and out",
  step: "Step (hold)",
  cubicBezier: "Custom curve",
};

/**
 * y at x on the cubic bezier from (0,0) to (1,1) with control points (x1,y1) and (x2,y2). x1 and x2 are
 * in [0, 1], so x(t) is monotonic and has one solution: Newton's method, then bisection as a fallback.
 */
export function cubicBezierAt(x1: number, y1: number, x2: number, y2: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const slopeX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  let t = x;
  for (let i = 0; i < 8; i++) {
    const err = sampleX(t) - x;
    if (Math.abs(err) < 1e-7) return ((ay * t + by) * t + cy) * t;
    const d = slopeX(t);
    if (Math.abs(d) < 1e-6) break;
    t -= err / d;
  }
  let lo = 0;
  let hi = 1;
  t = x;
  for (let i = 0; i < 40; i++) {
    const v = sampleX(t);
    if (Math.abs(v - x) < 1e-7) break;
    if (v < x) lo = t;
    else hi = t;
    t = (lo + hi) / 2;
  }
  return ((ay * t + by) * t + cy) * t;
}

/** Eased progress for t in [0, 1]. Step holds the start value until the next keyframe. */
export function ease(easing: Easing, t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  switch (easing.kind) {
    case "linear":
      return t;
    case "step":
      return 0;
    case "cubicBezier":
      return cubicBezierAt(easing.x1, easing.y1, easing.x2, easing.y2, t);
    default: {
      const [x1, y1, x2, y2] = EASING_CURVES[easing.kind];
      return cubicBezierAt(x1, y1, x2, y2, t);
    }
  }
}

/** Index of the last keyframe at or before `frame`, or -1. Keyframes are sorted by frame. */
function keyIndexAt(keyframes: readonly Keyframe[], frame: number): number {
  let lo = 0;
  let hi = keyframes.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((keyframes[mid]?.frame ?? 0) <= frame) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/**
 * The track's value at a frame (fractions allowed). Before the first keyframe it holds the first
 * value, after the last it holds the last; in between, the earlier keyframe's easing shapes the curve.
 * Undefined for a track without keyframes.
 */
export function valueAt(track: Pick<PropertyTrack, "keyframes">, frame: number): number | undefined {
  const keys = track.keyframes;
  if (keys.length === 0) return undefined;
  const i = keyIndexAt(keys, frame);
  if (i < 0) return keys[0]?.value;
  const a = keys[i] as Keyframe;
  const b = keys[i + 1];
  if (!b || a.frame === frame) return a.value;
  const t = (frame - a.frame) / (b.frame - a.frame);
  return a.value + (b.value - a.value) * ease(a.easing, t);
}

/** The keyframe exactly at a frame, if any. */
export function keyframeAt(track: Pick<PropertyTrack, "keyframes">, frame: number): Keyframe | undefined {
  const i = keyIndexAt(track.keyframes, frame);
  const k = i >= 0 ? track.keyframes[i] : undefined;
  return k?.frame === frame ? k : undefined;
}

export type NodeTracks = Partial<Record<AnimatableProperty, PropertyTrack>>;

/** Tracks of each node, by property. */
export function indexTracks(
  tracks: Readonly<Record<TrackId, PropertyTrack>> | undefined,
): Map<NodeId, NodeTracks> {
  const out = new Map<NodeId, NodeTracks>();
  for (const track of Object.values(tracks ?? {})) {
    if (track.target.kind !== "node") continue;
    let entry = out.get(track.target.nodeId);
    if (!entry) {
      entry = {};
      out.set(track.target.nodeId, entry);
    }
    entry[track.property] = track;
  }
  return out;
}

/** The track animating one property of one node, if any. */
export function findTrack(
  tracks: Readonly<Record<TrackId, PropertyTrack>> | undefined,
  nodeId: NodeId,
  property: AnimatableProperty,
): PropertyTrack | undefined {
  for (const track of Object.values(tracks ?? {})) {
    if (track.target.kind === "node" && track.target.nodeId === nodeId && track.property === property)
      return track;
  }
  return undefined;
}

/** A node's static value for an animatable property. */
export function baseValue(node: SceneNode, property: AnimatableProperty): number {
  return property === "opacity" ? node.opacity : node.transform[property];
}

/** Clamps a property value to what the scene graph accepts. */
export function clampProperty(property: AnimatableProperty, value: number): number {
  return property === "opacity" ? Math.min(1, Math.max(0, value)) : value;
}

/** The node as it is at a frame: animated properties replaced by their track values. */
export function animateNode(node: SceneNode, tracks: NodeTracks | undefined, frame: number): SceneNode {
  if (!tracks) return node;
  let transform = node.transform;
  let opacity = node.opacity;
  let changed = false;
  for (const property of ANIMATABLE_PROPERTIES) {
    const track = tracks[property];
    if (!track) continue;
    const value = valueAt(track, frame);
    if (value === undefined) continue;
    if (property === "opacity") {
      const v = clampProperty("opacity", value);
      if (v !== opacity) {
        opacity = v;
        changed = true;
      }
    } else if (transform[property] !== value) {
      if (transform === node.transform) transform = { ...transform };
      transform[property] = value;
      changed = true;
    }
  }
  return changed ? { ...node, transform, opacity } : node;
}

/** Every frame that has a keyframe on any of the given tracks, sorted and unique. */
export function keyframeFrames(tracks: Iterable<PropertyTrack>): number[] {
  const set = new Set<number>();
  for (const track of tracks) for (const k of track.keyframes) set.add(k.frame);
  return [...set].sort((a, b) => a - b);
}

/** Frame conversion when the frame rate changes, keeping the time in seconds. */
export function retimeFrame(frame: number, fromFps: number, toFps: number): number {
  return Math.max(0, Math.round((frame * toFps) / fromFps));
}
