/**
 * What the timeline is animating right now: the active scene, or the clip open in a character's
 * Animate mode. Both hold property tracks; the context says where the keyframe commands go (`host`),
 * how long the timeline is and where its playhead is, so the timeline, inspector, shortcuts and canvas
 * treat scenes and clips the same.
 *
 * A target is an object or part (`nodeId`), a bone of the open character (`boneId`), or, in a scene, a
 * bone of a placed character (`nodeId` + `boneId`).
 */
import {
  ANIMATABLE_PROPERTIES,
  BONE_PROPERTIES,
  BONE_PROPERTY_LABEL,
  PROPERTY_LABEL,
  animateNode,
  applyPartValues,
  baseValue,
  characterFrame,
  findTargetTrack,
  indexTracks,
  instanceBoneTracks,
  isBoneProperty,
  type AnimatableProperty,
  type AnimationClip,
  type BoneId,
  type Character,
  type CharacterId,
  type ClipId,
  type NodeId,
  type ProjectDocument,
  type PropertyTrack,
  type Scene,
  type SceneId,
  type TrackId,
  type TrackTarget,
} from "@toonix/core";
import { useMemo } from "react";
import { useDocument, useSession } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { useRig } from "../rig/rigState";

export interface TargetRef {
  nodeId?: NodeId;
  boneId?: BoneId;
}

interface Common {
  tracks: Readonly<Record<TrackId, PropertyTrack>>;
  /** Length of the timeline in frames. */
  duration: number;
  /** Playhead, inside [0, duration - 1]. */
  frame: number;
}

export type TimelineContext =
  | (Common & {
      kind: "scene";
      sceneId: SceneId;
      scene: Scene;
      characters: Readonly<Record<CharacterId, Character>>;
      host: { sceneId: SceneId };
    })
  | (Common & {
      kind: "clip";
      characterId: CharacterId;
      character: Character;
      clipId: ClipId;
      clip: AnimationClip;
      host: { sceneId: CharacterId; clipId: ClipId };
    });

interface Inputs {
  activeSceneId: SceneId | null;
  editingCharacterId: CharacterId | null;
  frame: number;
  mode: string;
  clipId: ClipId | undefined;
  clipFrame: number;
}

function build(doc: ProjectDocument, i: Inputs): TimelineContext | null {
  if (i.editingCharacterId) {
    const character = doc.characters[i.editingCharacterId];
    const clip = i.clipId ? character?.clips[i.clipId] : undefined;
    if (!character || !clip || i.mode !== "animate") return null;
    return {
      kind: "clip",
      characterId: character.id,
      character,
      clipId: clip.id,
      clip,
      host: { sceneId: character.id, clipId: clip.id },
      tracks: clip.tracks,
      duration: clip.durationFrames,
      frame: Math.min(i.clipFrame, clip.durationFrames - 1),
    };
  }
  const scene = i.activeSceneId ? doc.scenes[i.activeSceneId] : undefined;
  if (!scene) return null;
  return {
    kind: "scene",
    sceneId: scene.id,
    scene,
    characters: doc.characters,
    host: { sceneId: scene.id },
    tracks: scene.tracks,
    duration: scene.durationFrames,
    frame: Math.min(i.frame, scene.durationFrames - 1),
  };
}

function inputs(): Inputs {
  const studio = useStudio.getState();
  const rig = useRig.getState();
  return {
    activeSceneId: studio.activeSceneId,
    editingCharacterId: studio.editingCharacterId,
    frame: studio.frame,
    mode: rig.mode,
    clipId: studio.editingCharacterId ? rig.clipOf[studio.editingCharacterId] : undefined,
    clipFrame: rig.clipFrame,
  };
}

/** The timeline's context now (outside React). */
export function timelineContext(): TimelineContext | null {
  const doc = useSession.getState().project?.editor.document;
  return doc ? build(doc, inputs()) : null;
}

/** The timeline's context, re-rendering when it changes. */
export function useTimelineContext(): TimelineContext | null {
  const activeSceneId = useStudio((s) => s.activeSceneId);
  const editingCharacterId = useStudio((s) => s.editingCharacterId);
  const frame = useStudio((s) => s.frame);
  const mode = useRig((s) => s.mode);
  const clipId = useRig((s) => (editingCharacterId ? s.clipOf[editingCharacterId] : undefined));
  const clipFrame = useRig((s) => s.clipFrame);
  const scene = useDocument((d) => (activeSceneId ? d.scenes[activeSceneId] : undefined));
  const character = useDocument((d) => (editingCharacterId ? d.characters[editingCharacterId] : undefined));
  const characters = useDocument((d) => d.characters);
  return useMemo(() => {
    if (!scene && !character) return null;
    const doc = { scenes: scene ? { [scene.id]: scene } : {}, characters } as unknown as ProjectDocument;
    return build(doc, { activeSceneId, editingCharacterId, frame, mode, clipId, clipFrame });
  }, [scene, character, characters, activeSceneId, editingCharacterId, frame, mode, clipId, clipFrame]);
}

