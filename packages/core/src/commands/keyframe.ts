/**
 * Keyframe commands. Tracks live in two places:
 * - a scene (`sceneId` = scene ID): its objects (`nodeId`) and the bones of its placed characters
 *   (`nodeId` = the placed character, `boneId` = its bone, posed on top of its clips);
 * - a character's animation clip (`sceneId` = character ID plus `clipId`): its bones (`boneId`) and
 *   parts (`nodeId`).
 */
import type { Draft } from "immer";
import { z } from "zod";
import { ANIMATABLE_PROPERTIES, baseValue, clampProperty, valueAt } from "../animation.js";
import { BONE_PROPERTIES, boneRestValue, characterFrame, isBoneProperty } from "../rig.js";
import {
  AnimatableProperty,
  BoneId,
  ClipId,
  Easing,
  KeyframeId,
  NodeId,
  TrackId,
  type AnimationClip,
  type Character,
  type Keyframe,
  type ProjectDocument,
  type PropertyTrack,
  type Scene,
  type TrackTarget,
} from "../schema.js";
import { isCharacterId, SpaceId } from "../space.js";
import type { IdFactory } from "../ids.js";
import { requireNode, requireScene } from "./helpers.js";
import { CommandError, defineCommand } from "./types.js";

/** Furthest frame a keyframe may sit on (about an hour at 24 fps). */
export const MAX_KEYFRAME_FRAME = 100_000;

const FrameNumber = z.number().int().min(0).max(MAX_KEYFRAME_FRAME);
const Value = z.number().min(-1e7).max(1e7);
const KeyRef = z.object({ trackId: TrackId, keyframeId: KeyframeId }).strict();
const KeyRefs = z.array(KeyRef).min(1).max(10_000);
const LINEAR: Easing = { kind: "linear" };

const Host = {
  sceneId: SpaceId.describe("The scene, or the character whose clip (clipId) holds the keyframes."),
  clipId: ClipId.optional().describe("With a character ID as sceneId: the clip to animate."),
};
const Target = {
  nodeId: NodeId.optional().describe(
    "The object (scene), the placed character whose bone is posed (scene, with boneId), or the part (clip).",
  ),
  boneId: BoneId.optional().describe("The bone (clip), or a bone of the placed character nodeId (scene)."),
};

