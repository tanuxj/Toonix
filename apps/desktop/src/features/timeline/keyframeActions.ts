/**
 * Keyframe operations used by the timeline, the inspector and shortcuts, on whatever the timeline is
 * animating (the scene, or a character's open clip). Each is one command or one transaction, so it is
 * one undo step.
 */
import {
  keyframeAt,
  keyframeFrames,
  type AnimatableProperty,
  type Easing,
  type PropertyTrack,
} from "@toonix/core";
import { useSession } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { toast } from "../../ui/overlays";
import { parseBoneKey, useRig } from "../rig/rigState";
import {
  setPlayhead,
  targetLocked,
  timelineContext,
  trackFor,
  valueAtPlayhead,
  type TargetRef,
  type TimelineContext,
} from "./context";
import { keyOf, refOf, useTimelineSession, type KeyRef } from "./timelineState";

type Result = { ok: true } | { ok: false; error: { message: string } };

function report(result: Result): boolean {
  if (!result.ok) toast("error", result.error.message);
  return result.ok;
}

function editor() {
  const project = useSession.getState().project;
  if (!project) throw new Error("No project is open.");
  return project.editor;
}

/** Last frame of what the timeline shows (the playhead's range is 0 to this). */
export function lastFrame(): number {
  const ctx = timelineContext();
  return ctx ? ctx.duration - 1 : 0;
}

/** What is selected in the context, as keyframe targets: objects or parts, and the selected bone. */
export function selectedTargets(ctx: TimelineContext): TargetRef[] {
  const { selectedNodeIds } = useStudio.getState();
  const space = ctx.kind === "clip" ? ctx.character : ctx.scene;
  const out: TargetRef[] = [];
  const bone = useRig.getState().selectedBone;
  if (bone) {
    const { nodeId, boneId } = parseBoneKey(bone);
    if (ctx.kind === "clip" && nodeId === null && ctx.character.bones[boneId]) out.push({ boneId });
    if (ctx.kind === "scene" && nodeId && ctx.scene.nodes[nodeId]) out.push({ nodeId, boneId });
  }
  for (const id of selectedNodeIds) if (space.nodes[id]) out.push({ nodeId: id });
  return out;
}

/** Adds a keyframe with the value shown now, or removes the one at the playhead. */
export function toggleKeyframe(ref: TargetRef, property: AnimatableProperty): void {
  const ctx = timelineContext();
  if (!ctx) return;
  const track = trackFor(ctx, ref, property);
  const existing = track ? keyframeAt(track, ctx.frame) : undefined;
  if (track && existing) {
    report(
      editor().execute("keyframe.delete", {
        ...ctx.host,
        keys: [{ trackId: track.id, keyframeId: existing.id }],
      }),
    );
    return;
  }
  report(
    editor().execute("keyframe.set", {
      ...ctx.host,
      ...ref,
      property,
      frame: ctx.frame,
      value: valueAtPlayhead(ctx, ref, property),
    }),
  );
}

/**
 * Keys the selection at the playhead. Objects and parts get every property (or the ones given); bones
 * get their rotation, and root bones their offset too.
 */
export function keySelection(properties?: readonly AnimatableProperty[]): void {
  const ctx = timelineContext();
  if (!ctx) return;
  const targets = selectedTargets(ctx).filter((t) => !targetLocked(ctx, t));
  if (targets.length === 0) {
    toast(
      "info",
      ctx.kind === "clip"
        ? "Select a bone or a part to add keyframes."
        : "Select an unlocked object to add keyframes.",
    );
    return;
  }
  report(
    editor().transaction("Add keyframes", (tx) => {
      for (const ref of targets) {
        const list: readonly AnimatableProperty[] =
          properties ??
          (ref.boneId ? boneKeyProperties(ctx, ref) : ["x", "y", "rotation", "scaleX", "scaleY", "opacity"]);
        for (const property of list) {
          tx.execute("keyframe.set", {
            ...ctx.host,
            ...ref,
            property,
            frame: ctx.frame,
            value: valueAtPlayhead(ctx, ref, property),
          });
        }
      }
    }),
  );
}

