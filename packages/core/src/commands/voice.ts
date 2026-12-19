/**
 * Voices: which provider voice speaks for each character and the narrator, how it speaks, and putting
 * a generated line on the timeline. Credentials never pass through here; the documents only name the
 * voice.
 */
import type { Draft } from "immer";
import { z } from "zod";
import { clipEndFrame, clipLengthFrames } from "../audio.js";
import type { IdFactory } from "../ids.js";
import {
  AssetId,
  CharacterId,
  DEFAULT_SPEECH_SETTINGS,
  ScriptBlockId,
  SpeechSettings,
  type AudioClip,
  type AudioClipId,
  type AudioTrack,
  type AudioTrackId,
  type ProjectDocument,
  type Scene,
  type VoiceAssignment,
} from "../schema.js";
import { CommandError, defineCommand } from "./types.js";

const Target = z.union([z.literal("narrator"), CharacterId]);
type Target = z.infer<typeof Target>;

/** The gap left between one spoken line and the next when lines are placed in order. */
export const LINE_GAP_FRAMES = 6;

function assignmentOf(doc: Draft<ProjectDocument>, target: Target): VoiceAssignment | null {
  if (target === "narrator") return doc.narratorVoice;
  const character = doc.characters[target];
  if (!character) throw new CommandError("not_found", `Character ${target} does not exist.`);
  return character.voice;
}

function setAssignment(doc: Draft<ProjectDocument>, target: Target, voice: VoiceAssignment | null): void {
  if (target === "narrator") doc.narratorVoice = voice;
  else {
    const character = doc.characters[target];
    if (!character) throw new CommandError("not_found", `Character ${target} does not exist.`);
    character.voice = voice;
  }
}

export const assignVoice = defineCommand({
  name: "voice.assign",
  title: "Choose voice",
  description:
    'Sets which provider voice speaks for a character (by ID) or for "narrator", or clears it with null. Speech settings are kept when only the voice changes.',
  destructive: false,
  payload: z
    .object({
      target: Target,
      voice: z
        .object({
          provider: z.enum(["elevenlabs"]),
          voiceId: z.string().min(1).max(200),
          voiceName: z.string().max(200),
          settings: SpeechSettings.optional(),
        })
        .strict()
        .nullable(),
    })
    .strict(),
  run({ doc }, { target, voice }) {
    const previous = assignmentOf(doc, target);
    setAssignment(
      doc,
      target,
      voice
        ? {
            provider: voice.provider,
            voiceId: voice.voiceId,
            voiceName: voice.voiceName,
            settings: voice.settings ?? previous?.settings ?? { ...DEFAULT_SPEECH_SETTINGS },
          }
        : null,
    );
  },
});

export const updateSpeechSettings = defineCommand({
  name: "voice.updateSettings",
  title: "Change speech settings",
  description:
    "Changes how an assigned voice speaks: model, stability, similarity, style, speaker boost and speed (0.7–1.2).",
  destructive: false,
  payload: z.object({ target: Target, settings: SpeechSettings.partial().strict() }).strict(),
  run({ doc }, { target, settings }) {
    const voice = assignmentOf(doc, target);
    if (!voice) throw new CommandError("not_allowed", "Choose a voice first.");
    Object.assign(voice.settings, settings);
  },
});

/** The track a line's speech goes on: the speaker's dialogue track, or the narrator's voiceover track. */
function trackForLine(
  scene: Draft<Scene>,
  ids: IdFactory,
  role: "dialogue" | "voiceover",
  name: string,
): Draft<AudioTrack> {
  for (const id of scene.audioTrackOrder) {
    const track = scene.audioTracks[id];
    if (track?.role === role && track.name.toLowerCase() === name.toLowerCase()) return track;
  }
  const track: AudioTrack = {
    id: ids.next("audioTrack") as AudioTrackId,
    name,
    role,
    volume: 1,
    muted: false,
    solo: false,
    clips: {},
  };
  scene.audioTracks[track.id] = track;
  scene.audioTrackOrder.push(track.id);
  return scene.audioTracks[track.id] as Draft<AudioTrack>;
}

