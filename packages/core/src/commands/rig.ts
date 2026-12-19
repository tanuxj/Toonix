/**
 * Rigging and clip commands. Bones belong to a character and are edited in their rest (setup) pose;
 * clips are the character's reusable animations; placements play clips on placed characters in scenes.
 * Posing bones inside a clip or a scene goes through the keyframe commands.
 */
import type { Draft } from "immer";
import { z } from "zod";
import { IDENTITY, type Point } from "../geometry.js";
import {
  BONE_ROLE_LABEL,
  MOTION_PRESET_INFO,
  MOTION_PRESETS,
  SKELETON_TEMPLATES,
  bindingOf,
  boneFromPoints,
  boneWorlds,
  characterRestBounds,
  isBoneInside,
  nearestBones,
  presetTracks,
  templateBones,
} from "../rig.js";
import {
  BoneId,
  BoneRole,
  CharacterId,
  ClipId,
  EntityName,
  NodeId,
  PlacementId,
  SceneId,
  type AnimationClip,
  type Bone,
  type BoneId as BoneIdType,
  type Character,
  type ClipId as ClipIdType,
  type KeyframeId,
  type NodeId as NodeIdType,
  type PlacementId as PlacementIdType,
  type ProjectDocument,
  type TrackId,
} from "../schema.js";
import { forgetBones, requireNode, requireScene, uniqueName } from "./helpers.js";
import { CommandError, defineCommand } from "./types.js";

const Coord = z.number().min(-1e6).max(1e6);
const PointInput = z.object({ x: Coord, y: Coord }).strict();
const Angle = z.number().min(-3600).max(3600);
const Limit = Angle.nullable();
const ClipLength = z.number().int().min(1).max(100_000);
const Speed = z.number().min(0.1).max(10);
const Blend = z.number().int().min(0).max(1000);
const StartFrame = z.number().int().min(0).max(100_000);

function requireCharacter(doc: Draft<ProjectDocument>, characterId: CharacterId): Draft<Character> {
  const character = doc.characters[characterId];
  if (!character) throw new CommandError("not_found", `Character ${characterId} does not exist.`);
  return character;
}

function requireBone(character: Draft<Character>, boneId: BoneIdType): Draft<Bone> {
  const bone = character.bones[boneId];
  if (!bone) throw new CommandError("not_found", `Bone ${boneId} is not part of ${character.name}.`);
  return bone;
}

function requireClip(character: Draft<Character>, clipId: ClipIdType): Draft<AnimationClip> {
  const clip = character.clips[clipId];
  if (!clip) throw new CommandError("not_found", `Clip ${clipId} is not part of ${character.name}.`);
  return clip;
}

function checkLimits(min: number | null, max: number | null): void {
  if (min !== null && max !== null && min > max) {
    throw new CommandError("invalid_payload", "The smallest bend angle must not be larger than the largest.");
  }
}

/** Sets a bone's rest values so it stays where it is in character space under a new parent. */
function keepPlacement(character: Draft<Character>, bone: Draft<Bone>, parentId: BoneIdType | null): void {
  const worlds = boneWorlds(character.bones);
  const world = worlds.get(bone.id) ?? IDENTITY;
  const start = { x: world[4], y: world[5] };
  const end = { x: world[0] * bone.length + world[4], y: world[1] * bone.length + world[5] };
  const parentWorld = parentId ? (worlds.get(parentId) ?? IDENTITY) : IDENTITY;
  const placed = boneFromPoints(parentWorld, start, end);
  bone.parentId = parentId;
  bone.x = placed.x;
  bone.y = placed.y;
  bone.rotation = placed.rotation;
}

function addBone(
  character: Draft<Character>,
  id: BoneIdType,
  spec: {
    name: string;
    parentId: BoneIdType | null;
    start: Point;
    end: Point;
    role: z.infer<typeof BoneRole> | null;
    minRotation?: number | null;
    maxRotation?: number | null;
  },
): void {
  const worlds = boneWorlds(character.bones);
  const parent = spec.parentId ? character.bones[spec.parentId] : undefined;
  const parentWorld = spec.parentId ? (worlds.get(spec.parentId) ?? IDENTITY) : IDENTITY;
  const placed = boneFromPoints(parentWorld, spec.start, spec.end);
  // Starting on the parent's tip connects the bone exactly there.
  if (parent && Math.hypot(placed.x - parent.length, placed.y) < 0.5) {
    placed.x = parent.length;
    placed.y = 0;
  }
  character.bones[id] = {
    id,
    name: spec.name,
    parentId: spec.parentId,
    x: placed.x,
    y: placed.y,
    length: placed.length,
    rotation: placed.rotation,
    minRotation: spec.minRotation ?? null,
    maxRotation: spec.maxRotation ?? null,
    role: spec.role,
    boundNodeIds: [],
  };
}