const PropertyValues = z
  .object({
    x: Value.optional(),
    y: Value.optional(),
    rotation: Value.optional(),
    scaleX: Value.optional(),
    scaleY: Value.optional(),
    opacity: Value.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Give at least one value");

interface TrackHost {
  tracks: Draft<Record<TrackId, PropertyTrack>>;
  scene: Draft<Scene> | null;
  character: Draft<Character> | null;
  clip: Draft<AnimationClip> | null;
}

function requireHost(doc: Draft<ProjectDocument>, sceneId: SpaceId, clipId: ClipId | undefined): TrackHost {
  if (isCharacterId(sceneId)) {
    const character = doc.characters[sceneId];
    if (!character) throw new CommandError("not_found", `Character ${sceneId} does not exist.`);
    if (!clipId) {
      throw new CommandError(
        "not_allowed",
        "A character is animated inside its clips: give the clipId of the clip to change.",
      );
    }
    const clip = character.clips[clipId];
    if (!clip) throw new CommandError("not_found", `Clip ${clipId} is not part of ${character.name}.`);
    return { tracks: clip.tracks, scene: null, character, clip };
  }
  if (clipId) throw new CommandError("invalid_payload", "clipId is only for characters.");
  const scene = requireScene(doc, sceneId);
  return { tracks: scene.tracks, scene, character: null, clip: null };
}

/** What a track animates, as far as editing it is concerned. */
interface TargetInfo {
  target: TrackTarget;
  name: string;
  locked: boolean;
  properties: readonly AnimatableProperty[];
  /** The value shown when the property has no track. */
  base: (property: AnimatableProperty) => number;
  /** Writes that static value; absent where there is none (clips and posed bones always keyframe). */
  setBase?: (property: AnimatableProperty, value: number) => void;
}

function resolveTarget(
  doc: Draft<ProjectDocument>,
  host: TrackHost,
  ref: { nodeId?: NodeId | undefined; boneId?: BoneId | undefined },
): TargetInfo {
  const { nodeId, boneId } = ref;
  if (host.scene) {
    if (!nodeId) throw new CommandError("invalid_payload", "Give the nodeId of the object to animate.");
    const node = requireNode(host.scene, nodeId);
    if (!boneId) {
      return {
        target: { kind: "node", nodeId },
        name: node.name,
        locked: node.locked,
        properties: ANIMATABLE_PROPERTIES,
        base: (p) => baseValue(node, p),
        setBase: (p, v) => {
          if (p === "opacity") node.opacity = clampProperty("opacity", v);
          else node.transform[p] = v;
        },
      };
    }
    if (node.type !== "character") {
      throw new CommandError("not_allowed", `${node.name} is not a placed character, so it has no bones.`);
    }
    const character = doc.characters[node.characterId];
    const bone = character?.bones[boneId];
    if (!character || !bone)
      throw new CommandError("not_found", `Bone ${boneId} is not part of ${node.name}.`);
    return {
      target: { kind: "instanceBone", nodeId, boneId },
      name: `${node.name}: ${bone.name}`,
      locked: node.locked,
      properties: BONE_PROPERTIES,
      // What the clips (or the rest pose) show at the start of the scene.
      base: (p) =>
        isBoneProperty(p)
          ? (characterFrame(character, { frame: 0, placements: node.clips }).pose.get(boneId)?.[p] ??
            boneRestValue(bone, p))
          : 0,
    };
  }
  const character = host.character;
  if (!character) throw new CommandError("internal", "Keyframe host has no character.");
  if (nodeId && boneId)
    throw new CommandError("invalid_payload", "In a clip, give either a nodeId or a boneId.");
  if (boneId) {
    const bone = character.bones[boneId];
    if (!bone) throw new CommandError("not_found", `Bone ${boneId} is not part of ${character.name}.`);
    return {
      target: { kind: "bone", boneId },
      name: bone.name,
      locked: false,
      properties: BONE_PROPERTIES,
      base: (p) => (isBoneProperty(p) ? boneRestValue(bone, p) : 0),
    };
  }
  if (!nodeId) throw new CommandError("invalid_payload", "Give the boneId or nodeId to animate.");
  const part = requireNode(character, nodeId);
  return {
    target: { kind: "node", nodeId },
    name: part.name,
    locked: part.locked,
    properties: ANIMATABLE_PROPERTIES,
    base: (p) => baseValue(part, p),
  };
}

function refOfTarget(target: TrackTarget): { nodeId?: NodeId; boneId?: BoneId } {
  switch (target.kind) {
    case "node":
      return { nodeId: target.nodeId };
    case "bone":
      return { boneId: target.boneId };
    case "instanceBone":
      return { nodeId: target.nodeId, boneId: target.boneId };
    case "camera":
      throw new CommandError("not_allowed", "Camera keyframes cannot be edited in this version.");
  }
}

function sameTarget(a: TrackTarget, b: TrackTarget): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "node":
      return b.kind === "node" && a.nodeId === b.nodeId;
    case "bone":
      return b.kind === "bone" && a.boneId === b.boneId;
    case "instanceBone":
      return b.kind === "instanceBone" && a.nodeId === b.nodeId && a.boneId === b.boneId;
    case "camera":
      return true;
  }
}

/** The track animating one property of a target, if any. */
export function findTargetTrack(
  tracks: Readonly<Record<TrackId, PropertyTrack>> | undefined,
  target: TrackTarget,
  property: AnimatableProperty,
): PropertyTrack | undefined {
  for (const track of Object.values(tracks ?? {})) {
    if (track.property === property && sameTarget(track.target, target)) return track;
  }
  return undefined;
}

function checkValue(info: TargetInfo, property: AnimatableProperty, value: number): void {
  if (!info.properties.includes(property)) {
    throw new CommandError("invalid_payload", `${info.name} has no ${property} to animate.`);
  }
  if (property === "opacity" && (value < 0 || value > 1)) {
    throw new CommandError("invalid_payload", "Opacity must be between 0 and 1.");
  }
}