export const placeSpokenLine = defineCommand({
  name: "voice.placeLine",
  title: "Put speech on the timeline",
  description:
    "Puts an audio asset on the timeline as the spoken audio of a script line, in the line's scene: it replaces the line's previous take where that was, or follows the lines before it. Dialogue goes on the speaker's dialogue track, narration on the Narrator track. The scene grows to fit.",
  destructive: false,
  payload: z.object({ blockId: ScriptBlockId, assetId: AssetId }).strict(),
  run({ doc, ids }, { blockId, assetId }) {
    const index = doc.script.blocks.findIndex((b) => b.id === blockId);
    const block = doc.script.blocks[index];
    if (!block) throw new CommandError("not_found", `Script line ${blockId} does not exist.`);
    if (block.kind !== "dialogue" && block.kind !== "narration") {
      throw new CommandError("not_allowed", "Only dialogue and narration lines are spoken.");
    }
    const scene = block.sceneId ? doc.scenes[block.sceneId] : undefined;
    if (!scene || !block.sceneId) {
      throw new CommandError(
        "not_allowed",
        "This line is not in a scene yet. Make scenes from the script, or link its heading to a scene.",
      );
    }
    const asset = doc.assets[assetId];
    if (asset?.kind !== "audio")
      throw new CommandError("not_found", `Audio asset ${assetId} does not exist.`);
    if (asset.durationSec === null || asset.durationSec <= 0) {
      throw new CommandError("not_allowed", `The length of ${asset.name} is unknown.`);
    }
    const fps = doc.settings.fps;

    // A take already on the timeline is replaced where it is.
    let existing: { track: Draft<AudioTrack>; clip: Draft<AudioClip> } | null = null;
    for (const id of scene.audioTrackOrder) {
      const track = scene.audioTracks[id];
      const clip = track ? Object.values(track.clips).find((c) => c.scriptBlockId === blockId) : undefined;
      if (track && clip) {
        existing = { track, clip };
        break;
      }
    }
    let clip: Draft<AudioClip>;
    let track: Draft<AudioTrack>;
    if (existing) {
      ({ clip, track } = existing);
      clip.assetId = asset.id;
      clip.inSec = 0;
      clip.outSec = asset.durationSec;
      clip.fadeInSec = 0;
      clip.fadeOutSec = 0;
    } else {
      // After the spoken lines that come before it in the script.
      const earlier = new Set(doc.script.blocks.slice(0, index).map((b) => b.id));
      let start = 0;
      for (const t of Object.values(scene.audioTracks))
        for (const c of Object.values(t.clips))
          if (c.scriptBlockId && earlier.has(c.scriptBlockId))
            start = Math.max(start, clipEndFrame(c, fps) + LINE_GAP_FRAMES);
      track =
        block.kind === "narration"
          ? trackForLine(scene, ids, "voiceover", "Narrator")
          : trackForLine(
              scene,
              ids,
              "dialogue",
              (block.characterId ? doc.characters[block.characterId]?.name : undefined) ?? block.speaker,
            );
      const made: AudioClip = {
        id: ids.next("audioClip") as AudioClipId,
        assetId: asset.id,
        startFrame: start,
        inSec: 0,
        outSec: asset.durationSec,
        gain: 1,
        fadeInSec: 0,
        fadeOutSec: 0,
        scriptBlockId: blockId,
      };
      track.clips[made.id] = made;
      clip = track.clips[made.id] as Draft<AudioClip>;
    }
    const end = clip.startFrame + clipLengthFrames(clip, fps);
    if (end > scene.durationFrames) scene.durationFrames = end + LINE_GAP_FRAMES;
    return { sceneId: block.sceneId, trackId: track.id, clipId: clip.id };
  },
});