/** Parts below a bound part already follow its bone, so binding passes them by. */
function coveredParts(character: Draft<Character> | Character): Set<NodeIdType> {
  const bound = bindingOf(character.bones);
  const covered = new Set<NodeIdType>();
  for (const node of Object.values(character.nodes)) {
    let parent = node.parentId;
    let steps = 0;
    while (parent !== null && steps < 10_000) {
      if (bound.has(parent)) {
        covered.add(node.id);
        break;
      }
      parent = character.nodes[parent]?.parentId ?? null;
      steps += 1;
    }
  }
  return covered;
}

function bindNodes(character: Draft<Character>, boneId: BoneIdType, nodeIds: readonly NodeIdType[]): void {
  const wanted = new Set(nodeIds);
  for (const other of Object.values(character.bones)) {
    if (other.id !== boneId && other.boundNodeIds.some((id) => wanted.has(id)))
      other.boundNodeIds = other.boundNodeIds.filter((id) => !wanted.has(id));
  }
  const bone = requireBone(character, boneId);
  for (const id of nodeIds) if (!bone.boundNodeIds.includes(id)) bone.boundNodeIds.push(id);
}

function autoBind(character: Draft<Character>, nodeIds?: readonly NodeIdType[]): number {
  const covered = coveredParts(character);
  const wanted = nodeIds ?? undefined;
  const nearest = nearestBones(character, wanted);
  let count = 0;
  for (const [nodeId, boneId] of nearest) {
    if (!wanted && covered.has(nodeId)) continue;
    bindNodes(character, boneId, [nodeId]);
    count += 1;
  }
  return count;
}

// ------------------------------------------------------------------------------------------- bones

export const createBone = defineCommand({
  name: "bone.create",
  title: "Add bone",
  description:
    "Adds a bone to a character's skeleton, from `start` to `end` (character space, in its rest pose). With parentId the bone hangs from that bone and moves with it; starting at the parent's tip joins them there. Returns the bone's ID.",
  destructive: false,
  payload: z
    .object({
      characterId: CharacterId,
      start: PointInput,
      end: PointInput,
      parentId: BoneId.nullable().optional(),
      name: EntityName.optional(),
      role: BoneRole.nullable().optional(),
    })
    .strict(),
  run({ doc, ids }, { characterId, start, end, parentId = null, name, role = null }) {
    const character = requireCharacter(doc, characterId);
    if (parentId) requireBone(character, parentId);
    if (Math.hypot(end.x - start.x, end.y - start.y) < 1) {
      throw new CommandError("invalid_payload", "A bone needs some length: drag further.");
    }
    if (role && Object.values(character.bones).some((b) => b.role === role)) {
      throw new CommandError("not_allowed", `Another bone already acts as the ${BONE_ROLE_LABEL[role]}.`);
    }
    const id = ids.next("bone") as BoneIdType;
    const taken = Object.values(character.bones).map((b) => b.name);
    const boneName = name ?? (role ? BONE_ROLE_LABEL[role] : uniqueName("Bone", taken));
    addBone(character, id, { name: boneName, parentId, start, end, role });
    return { boneId: id };
  },
});