/** Moves the playhead of the context (clamped to its length). */
export function setPlayhead(frame: number, ctx: TimelineContext | null = timelineContext()): void {
  if (!ctx) return;
  const f = Math.min(ctx.duration - 1, Math.max(0, Math.round(frame)));
  if (ctx.kind === "clip") useRig.getState().setClipFrame(f);
  else useStudio.getState().setFrame(f);
}

export function targetOf(ctx: TimelineContext, ref: TargetRef): TrackTarget | null {
  if (ctx.kind === "clip") {
    if (ref.boneId) return { kind: "bone", boneId: ref.boneId };
    return ref.nodeId ? { kind: "node", nodeId: ref.nodeId } : null;
  }
  if (!ref.nodeId) return null;
  return ref.boneId
    ? { kind: "instanceBone", nodeId: ref.nodeId, boneId: ref.boneId }
    : { kind: "node", nodeId: ref.nodeId };
}

export function trackFor(
  ctx: TimelineContext,
  ref: TargetRef,
  property: AnimatableProperty,
): PropertyTrack | undefined {
  const target = targetOf(ctx, ref);
  return target ? findTargetTrack(ctx.tracks, target, property) : undefined;
}

export function propertiesOf(ref: TargetRef): readonly AnimatableProperty[] {
  return ref.boneId ? BONE_PROPERTIES : ANIMATABLE_PROPERTIES;
}

export function propertyLabel(ref: TargetRef, property: AnimatableProperty): string {
  return ref.boneId && isBoneProperty(property) ? BONE_PROPERTY_LABEL[property] : PROPERTY_LABEL[property];
}

/** The character a bone target belongs to. */
function characterOf(ctx: TimelineContext, ref: TargetRef): Character | undefined {
  if (ctx.kind === "clip") return ctx.character;
  const node = ref.nodeId ? ctx.scene.nodes[ref.nodeId] : undefined;
  return node?.type === "character" ? ctx.characters[node.characterId] : undefined;
}

/** Name for menus and labels: "Box", "Left forearm", "Kid: Left forearm". */
export function targetName(ctx: TimelineContext, ref: TargetRef): string {
  const bone = ref.boneId ? characterOf(ctx, ref)?.bones[ref.boneId] : undefined;
  const space = ctx.kind === "clip" ? ctx.character : ctx.scene;
  const node = ref.nodeId ? space.nodes[ref.nodeId] : undefined;
  if (bone) return ctx.kind === "scene" && node ? `${node.name}: ${bone.name}` : bone.name;
  return node?.name ?? "Object";
}

/** True when the target cannot be animated (a locked object, or a locked placed character). */
export function targetLocked(ctx: TimelineContext, ref: TargetRef): boolean {
  if (ctx.kind === "clip" && ref.boneId) return false;
  const space = ctx.kind === "clip" ? ctx.character : ctx.scene;
  return ref.nodeId ? (space.nodes[ref.nodeId]?.locked ?? true) : true;
}

/** A property of a target as it is at the playhead. */
export function valueAtPlayhead(ctx: TimelineContext, ref: TargetRef, property: AnimatableProperty): number {
  const frame = ctx.frame;
  if (ref.boneId) {
    const character = characterOf(ctx, ref);
    if (!character || !isBoneProperty(property)) return 0;
    const input =
      ctx.kind === "clip"
        ? { frame, clipId: ctx.clipId }
        : (() => {
            const node = ref.nodeId ? ctx.scene.nodes[ref.nodeId] : undefined;
            return {
              frame,
              placements: node?.type === "character" ? node.clips : [],
              boneTracks: ref.nodeId ? instanceBoneTracks(ctx.scene.tracks, ref.nodeId) : new Map(),
            };
          })();
    return characterFrame(character, input).pose.get(ref.boneId)?.[property] ?? 0;
  }
  if (!ref.nodeId) return 0;
  if (ctx.kind === "clip") {
    const part = ctx.character.nodes[ref.nodeId];
    if (!part) return 0;
    const values = characterFrame(ctx.character, { frame, clipId: ctx.clipId }).parts.get(ref.nodeId);
    return baseValue(applyPartValues(part, values), property);
  }
  const node = ctx.scene.nodes[ref.nodeId];
  if (!node) return 0;
  return baseValue(animateNode(node, indexTracks(ctx.tracks).get(ref.nodeId), frame), property);
}
