/**
 * Audio timing shared by the editor, playback and export: how long a clip is in frames, which tracks
 * are heard (mute and solo), the fade envelope, and the list of sounds to start from a given frame.
 *
 * A clip plays `inSec..outSec` of its file from `startFrame`. Clips play only while their scene does:
 * whatever runs past the scene's end is cut there.
 */
import { storyTimeline } from "./story.js";
import type {
  AssetId,
  AudioClip,
  AudioClipId,
  AudioTrack,
  AudioTrackId,
  ProjectDocument,
  Scene,
  SceneId,
} from "./schema.js";

/** The shortest a clip can be trimmed to, in seconds. */
export const MIN_CLIP_SECONDS = 0.02;

export type AudioRole = AudioTrack["role"];

export const AUDIO_ROLES: readonly { role: AudioRole; label: string; trackName: string }[] = [
  { role: "dialogue", label: "Dialogue", trackName: "Dialogue" },
  { role: "voiceover", label: "Voiceover", trackName: "Voiceover" },
  { role: "music", label: "Music", trackName: "Music" },
  { role: "sfx", label: "Sound effects", trackName: "Sound effects" },
  { role: "ambient", label: "Ambience", trackName: "Ambience" },
];

export function clipSeconds(clip: Pick<AudioClip, "inSec" | "outSec">): number {
  return Math.max(0, clip.outSec - clip.inSec);
}

/** How many frames a clip covers (at least one). */
export function clipLengthFrames(clip: Pick<AudioClip, "inSec" | "outSec">, fps: number): number {
  return Math.max(1, Math.round(clipSeconds(clip) * fps));
}

export function clipEndFrame(clip: Pick<AudioClip, "startFrame" | "inSec" | "outSec">, fps: number): number {
  return clip.startFrame + clipLengthFrames(clip, fps);
}

/** Finds a clip and its track in a scene. */
export function findAudioClip<S extends Pick<Scene, "audioTracks">>(
  scene: S,
  clipId: AudioClipId,
): { track: S["audioTracks"][AudioTrackId]; clip: AudioClip } | null {
  for (const track of Object.values(scene.audioTracks) as S["audioTracks"][AudioTrackId][]) {
    const clip = track.clips[clipId];
    if (clip) return { track, clip };
  }
  return null;
}

/** Tracks that are heard: not muted, and soloed when any track is soloed. */
export function audibleTrackIds(scene: Pick<Scene, "audioTracks">): Set<AudioTrackId> {
  const tracks = Object.values(scene.audioTracks);
  const soloing = tracks.some((t) => t.solo);
  return new Set(tracks.filter((t) => !t.muted && (!soloing || t.solo)).map((t) => t.id));
}

/** The fade envelope (0–1) at `t` seconds into the clip. */
export function fadeGainAt(
  clip: Pick<AudioClip, "inSec" | "outSec" | "fadeInSec" | "fadeOutSec">,
  t: number,
): number {
  const length = clipSeconds(clip);
  let gain = 1;
  if (clip.fadeInSec > 0 && t < clip.fadeInSec) gain = Math.min(gain, Math.max(0, t / clip.fadeInSec));
  if (clip.fadeOutSec > 0 && t > length - clip.fadeOutSec)
    gain = Math.min(gain, Math.max(0, (length - t) / clip.fadeOutSec));
  return gain;
}

/** A guess at the right kind of track for a file, from its name and length. */
export function guessAudioRole(name: string, durationSec: number | null): AudioRole {
  const n = name.toLowerCase();
  if (/music|song|theme|bgm|score|soundtrack|melody|loop/.test(n)) return "music";
  if (/ambien|atmos|room ?tone|rain|wind|crowd|forest|traffic|birds/.test(n)) return "ambient";
  if (/narrat|voice ?over|\bvo\b/.test(n)) return "voiceover";
  if (/voice|dialog|line|speech|says|talk/.test(n)) return "dialogue";
  if (durationSec !== null && durationSec >= 30) return "music";
  return "sfx";
}

/** One sound to start: everything a player needs, in seconds. */
export interface AudioCue {
  sceneId: SceneId;
  trackId: AudioTrackId;
  clipId: AudioClipId;
  assetId: AssetId;
  file: string;
  /** Seconds after playback starts. */
  when: number;
  /** Seconds into the file. */
  offset: number;
  /** Seconds to play. */
  duration: number;
  /** Clip gain × track volume. */
  gain: number;
  /** Seconds of the clip already played at `when` (for the fade envelope). */
  into: number;
  /** The whole clip's length, fade-in and fade-out, in seconds. */
  length: number;
  fadeInSec: number;
  fadeOutSec: number;
}

/**
 * What a scene sounds like from `fromFrame` to its end: one cue per audible clip that is still to
 * play. `offsetSec` shifts every cue (for scenes that start later in the story).
 */
export function sceneAudioCues(
  doc: Pick<ProjectDocument, "scenes" | "assets" | "settings">,
  sceneId: SceneId,
  fromFrame: number,
  offsetSec = 0,
): AudioCue[] {
  const scene = doc.scenes[sceneId];
  if (!scene) return [];
  const fps = doc.settings.fps;
  const audible = audibleTrackIds(scene);
  const cues: AudioCue[] = [];
  for (const trackId of scene.audioTrackOrder) {
    const track = scene.audioTracks[trackId];
    if (!track || !audible.has(trackId)) continue;
    for (const clip of Object.values(track.clips)) {
      const asset = doc.assets[clip.assetId];
      if (asset?.kind !== "audio") continue;
      const startSec = clip.startFrame / fps;
      const length = clipSeconds(clip);
      const sceneEnd = scene.durationFrames / fps;
      const from = fromFrame / fps;
      const begin = Math.max(startSec, from);
      const end = Math.min(startSec + length, sceneEnd);
      if (end - begin <= 1e-6) continue;
      const into = begin - startSec;
      cues.push({
        sceneId,
        trackId,
        clipId: clip.id,
        assetId: asset.id,
        file: asset.file,
        when: offsetSec + (begin - from),
        offset: clip.inSec + into,
        duration: end - begin,
        gain: clip.gain * track.volume,
        into,
        length,
        fadeInSec: clip.fadeInSec,
        fadeOutSec: clip.fadeOutSec,
      });
    }
  }
  return cues.sort((a, b) => a.when - b.when);
}

/** What the whole story sounds like from story frame `from`: every scene's cues, back to back. */
export function storyAudioCues(
  doc: Pick<ProjectDocument, "scenes" | "sceneOrder" | "assets" | "settings">,
  from: number,
): AudioCue[] {
  const fps = doc.settings.fps;
  const cues: AudioCue[] = [];
  for (const s of storyTimeline(doc).scenes) {
    if (s.start + s.durationFrames <= from) continue;
    const local = Math.max(0, from - s.start);
    const offset = Math.max(0, (s.start - from) / fps);
    cues.push(...sceneAudioCues(doc, s.sceneId, local, offset));
  }
  return cues.sort((a, b) => a.when - b.when);
}