export const updateBone = defineCommand({
  name: "bone.update",
  title: "Edit bone",
  description:
    "Changes a bone's name, role, bend limits, or rest pose (x, y and rotation relative to its parent, and length). Changing the rest pose re-places the skeleton without moving the drawing.",
  destructive: false,
  payload: z
    .object({
      characterId: CharacterId,
      boneId: BoneId,
      name: EntityName.optional(),
      role: BoneRole.nullable().optional(),
      x: Coord.optional(),
      y: Coord.optional(),
      rotation: Angle.optional(),
      length: z.number().min(1).max(1e6).optional(),
      minRotation: Limit.optional(),
      maxRotation: Limit.optional(),
    })
    .strict(),
  run({ doc }, { characterId, boneId, ...change }) {
    const character = requireCharacter(doc, characterId);
    const bone = requireBone(character, boneId);
    if (change.role) {
      const holder = Object.values(character.bones).find((b) => b.role === change.role && b.id !== boneId);
      if (holder) {
        throw new CommandError(
          "not_allowed",
          `${holder.name} already acts as the ${BONE_ROLE_LABEL[change.role]}. Clear its role first.`,
        );
      }
    }
    const min = change.minRotation === undefined ? bone.minRotation : change.minRotation;
    const max = change.maxRotation === undefined ? bone.maxRotation : change.maxRotation;
    checkLimits(min, max);
    if (change.name !== undefined) bone.name = change.name;
    if (change.role !== undefined) bone.role = change.role;
    if (change.x !== undefined) bone.x = change.x;
    if (change.y !== undefined) bone.y = change.y;
    if (change.rotation !== undefined) bone.rotation = change.rotation;
    if (change.length !== undefined) bone.length = change.length;
    bone.minRotation = min;
    bone.maxRotation = max;
  },
});

export const setBoneParent = defineCommand({
  name: "bone.setParent",
  title: "Connect bone",
  description:
    "Hangs a bone from another bone (or makes it a root with null), keeping where it is. A bone cannot hang from itself or from a bone below it.",
  destructive: false,
  payload: z.object({ characterId: CharacterId, boneId: BoneId, parentId: BoneId.nullable() }).strict(),
  run({ doc }, { characterId, boneId, parentId }) {
    const character = requireCharacter(doc, characterId);
    const bone = requireBone(character, boneId);
    if (parentId) {
      requireBone(character, parentId);
      if (isBoneInside(character.bones, parentId, boneId)) {
        throw new CommandError("not_allowed", "A bone cannot hang from itself or from a bone below it.");
      }
    }
    if (bone.parentId === parentId) return;
    keepPlacement(character, bone, parentId);
  },
});

export const deleteBones = defineCommand({
  name: "bone.delete",
  title: "Delete bones",
  description:
    "Deletes bones and their animation in clips and scenes. Bones hanging from a deleted bone move up to its parent, and its parts follow the parent instead (or nothing, for a root bone).",
  destructive: true,
  payload: z.object({ characterId: CharacterId, boneIds: z.array(BoneId).min(1).max(1000) }).strict(),
  run({ doc }, { characterId, boneIds }) {
    const character = requireCharacter(doc, characterId);
    for (const id of boneIds) requireBone(character, id);
    const doomed = new Set(boneIds);
    // Walk deleted bones deepest-last so each orphan lands on the nearest surviving ancestor.
    const survivingParent = (bone: Bone): BoneIdType | null => {
      let parent = bone.parentId;
      let steps = 0;
      while (parent !== null && doomed.has(parent) && steps < 10_000) {
        parent = character.bones[parent]?.parentId ?? null;
        steps += 1;
      }
      return parent;
    };
    for (const bone of Object.values(character.bones)) {
      if (doomed.has(bone.id)) continue;
      if (bone.parentId !== null && doomed.has(bone.parentId))
        keepPlacement(character, bone, survivingParent(bone));
    }
    for (const id of boneIds) {
      const bone = character.bones[id];
      if (!bone) continue;
      const heir = survivingParent(bone);
      if (heir) {
        const target = character.bones[heir];
        if (target)
          for (const nodeId of bone.boundNodeIds)
            if (!target.boundNodeIds.includes(nodeId)) target.boundNodeIds.push(nodeId);
      }
    }
    for (const id of boneIds) delete character.bones[id];
    forgetBones(doc, characterId, doomed);
    return { deleted: boneIds.length };
  },
});

export const bindParts = defineCommand({
  name: "bone.bind",
  title: "Attach parts to bone",
  description:
    "Makes parts of a character follow a bone (each part follows one bone; parts attached elsewhere move over). Parts inside an attached group follow with it.",
  destructive: false,
  payload: z
    .object({ characterId: CharacterId, boneId: BoneId, nodeIds: z.array(NodeId).min(1).max(10_000) })
    .strict(),
  run({ doc }, { characterId, boneId, nodeIds }) {
    const character = requireCharacter(doc, characterId);
    requireBone(character, boneId);
    for (const id of nodeIds) requireNode(character, id);
    bindNodes(character, boneId, nodeIds);
  },
});