function requireUnlocked(info: TargetInfo): void {
  if (info.locked) {
    throw new CommandError("not_allowed", `${info.name} is locked. Unlock it before animating it.`);
  }
}

function sortKeys(track: Draft<PropertyTrack>): void {
  track.keyframes.sort((a, b) => a.frame - b.frame);
}

/** Puts a keyframe on a target's property track (creating the track), replacing any at that frame. */
function putKeyframe(
  host: TrackHost,
  ids: IdFactory,
  target: TrackTarget,
  property: AnimatableProperty,
  frame: number,
  value: number,
  easing?: Easing,
): { trackId: TrackId; keyframeId: KeyframeId } {
  let track = findTargetTrack(host.tracks, target, property);
  if (!track) {
    const id = ids.next("track") as TrackId;
    host.tracks[id] = {
      id,
      target: JSON.parse(JSON.stringify(target)) as TrackTarget,
      property,
      keyframes: [],
    };
    track = host.tracks[id];
  }
  const existing = track.keyframes.find((k) => k.frame === frame);
  if (existing) {
    existing.value = value;
    if (easing) existing.easing = easing;
    return { trackId: track.id, keyframeId: existing.id };
  }
  const id = ids.next("keyframe") as KeyframeId;
  track.keyframes.push({ id, frame, value, easing: easing ?? LINEAR });
  sortKeys(track);
  return { trackId: track.id, keyframeId: id };
}

interface Located {
  track: Draft<PropertyTrack>;
  key: Draft<Keyframe>;
  info: TargetInfo;
}

/** Resolves keyframe references, refusing missing ones, duplicates and keyframes of locked objects. */
function locate(
  doc: Draft<ProjectDocument>,
  host: TrackHost,
  refs: readonly z.infer<typeof KeyRef>[],
): Located[] {
  const seen = new Set<string>();
  return refs.map(({ trackId, keyframeId }) => {
    if (seen.has(keyframeId)) {
      throw new CommandError("invalid_payload", `Keyframe ${keyframeId} is listed twice.`);
    }
    seen.add(keyframeId);
    const track = host.tracks[trackId];
    const key = track?.keyframes.find((k) => k.id === keyframeId);
    if (!track || !key) throw new CommandError("not_found", `Keyframe ${keyframeId} does not exist.`);
    const info = resolveTarget(doc, host, refOfTarget(track.target));
    requireUnlocked(info);
    return { track, key, info };
  });
}

/** Removes empty tracks, leaving the target where its last keyframe held it (when it has a static value). */
function dropEmptyTracks(host: TrackHost, last: Map<TrackId, { value: number; info: TargetInfo }>): void {
  for (const [trackId, { value, info }] of last) {
    const track = host.tracks[trackId];
    if (!track || track.keyframes.length > 0) continue;
    info.setBase?.(track.property, value);
    delete host.tracks[trackId];
  }
}

const needsTarget = (p: { nodeId?: unknown; boneId?: unknown }) =>
  p.nodeId !== undefined || p.boneId !== undefined;

export const setKeyframe = defineCommand({
  name: "keyframe.set",
  title: "Set keyframe",
  description:
    "Sets a property (x, y, rotation, scaleX, scaleY, or opacity for objects and parts) of an object, part or bone to a value at a frame, creating its track if needed. A keyframe already at that frame gets the new value.",
  destructive: false,
  payload: z
    .object({
      ...Host,
      ...Target,
      property: AnimatableProperty,
      frame: FrameNumber,
      value: Value,
      easing: Easing.optional(),
    })
    .strict()
    .refine(needsTarget, "Give a nodeId or a boneId"),
  run({ doc, ids }, { sceneId, clipId, nodeId, boneId, property, frame, value, easing }) {
    const host = requireHost(doc, sceneId, clipId);
    const info = resolveTarget(doc, host, { nodeId, boneId });
    requireUnlocked(info);
    checkValue(info, property, value);
    return putKeyframe(host, ids, info.target, property, frame, value, easing);
  },
});

