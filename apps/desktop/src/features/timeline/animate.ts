/**
 * Edits to an object as it is at the playhead. In a scene, transform and opacity changes go through
 * `animation.setValues`: animated properties get a keyframe at the current frame (auto-key keys the
 * rest too); anything else changes the static value. Inside a character, Animate mode keys the open clip
 * (clips always keyframe); the other modes change the part itself with `node.update`.
 */
import {
  ANIMATABLE_PROPERTIES,
  animateNode,
  applyPartValues,
  characterFrame,
  findTrack,
  isCharacterId,
  spaceOf,
  type AnimatableProperty,
  type NodeId,
  type PropertyTrack,
  type SceneNode,
  type SpaceId,
  type Transaction,
  type Transform,
} from "@toonix/core";
import { requireEditor } from "../../stores/session";
import { timelineContext, type TargetRef } from "./context";
import { useTimelineView } from "./timelineState";

export interface NodeChange {
  transform?: Partial<Transform>;
  opacity?: number;
}

const ANIMATED_TRANSFORM = new Set(["x", "y", "rotation", "scaleX", "scaleY"]);

/** The scene tracks of one node, by property (empty for characters). */
export function tracksOf(
  spaceId: SpaceId,
  nodeId: NodeId,
): Partial<Record<AnimatableProperty, PropertyTrack>> {
  if (isCharacterId(spaceId)) return {};
  const scene = requireEditor().document.scenes[spaceId];
  const out: Partial<Record<AnimatableProperty, PropertyTrack>> = {};
  for (const property of ANIMATABLE_PROPERTIES) {
    const track = findTrack(scene?.tracks, nodeId, property);
    if (track) out[property] = track;
  }
  return out;
}

/** True when edits in this space key a character's open clip. */
function clipContextFor(spaceId: SpaceId) {
  const ctx = timelineContext();
  return ctx?.kind === "clip" && ctx.characterId === spaceId ? ctx : null;
}

/** A node as it is at the playhead: animated in a scene or an open clip, static otherwise. */
export function nodeAtPlayhead(spaceId: SpaceId, nodeId: NodeId): SceneNode | undefined {
  const node = spaceOf(requireEditor().document, spaceId)?.nodes[nodeId];
  if (!node) return node;
  if (isCharacterId(spaceId)) {
    const clip = clipContextFor(spaceId);
    if (!clip) return node;
    return applyPartValues(
      node,
      characterFrame(clip.character, { frame: clip.frame, clipId: clip.clipId }).parts.get(nodeId),
    );
  }
  const ctx = timelineContext();
  return animateNode(node, tracksOf(spaceId, nodeId), ctx?.kind === "scene" ? ctx.frame : 0);
}

/** Writes a change inside a transaction. Values equal to what is shown now are left alone. */
export function writeNodeChange(tx: Transaction, spaceId: SpaceId, nodeId: NodeId, change: NodeChange): void {
  const clip = isCharacterId(spaceId) ? clipContextFor(spaceId) : null;
  if (isCharacterId(spaceId) && !clip) {
    tx.execute("node.update", { sceneId: spaceId, nodeId, ...change });
    return;
  }
  const current = nodeAtPlayhead(spaceId, nodeId);
  const values: Partial<Record<AnimatableProperty, number>> = {};
  const rest: Partial<Transform> = {};
  for (const [k, v] of Object.entries(change.transform ?? {}) as [keyof Transform, number][]) {
    if (!ANIMATED_TRANSFORM.has(k)) rest[k] = v;
    else if (!current || current.transform[k] !== v) values[k as AnimatableProperty] = v;
  }
  if (change.opacity !== undefined && current?.opacity !== change.opacity) values.opacity = change.opacity;
  if (Object.keys(rest).length > 0) tx.execute("node.update", { sceneId: spaceId, nodeId, transform: rest });
  if (Object.keys(values).length === 0) return;
  const ctx = clip ?? timelineContext();
  tx.execute("animation.setValues", {
    ...(clip ? clip.host : { sceneId: spaceId }),
    nodeId,
    frame: ctx?.frame ?? 0,
    values,
    autoKey: useTimelineView.getState().autoKey,
  });
}

/** Keys a bone's pose at the playhead (in the open clip, or on a placed character in the scene). */
export function writeBoneChange(
  tx: Transaction,
  ref: Required<Pick<TargetRef, "boneId">> & TargetRef,
  values: Partial<Record<"x" | "y" | "rotation" | "scaleX" | "scaleY", number>>,
): void {
  const ctx = timelineContext();
  if (!ctx || Object.keys(values).length === 0) return;
  tx.execute("animation.setValues", { ...ctx.host, ...ref, frame: ctx.frame, values });
}