export const unbindParts = defineCommand({
  name: "bone.unbind",
  title: "Detach parts from bones",
  description: "Stops parts of a character from following any bone. They stay where they are at rest.",
  destructive: false,
  payload: z.object({ characterId: CharacterId, nodeIds: z.array(NodeId).min(1).max(10_000) }).strict(),
  run({ doc }, { characterId, nodeIds }) {
    const character = requireCharacter(doc, characterId);
    const doomed = new Set(nodeIds);
    for (const bone of Object.values(character.bones)) {
      if (bone.boundNodeIds.some((id) => doomed.has(id)))
        bone.boundNodeIds = bone.boundNodeIds.filter((id) => !doomed.has(id));
    }
  },
});

export const autoBindParts = defineCommand({
  name: "rig.autoBind",
  title: "Attach parts automatically",
  description:
    "Attaches each drawn part to the nearest bone. Without nodeIds it does every part that follows no bone yet (parts inside an attached group already follow it). Returns how many parts it attached.",
  destructive: false,
  payload: z
    .object({ characterId: CharacterId, nodeIds: z.array(NodeId).min(1).max(10_000).optional() })
    .strict(),
  run({ doc }, { characterId, nodeIds }) {
    const character = requireCharacter(doc, characterId);
    if (Object.keys(character.bones).length === 0) {
      throw new CommandError("not_allowed", `${character.name} has no bones yet. Add a skeleton first.`);
    }
    for (const id of nodeIds ?? []) requireNode(character, id);
    return { bound: autoBind(character, nodeIds) };
  },
});

export const addSkeleton = defineCommand({
  name: "rig.addSkeleton",
  title: "Add skeleton",
  description:
    "Adds a ready-made skeleton (person: hips, spine, neck, head, arms and legs; fourLegged: body, neck, head, tail and four legs), fitted to the character's drawing or to `box` (character space), with roles so ready-made motions work. With bind (default true) every unattached part is attached to its nearest bone. Returns the new bone IDs.",
  destructive: false,
  payload: z
    .object({
      characterId: CharacterId,
      template: z.enum(SKELETON_TEMPLATES),
      box: z
        .object({
          x: Coord,
          y: Coord,
          width: z.number().min(10).max(1e6),
          height: z.number().min(10).max(1e6),
        })
        .strict()
        .optional(),
      bind: z.boolean().optional(),
    })
    .strict(),
  run({ doc, ids }, { characterId, template, box, bind = true }) {
    const character = requireCharacter(doc, characterId);
    const taken = new Set(Object.values(character.bones).flatMap((b) => (b.role ? [b.role] : [])));
    const fit = box ?? characterRestBounds(character) ?? { x: -60, y: -300, width: 120, height: 300 };
    const spec = templateBones(template, fit);
    const keyToId = new Map<string, BoneIdType>();
    for (const b of spec) {
      const id = ids.next("bone") as BoneIdType;
      keyToId.set(b.key, id);
      addBone(character, id, {
        name: b.name,
        parentId: b.parent ? (keyToId.get(b.parent) ?? null) : null,
        start: b.start,
        end: b.end,
        // Roles already used by existing bones stay with them.
        role: b.role && !taken.has(b.role) ? b.role : null,
        minRotation: b.minRotation ?? null,
        maxRotation: b.maxRotation ?? null,
      });
    }
    const bound = bind ? autoBind(character) : 0;
    return { boneIds: [...keyToId.values()], bound };
  },
});

// ------------------------------------------------------------------------------------------- clips