export const setAnimatedValues = defineCommand({
  name: "animation.setValues",
  title: "Change at frame",
  description:
    "Changes an object's transform or opacity, or a bone's pose, as seen at a frame. Animated properties get a keyframe at that frame. For scene objects, other properties change the static value unless autoKey is on, which starts animating them (keeping the old value at frame 0). Clip parts and bones, and posed bones of placed characters, always get keyframes.",
  destructive: false,
  payload: z
    .object({
      ...Host,
      ...Target,
      frame: FrameNumber,
      values: PropertyValues,
      autoKey: z.boolean().optional(),
    })
    .strict()
    .refine(needsTarget, "Give a nodeId or a boneId"),
  run({ doc, ids }, { sceneId, clipId, nodeId, boneId, frame, values, autoKey }) {
    const host = requireHost(doc, sceneId, clipId);
    const info = resolveTarget(doc, host, { nodeId, boneId });
    requireUnlocked(info);
    const keyed: AnimatableProperty[] = [];
    for (const property of ANIMATABLE_PROPERTIES) {
      const value = values[property];
      if (value === undefined) continue;
      checkValue(info, property, value);
      const track = findTargetTrack(host.tracks, info.target, property);
      if (track) {
        putKeyframe(host, ids, info.target, property, frame, value);
        keyed.push(property);
      } else if (autoKey || !info.setBase) {
        const before = info.base(property);
        if (frame > 0 && before !== value) putKeyframe(host, ids, info.target, property, 0, before);
        putKeyframe(host, ids, info.target, property, frame, value);
        keyed.push(property);
      } else {
        info.setBase(property, value);
      }
    }
    return { keyed };
  },
});

export const deleteKeyframes = defineCommand({
  name: "keyframe.delete",
  title: "Delete keyframes",
  description:
    "Deletes keyframes. A track left without keyframes is removed; a scene object keeps the last value it had.",
  destructive: false,
  payload: z.object({ ...Host, keys: KeyRefs }).strict(),
  run({ doc }, { sceneId, clipId, keys }) {
    const host = requireHost(doc, sceneId, clipId);
    const located = locate(doc, host, keys);
    const last = new Map<TrackId, { value: number; info: TargetInfo }>();
    for (const { track, key, info } of located) {
      last.set(track.id, { value: key.value, info });
      track.keyframes = track.keyframes.filter((k) => k.id !== key.id);
    }
    dropEmptyTracks(host, last);
    return { deleted: located.length };
  },
});

export const moveKeyframes = defineCommand({
  name: "keyframe.move",
  title: "Move keyframes",
  description:
    "Shifts keyframes by a number of frames (negative moves earlier). A moved keyframe replaces one that was already at its new frame.",
  destructive: false,
  payload: z
    .object({
      ...Host,
      keys: KeyRefs,
      delta: z.number().int().min(-MAX_KEYFRAME_FRAME).max(MAX_KEYFRAME_FRAME),
    })
    .strict(),
  run({ doc }, { sceneId, clipId, keys, delta }) {
    const host = requireHost(doc, sceneId, clipId);
    if (delta === 0) return;
    const located = locate(doc, host, keys);
    for (const { key } of located) {
      const to = key.frame + delta;
      if (to < 0 || to > MAX_KEYFRAME_FRAME) {
        throw new CommandError("invalid_payload", "Keyframes cannot move before frame 0.");
      }
    }
    const moving = new Set(located.map((l) => l.key.id));
    const byTrack = new Map<TrackId, Located[]>();
    for (const l of located) byTrack.set(l.track.id, [...(byTrack.get(l.track.id) ?? []), l]);
    for (const [, list] of byTrack) {
      const track = list[0]?.track;
      if (!track) continue;
      const targets = new Set(list.map((l) => l.key.frame + delta));
      track.keyframes = track.keyframes.filter((k) => moving.has(k.id) || !targets.has(k.frame));
      for (const { key } of list) key.frame += delta;
      sortKeys(track);
    }
  },
});

