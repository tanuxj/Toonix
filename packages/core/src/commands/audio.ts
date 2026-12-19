/**
 * Audio tracks and clips in a scene: add, move, trim, split, duplicate and delete clips; volume, fades,
 * mute and solo. Clips are positioned in frames and trimmed in seconds of their file.
 */
import type { Draft } from "immer";
import { z } from "zod";
import {
  AUDIO_ROLES,
  MIN_CLIP_SECONDS,
  clipEndFrame,
  clipLengthFrames,
  clipSeconds,
  findAudioClip,
  type AudioRole,
} from "../audio.js";
import type { IdFactory } from "../ids.js";
import {
  AssetId,
  AudioClipId,
  AudioTrackId,
  EntityName,
  SceneId,
  ScriptBlockId,
  type AudioClip,
  type AudioTrack,
  type ProjectDocument,
  type Scene,
} from "../schema.js";
import { requireScene, uniqueName } from "./helpers.js";
import { CommandError, defineCommand } from "./types.js";

const Role = z.enum(["dialogue", "voiceover", "music", "sfx", "ambient"]);
const Frame = z.number().int().min(0).max(1_000_000);
const Seconds = z
  .number()
  .min(0)
  .max(24 * 3600);
const Gain = z.number().min(0).max(4);
const EPS = 1e-6;

function requireClip(scene: Draft<Scene>, clipId: AudioClipId) {
  const found = findAudioClip(scene, clipId);
  if (!found) throw new CommandError("not_found", `Audio clip ${clipId} does not exist in this scene.`);
  return found;
}

function requireTrack(scene: Draft<Scene>, trackId: AudioTrackId): Draft<AudioTrack> {
  const track = scene.audioTracks[trackId];
  if (!track) throw new CommandError("not_found", `Audio track ${trackId} does not exist in this scene.`);
  return track;
}

function newTrack(
  scene: Draft<Scene>,
  ids: IdFactory,
  role: AudioRole,
  name?: string,
  afterTrackId?: AudioTrackId,
): Draft<AudioTrack> {
  const base = AUDIO_ROLES.find((r) => r.role === role)?.trackName ?? "Audio";
  const taken = Object.values(scene.audioTracks).map((t) => t.name);
  const track: AudioTrack = {
    id: ids.next("audioTrack") as AudioTrackId,
    name: name ?? (taken.includes(base) ? uniqueName(base, taken, 2) : base),
    role,
    volume: 1,
    muted: false,
    solo: false,
    clips: {},
  };
  scene.audioTracks[track.id] = track;
  const at = afterTrackId ? scene.audioTrackOrder.indexOf(afterTrackId) : -1;
  if (at >= 0) scene.audioTrackOrder.splice(at + 1, 0, track.id);
  else scene.audioTrackOrder.push(track.id);
  return scene.audioTracks[track.id] as Draft<AudioTrack>;
}

/** Keeps the fades inside the clip after a trim (fade-in first). */
function fitFades(clip: Draft<AudioClip>): void {
  const length = clipSeconds(clip);
  clip.fadeInSec = Math.min(clip.fadeInSec, length);
  clip.fadeOutSec = Math.min(clip.fadeOutSec, length - clip.fadeInSec);
}

/** Refuses a trim window outside the file or shorter than the minimum. */
function checkTrim(doc: Draft<ProjectDocument>, clip: Pick<AudioClip, "assetId" | "inSec" | "outSec">): void {
  if (clip.outSec - clip.inSec < MIN_CLIP_SECONDS - EPS) {
    throw new CommandError(
      "invalid_payload",
      `A clip must be at least ${String(MIN_CLIP_SECONDS)} seconds long, and its end after its start.`,
    );
  }
  const duration = doc.assets[clip.assetId]?.durationSec ?? null;
  if (duration !== null && clip.outSec > duration + 0.05) {
    throw new CommandError(
      "invalid_payload",
      `The file is only ${duration.toFixed(2)} seconds long; the clip cannot end at ${clip.outSec.toFixed(2)} s.`,
    );
  }
}

/** A track of this role with room for [start, end), if there is one. */
function trackWithRoom(scene: Draft<Scene>, role: AudioRole, start: number, end: number, fps: number) {
  for (const id of scene.audioTrackOrder) {
    const track = scene.audioTracks[id];
    if (track?.role !== role) continue;
    const clash = Object.values(track.clips).some((c) => c.startFrame < end && clipEndFrame(c, fps) > start);
    if (!clash) return track;
  }
  return null;
}

export const addAudioTrack = defineCommand({
  name: "audio.addTrack",
  title: "Add audio track",
  description:
    "Adds an empty audio track to a scene: dialogue, voiceover, music, sound effects (sfx) or ambience. Returns its ID.",
  destructive: false,
  payload: z
    .object({
      sceneId: SceneId,
      role: Role,
      name: EntityName.optional(),
      afterTrackId: AudioTrackId.optional(),
    })
    .strict(),
  run({ doc, ids }, payload) {
    const scene = requireScene(doc, payload.sceneId);
    const track = newTrack(scene, ids, payload.role, payload.name, payload.afterTrackId);
    return { trackId: track.id };
  },
});