export const createClip = defineCommand({
  name: "clip.create",
  title: "New animation clip",
  description: `Adds an animation clip to a character, empty or from a ready-made motion (${MOTION_PRESETS.join(", ")}). Motions find bones by role and face parts by name (Eye, Mouth). Returns the clip's ID and any body parts the motion could not find.`,
  destructive: false,
  payload: z
    .object({
      characterId: CharacterId,
      name: EntityName.optional(),
      durationFrames: ClipLength.optional(),
      loop: z.boolean().optional(),
      preset: z.enum(MOTION_PRESETS).optional(),
    })
    .strict(),
  run({ doc, ids }, { characterId, name, durationFrames, loop, preset }) {
    const character = requireCharacter(doc, characterId);
    const id = ids.next("clip") as ClipIdType;
    const taken = Object.values(character.clips).map((c) => c.name);
    const clip: AnimationClip = {
      id,
      name: name ?? (preset ? MOTION_PRESET_INFO[preset].label : uniqueName("Clip", taken)),
      durationFrames: durationFrames ?? doc.settings.fps * 2,
      loop: loop ?? false,
      tracks: {},
    };
    let missing: string[] = [];
    if (preset) {
      const result = presetTracks(character, preset, doc.settings.fps);
      if (result.tracks.length === 0) {
        throw new CommandError(
          "not_allowed",
          `${MOTION_PRESET_INFO[preset].label} needs ${result.missing.slice(0, 4).join(", ")}. Add a skeleton from a template, or set your bones' roles in the Inspector.`,
        );
      }
      missing = result.missing;
      clip.durationFrames = durationFrames ?? result.durationFrames;
      clip.loop = loop ?? result.loop;
      for (const t of result.tracks) {
        const trackId = ids.next("track") as TrackId;
        clip.tracks[trackId] = {
          id: trackId,
          target: t.target,
          property: t.property,
          keyframes: t.keys.map((k) => ({
            id: ids.next("keyframe") as KeyframeId,
            frame: k.frame,
            value: k.value,
            easing: t.easing,
          })),
        };
      }
    }
    character.clips[id] = clip;
    return { clipId: id, missing };
  },
});

export const updateClip = defineCommand({
  name: "clip.update",
  title: "Edit clip",
  description: "Renames a clip, changes its length in frames, or whether it loops.",
  destructive: false,
  payload: z
    .object({
      characterId: CharacterId,
      clipId: ClipId,
      name: EntityName.optional(),
      durationFrames: ClipLength.optional(),
      loop: z.boolean().optional(),
    })
    .strict(),
  run({ doc }, { characterId, clipId, name, durationFrames, loop }) {
    const clip = requireClip(requireCharacter(doc, characterId), clipId);
    if (name !== undefined) clip.name = name;
    if (durationFrames !== undefined) clip.durationFrames = durationFrames;
    if (loop !== undefined) clip.loop = loop;
  },
});

export const duplicateClip = defineCommand({
  name: "clip.duplicate",
  title: "Duplicate clip",
  description: "Copies a clip (with its keyframes) into a new clip of the same character. Returns its ID.",
  destructive: false,
  payload: z.object({ characterId: CharacterId, clipId: ClipId, name: EntityName.optional() }).strict(),
  run({ doc, ids }, { characterId, clipId, name }) {
    const character = requireCharacter(doc, characterId);
    const source = requireClip(character, clipId);
    const copy = JSON.parse(JSON.stringify(source)) as AnimationClip;
    const id = ids.next("clip") as ClipIdType;
    copy.id = id;
    const taken = Object.values(character.clips).map((c) => c.name);
    copy.name =
      name ??
      (taken.includes(`${source.name} copy`)
        ? uniqueName(`${source.name} copy`, taken, 2)
        : `${source.name} copy`);
    const tracks: AnimationClip["tracks"] = {};
    for (const track of Object.values(copy.tracks)) {
      const trackId = ids.next("track") as TrackId;
      tracks[trackId] = {
        ...track,
        id: trackId,
        keyframes: track.keyframes.map((k) => ({ ...k, id: ids.next("keyframe") as KeyframeId })),
      };
    }
    copy.tracks = tracks;
    character.clips[id] = copy;
    return { clipId: id };
  },
});

export const deleteClip = defineCommand({
  name: "clip.delete",
  title: "Delete clip",
  description: "Deletes a character's clip and removes it wherever it is placed in scenes.",
  destructive: true,
  payload: z.object({ characterId: CharacterId, clipId: ClipId }).strict(),
  run({ doc }, { characterId, clipId }) {
    const character = requireCharacter(doc, characterId);
    requireClip(character, clipId);
    let removed = 0;
    for (const scene of Object.values(doc.scenes)) {
      for (const node of Object.values(scene.nodes)) {
        if (node.type !== "character" || node.characterId !== characterId) continue;
        const kept = node.clips.filter((p) => p.clipId !== clipId);
        removed += node.clips.length - kept.length;
        node.clips = kept;
      }
    }
    delete character.clips[clipId];
    return { removedPlacements: removed };
  },
});