export const duplicateKeyframes = defineCommand({
  name: "keyframe.duplicate",
  title: "Duplicate keyframes",
  description:
    "Copies keyframes to a frame offset (delta must not be 0). Copies replace keyframes already at their frames.",
  destructive: false,
  payload: z
    .object({
      ...Host,
      keys: KeyRefs,
      delta: z
        .number()
        .int()
        .min(-MAX_KEYFRAME_FRAME)
        .max(MAX_KEYFRAME_FRAME)
        .refine((d) => d !== 0, "Copies need a different frame"),
    })
    .strict(),
  run({ doc, ids }, { sceneId, clipId, keys, delta }) {
    const host = requireHost(doc, sceneId, clipId);
    const located = locate(doc, host, keys);
    for (const { key } of located) {
      const to = key.frame + delta;
      if (to < 0 || to > MAX_KEYFRAME_FRAME) {
        throw new CommandError("invalid_payload", "Keyframes cannot be copied before frame 0.");
      }
    }
    // Read every source first, so copies landing on other selected keyframes copy the originals.
    const sources = located.map(({ track, key }) => ({
      track,
      frame: key.frame + delta,
      value: key.value,
      easing: JSON.parse(JSON.stringify(key.easing)) as Easing,
    }));
    const created: { trackId: TrackId; keyframeId: KeyframeId }[] = [];
    for (const s of sources) {
      s.track.keyframes = s.track.keyframes.filter((k) => k.frame !== s.frame);
      const id = ids.next("keyframe") as KeyframeId;
      s.track.keyframes.push({ id, frame: s.frame, value: s.value, easing: s.easing });
      sortKeys(s.track);
      created.push({ trackId: s.track.id, keyframeId: id });
    }
    return { keys: created };
  },
});

export const setKeyframeEasing = defineCommand({
  name: "keyframe.setEasing",
  title: "Change easing",
  description:
    "Sets how keyframes ease into the next keyframe: linear, easeIn, easeOut, easeInOut, step (hold) or a custom cubicBezier.",
  destructive: false,
  payload: z.object({ ...Host, keys: KeyRefs, easing: Easing }).strict(),
  run({ doc }, { sceneId, clipId, keys, easing }) {
    const host = requireHost(doc, sceneId, clipId);
    for (const { key } of locate(doc, host, keys)) key.easing = JSON.parse(JSON.stringify(easing)) as Easing;
  },
});

export const setKeyframeValue = defineCommand({
  name: "keyframe.setValue",
  title: "Change keyframe value",
  description: "Sets the value stored in one keyframe.",
  destructive: false,
  payload: z.object({ ...Host, key: KeyRef, value: Value }).strict(),
  run({ doc }, { sceneId, clipId, key, value }) {
    const host = requireHost(doc, sceneId, clipId);
    const [found] = locate(doc, host, [key]);
    if (!found) return;
    checkValue(found.info, found.track.property, value);
    found.key.value = value;
  },
});

export const deleteTracks = defineCommand({
  name: "track.delete",
  title: "Stop animating",
  description:
    "Removes animation tracks. Scene objects keep the value their track had at `atFrame` (default 0) as their static value; clip parts and bones go back to their rest values.",
  destructive: false,
  payload: z
    .object({
      ...Host,
      trackIds: z.array(TrackId).min(1).max(10_000),
      atFrame: FrameNumber.optional(),
    })
    .strict(),
  run({ doc }, { sceneId, clipId, trackIds, atFrame }) {
    const host = requireHost(doc, sceneId, clipId);
    for (const trackId of trackIds) {
      const track = host.tracks[trackId];
      if (!track) throw new CommandError("not_found", `Track ${trackId} does not exist.`);
      if (track.target.kind !== "camera") {
        const info = resolveTarget(doc, host, refOfTarget(track.target));
        requireUnlocked(info);
        const value = valueAt(track, atFrame ?? 0);
        if (value !== undefined) info.setBase?.(track.property, value);
      }
      delete host.tracks[trackId];
    }
  },
});