function boneKeyProperties(ctx: TimelineContext, ref: TargetRef): AnimatableProperty[] {
  const character =
    ctx.kind === "clip"
      ? ctx.character
      : (() => {
          const node = ref.nodeId ? ctx.scene.nodes[ref.nodeId] : undefined;
          return node?.type === "character" ? ctx.characters[node.characterId] : undefined;
        })();
  const bone = ref.boneId ? character?.bones[ref.boneId] : undefined;
  return bone?.parentId === null ? ["rotation", "x", "y"] : ["rotation"];
}

/** Selected keyframes that still exist in the context (undo or deletion can remove them). */
export function liveSelectedKeys(ctx: Pick<TimelineContext, "tracks">): KeyRef[] {
  const out: KeyRef[] = [];
  for (const key of useTimelineSession.getState().selectedKeys) {
    const ref = refOf(key);
    if (ctx.tracks[ref.trackId]?.keyframes.some((k) => k.id === ref.keyframeId)) out.push(ref);
  }
  return out;
}

export function deleteSelectedKeys(): void {
  const ctx = timelineContext();
  if (!ctx) return;
  const keys = liveSelectedKeys(ctx);
  if (keys.length === 0) return;
  if (report(editor().execute("keyframe.delete", { ...ctx.host, keys }))) {
    useTimelineSession.getState().selectKeys([]);
  }
}

function frameOf(ctx: TimelineContext, k: KeyRef): number {
  return ctx.tracks[k.trackId]?.keyframes.find((f) => f.id === k.keyframeId)?.frame ?? 0;
}

/** Moves (or copies) keyframes by whole frames, keeping copies selected. */
export function shiftKeys(keys: KeyRef[], delta: number, copy: boolean): void {
  const ctx = timelineContext();
  if (!ctx || keys.length === 0 || delta === 0) return;
  const earliest = Math.min(...keys.map((k) => frameOf(ctx, k)));
  const d = Math.max(-earliest, delta);
  if (d === 0) return;
  if (copy) {
    const result = editor().execute("keyframe.duplicate", { ...ctx.host, keys, delta: d });
    if (report(result) && result.ok) useTimelineSession.getState().selectKeys(result.value.keys.map(keyOf));
    return;
  }
  report(editor().execute("keyframe.move", { ...ctx.host, keys, delta: d }));
}

/** Copies the selected keyframes so the earliest lands on the playhead. */
export function duplicateKeysAtPlayhead(): void {
  const ctx = timelineContext();
  if (!ctx) return;
  const keys = liveSelectedKeys(ctx);
  if (keys.length === 0) return;
  const earliest = Math.min(...keys.map((k) => frameOf(ctx, k)));
  shiftKeys(keys, ctx.frame - earliest, true);
}

export function setKeysEasing(keys: KeyRef[], easing: Easing): void {
  const ctx = timelineContext();
  if (!ctx || keys.length === 0) return;
  report(editor().execute("keyframe.setEasing", { ...ctx.host, keys, easing }));
}

/** Removes a whole property track, keeping the value shown at the playhead (scene objects). */
export function stopAnimating(track: PropertyTrack): void {
  const ctx = timelineContext();
  if (!ctx) return;
  report(editor().execute("track.delete", { ...ctx.host, trackIds: [track.id], atFrame: ctx.frame }));
}

/** Moves the playhead to the previous or next keyframe of the selection (or of everything). */
export function jumpToKeyframe(direction: -1 | 1): void {
  const ctx = timelineContext();
  if (!ctx) return;
  const targets = selectedTargets(ctx);
  const matches = (t: PropertyTrack) => {
    if (targets.length === 0) return true;
    return targets.some((ref) => {
      const tg = t.target;
      if (ref.boneId) {
        return (
          (tg.kind === "bone" && tg.boneId === ref.boneId) ||
          (tg.kind === "instanceBone" && tg.boneId === ref.boneId && tg.nodeId === ref.nodeId)
        );
      }
      return tg.kind === "node" && tg.nodeId === ref.nodeId;
    });
  };
  const frames = keyframeFrames(Object.values(ctx.tracks).filter(matches)).filter(
    (f) => f <= ctx.duration - 1,
  );
  const target =
    direction < 0 ? frames.filter((f) => f < ctx.frame).at(-1) : frames.find((f) => f > ctx.frame);
  if (target !== undefined) setPlayhead(target, ctx);
}