// -------------------------------------------------------------------------------------- placements

function requireInstance(doc: Draft<ProjectDocument>, sceneId: z.infer<typeof SceneId>, nodeId: NodeIdType) {
  const scene = requireScene(doc, sceneId);
  const node = requireNode(scene, nodeId);
  if (node.type !== "character")
    throw new CommandError("not_allowed", `${node.name} is not a placed character.`);
  if (node.locked) throw new CommandError("not_allowed", `${node.name} is locked.`);
  const character = requireCharacter(doc, node.characterId);
  return { node, character };
}

export const placeClip = defineCommand({
  name: "clip.place",
  title: "Play clip",
  description:
    "Plays one of a placed character's clips in the scene from startFrame. durationFrames defaults to one play of the clip (looping clips repeat if made longer); speed scales playback; blendFrames fades it in over what was playing. Returns the placement's ID.",
  destructive: false,
  payload: z
    .object({
      sceneId: SceneId,
      nodeId: NodeId,
      clipId: ClipId,
      startFrame: StartFrame,
      durationFrames: ClipLength.optional(),
      speed: Speed.optional(),
      blendFrames: Blend.optional(),
    })
    .strict(),
  run({ doc, ids }, { sceneId, nodeId, clipId, startFrame, durationFrames, speed = 1, blendFrames = 0 }) {
    const { node, character } = requireInstance(doc, sceneId, nodeId);
    const clip = requireClip(character, clipId);
    if (node.clips.length >= 1000) throw new CommandError("not_allowed", "Too many clips on one character.");
    const id = ids.next("placement") as PlacementIdType;
    node.clips.push({
      id,
      clipId,
      startFrame,
      durationFrames: durationFrames ?? Math.max(1, Math.round(clip.durationFrames / speed)),
      speed,
      blendFrames,
    });
    return { placementId: id };
  },
});

export const updatePlacement = defineCommand({
  name: "clip.updatePlacement",
  title: "Change clip timing",
  description:
    "Changes when a placed clip starts, how long it plays, which clip it is, its speed or its blend-in.",
  destructive: false,
  payload: z
    .object({
      sceneId: SceneId,
      nodeId: NodeId,
      placementId: PlacementId,
      clipId: ClipId.optional(),
      startFrame: StartFrame.optional(),
      durationFrames: ClipLength.optional(),
      speed: Speed.optional(),
      blendFrames: Blend.optional(),
    })
    .strict(),
  run({ doc }, { sceneId, nodeId, placementId, ...change }) {
    const { node, character } = requireInstance(doc, sceneId, nodeId);
    const placement = node.clips.find((p) => p.id === placementId);
    if (!placement) throw new CommandError("not_found", `Clip placement ${placementId} does not exist.`);
    if (change.clipId !== undefined) {
      requireClip(character, change.clipId);
      placement.clipId = change.clipId;
    }
    if (change.startFrame !== undefined) placement.startFrame = change.startFrame;
    if (change.durationFrames !== undefined) placement.durationFrames = change.durationFrames;
    if (change.speed !== undefined) placement.speed = change.speed;
    if (change.blendFrames !== undefined) placement.blendFrames = change.blendFrames;
  },
});

export const removePlacements = defineCommand({
  name: "clip.removePlacement",
  title: "Remove clip",
  description: "Stops placed clips from playing on a character in a scene. The clips stay in the character.",
  destructive: false,
  payload: z
    .object({ sceneId: SceneId, nodeId: NodeId, placementIds: z.array(PlacementId).min(1).max(1000) })
    .strict(),
  run({ doc }, { sceneId, nodeId, placementIds }) {
    const { node } = requireInstance(doc, sceneId, nodeId);
    for (const id of placementIds) {
      if (!node.clips.some((p) => p.id === id))
        throw new CommandError("not_found", `Clip placement ${id} does not exist.`);
    }
    const doomed = new Set(placementIds);
    node.clips = node.clips.filter((p) => !doomed.has(p.id));
  },
});