export const updateAudioTrack = defineCommand({
  name: "audio.updateTrack",
  title: "Change audio track",
  description: "Renames an audio track or changes its kind, volume (0–4, 1 = as recorded), mute or solo.",
  destructive: false,
  payload: z
    .object({
      sceneId: SceneId,
      trackId: AudioTrackId,
      name: EntityName.optional(),
      role: Role.optional(),
      volume: Gain.optional(),
      muted: z.boolean().optional(),
      solo: z.boolean().optional(),
    })
    .strict(),
  run({ doc }, payload) {
    const track = requireTrack(requireScene(doc, payload.sceneId), payload.trackId);
    if (payload.name !== undefined) track.name = payload.name;
    if (payload.role !== undefined) track.role = payload.role;
    if (payload.volume !== undefined) track.volume = payload.volume;
    if (payload.muted !== undefined) track.muted = payload.muted;
    if (payload.solo !== undefined) track.solo = payload.solo;
  },
});

export const deleteAudioTrack = defineCommand({
  name: "audio.deleteTrack",
  title: "Delete audio track",
  description: "Removes an audio track and every clip on it. The audio files stay in the project.",
  destructive: true,
  payload: z.object({ sceneId: SceneId, trackId: AudioTrackId }).strict(),
  run({ doc }, payload) {
    const scene = requireScene(doc, payload.sceneId);
    requireTrack(scene, payload.trackId);
    delete scene.audioTracks[payload.trackId];
    scene.audioTrackOrder = scene.audioTrackOrder.filter((id) => id !== payload.trackId);
  },
});

export const reorderAudioTrack = defineCommand({
  name: "audio.reorderTrack",
  title: "Move audio track",
  description: "Moves an audio track up or down in its scene's list of tracks.",
  destructive: false,
  payload: z.object({ sceneId: SceneId, trackId: AudioTrackId, toIndex: z.number().int().min(0) }).strict(),
  run({ doc }, payload) {
    const scene = requireScene(doc, payload.sceneId);
    requireTrack(scene, payload.trackId);
    const order = scene.audioTrackOrder.filter((id) => id !== payload.trackId);
    order.splice(Math.min(payload.toIndex, order.length), 0, payload.trackId);
    scene.audioTrackOrder = order;
  },
});

export const addAudioClip = defineCommand({
  name: "audio.addClip",
  title: "Add audio clip",
  description:
    "Puts an imported audio file on a scene's timeline at a frame. Without a track, it goes on the first track of the given kind with room, or a new one. Returns the clip and track IDs.",
  destructive: false,
  payload: z
    .object({
      sceneId: SceneId,
      assetId: AssetId,
      startFrame: Frame,
      trackId: AudioTrackId.optional(),
      role: Role.optional(),
      inSec: Seconds.optional(),
      outSec: Seconds.optional(),
      gain: Gain.optional(),
      scriptBlockId: ScriptBlockId.optional(),
    })
    .strict(),
  run({ doc, ids }, payload) {
    const scene = requireScene(doc, payload.sceneId);
    const asset = doc.assets[payload.assetId];
    if (!asset) throw new CommandError("not_found", `Asset ${payload.assetId} does not exist.`);
    if (asset.kind !== "audio")
      throw new CommandError("invalid_payload", `${asset.name} is not an audio file.`);
    const inSec = payload.inSec ?? 0;
    const outSec = payload.outSec ?? asset.durationSec;
    if (outSec === null) {
      throw new CommandError(
        "invalid_payload",
        `The length of ${asset.name} is unknown, so it cannot be placed. Re-import the file.`,
      );
    }
    if (payload.scriptBlockId && !doc.script.blocks.some((b) => b.id === payload.scriptBlockId)) {
      throw new CommandError("not_found", `Script line ${payload.scriptBlockId} does not exist.`);
    }
    const clip: AudioClip = {
      id: ids.next("audioClip") as AudioClipId,
      assetId: asset.id,
      startFrame: payload.startFrame,
      inSec,
      outSec,
      gain: payload.gain ?? 1,
      fadeInSec: 0,
      fadeOutSec: 0,
      scriptBlockId: payload.scriptBlockId ?? null,
    };
    checkTrim(doc, clip);
    const fps = doc.settings.fps;
    const role = payload.role ?? "sfx";
    const track = payload.trackId
      ? requireTrack(scene, payload.trackId)
      : (trackWithRoom(scene, role, clip.startFrame, clipEndFrame(clip, fps), fps) ??
        newTrack(scene, ids, role));
    track.clips[clip.id] = clip;
    return { clipId: clip.id, trackId: track.id };
  },
});

export const updateAudioClip = defineCommand({
  name: "audio.updateClip",
  title: "Change audio clip",
  description:
    "Moves an audio clip (start frame, or to another track of the scene), trims it (in and out, seconds into the file), or sets its gain (0–4) and fade-in/out seconds.",
  destructive: false,
  payload: z
    .object({
      sceneId: SceneId,
      clipId: AudioClipId,
      startFrame: Frame.optional(),
      trackId: AudioTrackId.optional(),
      inSec: Seconds.optional(),
      outSec: Seconds.optional(),
      gain: Gain.optional(),
      fadeInSec: Seconds.optional(),
      fadeOutSec: Seconds.optional(),
    })
    .strict(),
  run({ doc }, payload) {
    const scene = requireScene(doc, payload.sceneId);
    const { track, clip } = requireClip(scene, payload.clipId);
    const live = track.clips[clip.id] as Draft<AudioClip>;
    const next = {
      assetId: live.assetId,
      inSec: payload.inSec ?? live.inSec,
      outSec: payload.outSec ?? live.outSec,
    };
    checkTrim(doc, next);
    live.inSec = next.inSec;
    live.outSec = next.outSec;
    if (payload.startFrame !== undefined) live.startFrame = payload.startFrame;
    if (payload.gain !== undefined) live.gain = payload.gain;
    if (payload.fadeInSec !== undefined) live.fadeInSec = payload.fadeInSec;
    if (payload.fadeOutSec !== undefined) live.fadeOutSec = payload.fadeOutSec;
    fitFades(live);
    if (payload.trackId !== undefined && payload.trackId !== track.id) {
      const target = requireTrack(scene, payload.trackId);
      target.clips[live.id] = JSON.parse(JSON.stringify(live)) as AudioClip;
      delete track.clips[live.id];
    }
  },
});

export const splitAudioClip = defineCommand({
  name: "audio.splitClip",
  title: "Split audio clip",
  description:
    "Cuts an audio clip in two at a frame strictly inside it. The right half is a new clip; returns its ID.",
  destructive: false,
  payload: z.object({ sceneId: SceneId, clipId: AudioClipId, frame: Frame }).strict(),
  run({ doc, ids }, payload) {
    const scene = requireScene(doc, payload.sceneId);
    const { track, clip } = requireClip(scene, payload.clipId);
    const fps = doc.settings.fps;
    const live = track.clips[clip.id] as Draft<AudioClip>;
    if (payload.frame <= live.startFrame || payload.frame >= clipEndFrame(live, fps)) {
      throw new CommandError("invalid_payload", "Split inside the clip: the playhead is not over it.");
    }
    const cut = live.inSec + (payload.frame - live.startFrame) / fps;
    if (cut - live.inSec < MIN_CLIP_SECONDS || live.outSec - cut < MIN_CLIP_SECONDS) {
      throw new CommandError("invalid_payload", "Too close to the clip's edge to split.");
    }
    const right: AudioClip = {
      ...(JSON.parse(JSON.stringify(live)) as AudioClip),
      id: ids.next("audioClip") as AudioClipId,
      startFrame: payload.frame,
      inSec: cut,
      fadeInSec: 0,
      scriptBlockId: null,
    };
    right.fadeOutSec = Math.min(live.fadeOutSec, clipSeconds(right));
    live.outSec = cut;
    live.fadeOutSec = 0;
    fitFades(live);
    track.clips[right.id] = right;
    return { clipId: right.id };
  },
});

export const duplicateAudioClip = defineCommand({
  name: "audio.duplicateClip",
  title: "Duplicate audio clip",
  description:
    "Copies an audio clip, by default straight after the original on the same track. Returns the copy's ID.",
  destructive: false,
  payload: z
    .object({
      sceneId: SceneId,
      clipId: AudioClipId,
      startFrame: Frame.optional(),
      trackId: AudioTrackId.optional(),
    })
    .strict(),
  run({ doc, ids }, payload) {
    const scene = requireScene(doc, payload.sceneId);
    const { track, clip } = requireClip(scene, payload.clipId);
    const target = payload.trackId ? requireTrack(scene, payload.trackId) : track;
    const copy: AudioClip = {
      ...(JSON.parse(JSON.stringify(clip)) as AudioClip),
      id: ids.next("audioClip") as AudioClipId,
      startFrame: payload.startFrame ?? clip.startFrame + clipLengthFrames(clip, doc.settings.fps),
      scriptBlockId: null,
    };
    target.clips[copy.id] = copy;
    return { clipId: copy.id };
  },
});

export const deleteAudioClips = defineCommand({
  name: "audio.deleteClips",
  title: "Delete audio clips",
  description: "Removes audio clips from a scene's timeline. The audio files stay in the project.",
  destructive: false,
  payload: z.object({ sceneId: SceneId, clipIds: z.array(AudioClipId).min(1).max(10_000) }).strict(),
  run({ doc }, payload) {
    const scene = requireScene(doc, payload.sceneId);
    let deleted = 0;
    for (const id of new Set(payload.clipIds)) {
      const found = findAudioClip(scene, id);
      if (!found) continue;
      delete scene.audioTracks[found.track.id]?.clips[id];
      deleted += 1;
    }
    if (deleted === 0) throw new CommandError("not_found", "None of those audio clips exist in this scene.");
    return { deleted };
  },
});
