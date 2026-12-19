import { describe, expect, it } from "vitest";
import {
  audibleTrackIds,
  clipLengthFrames,
  fadeGainAt,
  guessAudioRole,
  parseProject,
  sceneAudioCues,
  serializeProject,
  storyAudioCues,
  type AudioClipId,
  type SceneId,
} from "../src/index.js";
import { makeEditor, unwrap } from "./helpers.js";

function addAudio(editor: ReturnType<typeof makeEditor>["editor"], seconds = 4, name = "Door slam") {
  const sha = (name.length.toString(16) + seconds.toString(16)).padEnd(64, "c");
  return unwrap(
    editor.execute("asset.add", {
      assets: [
        {
          kind: "audio",
          name,
          file: `assets/audio/${sha.slice(0, 24)}.wav`,
          mime: "audio/wav",
          bytes: 1000,
          sha256: sha,
          width: null,
          height: null,
          durationSec: seconds,
        },
      ],
    }),
  ).assets[0]!.assetId;
}

function clipOf(editor: ReturnType<typeof makeEditor>["editor"], sceneId: SceneId, clipId: AudioClipId) {
  for (const t of Object.values(editor.document.scenes[sceneId]!.audioTracks)) {
    const c = t.clips[clipId];
    if (c) return { track: t, clip: c };
  }
  throw new Error("clip not found");
}

describe("audio commands", () => {
  it("adds clips onto tracks of the right kind, making tracks when needed", () => {
    const { editor, sceneId } = makeEditor();
    const slam = addAudio(editor);
    const first = unwrap(editor.execute("audio.addClip", { sceneId, assetId: slam, startFrame: 0 }));
    const scene = () => editor.document.scenes[sceneId]!;
    expect(scene().audioTrackOrder).toEqual([first.trackId]);
    expect(scene().audioTracks[first.trackId]).toMatchObject({ name: "Sound effects", role: "sfx" });
    expect(clipOf(editor, sceneId, first.clipId).clip).toMatchObject({ inSec: 0, outSec: 4, gain: 1 });

    // Free space on the same track is reused; an overlap makes a second track.
    const later = unwrap(editor.execute("audio.addClip", { sceneId, assetId: slam, startFrame: 200 }));
    expect(later.trackId).toBe(first.trackId);
    const clash = unwrap(editor.execute("audio.addClip", { sceneId, assetId: slam, startFrame: 10 }));
    expect(clash.trackId).not.toBe(first.trackId);
    expect(scene().audioTracks[clash.trackId]!.name).toBe("Sound effects 2");

    const music = unwrap(
      editor.execute("audio.addClip", { sceneId, assetId: slam, startFrame: 0, role: "music" }),
    );
    expect(scene().audioTracks[music.trackId]!.role).toBe("music");
    expect(scene().audioTrackOrder).toHaveLength(3);

    // Undo removes the clip and the track it made, in one step.
    editor.undo();
    expect(scene().audioTrackOrder).toHaveLength(2);
  });

  it("refuses files that are not audio, unknown lengths and trims outside the file", () => {
    const { editor, sceneId } = makeEditor();
    const slam = addAudio(editor, 2);
    expect(editor.execute("audio.addClip", { sceneId, assetId: "asset_nope", startFrame: 0 }).ok).toBe(false);
    expect(editor.execute("audio.addClip", { sceneId, assetId: slam, startFrame: 0, outSec: 3 }).ok).toBe(
      false,
    );
    expect(
      editor.execute("audio.addClip", { sceneId, assetId: slam, startFrame: 0, inSec: 1, outSec: 1 }).ok,
    ).toBe(false);
    const { clipId } = unwrap(editor.execute("audio.addClip", { sceneId, assetId: slam, startFrame: 0 }));
    expect(editor.execute("audio.updateClip", { sceneId, clipId, outSec: 2.5 }).ok).toBe(false);
    expect(editor.execute("audio.updateClip", { sceneId, clipId, inSec: 2 }).ok).toBe(false);
  });

  it("moves, trims, fades and moves clips between tracks", () => {
    const { editor, sceneId } = makeEditor();
    const slam = addAudio(editor, 4);
    const { clipId, trackId } = unwrap(
      editor.execute("audio.addClip", { sceneId, assetId: slam, startFrame: 12 }),
    );
    unwrap(
      editor.execute("audio.updateClip", {
        sceneId,
        clipId,
        startFrame: 30,
        inSec: 0.5,
        outSec: 3,
        gain: 0.5,
        fadeInSec: 1,
        fadeOutSec: 1,
      }),
    );
    expect(clipOf(editor, sceneId, clipId).clip).toMatchObject({
      startFrame: 30,
      inSec: 0.5,
      outSec: 3,
      gain: 0.5,
      fadeInSec: 1,
      fadeOutSec: 1,
    });
    // Trimming shorter than the fades shrinks them to fit.
    unwrap(editor.execute("audio.updateClip", { sceneId, clipId, outSec: 1.5 }));
    expect(clipOf(editor, sceneId, clipId).clip).toMatchObject({ fadeInSec: 1, fadeOutSec: 0 });

    const other = unwrap(editor.execute("audio.addTrack", { sceneId, role: "music" })).trackId;
    unwrap(editor.execute("audio.updateClip", { sceneId, clipId, trackId: other }));
    expect(clipOf(editor, sceneId, clipId).track.id).toBe(other);
    expect(editor.document.scenes[sceneId]!.audioTracks[trackId]!.clips).toEqual({});
  });

  it("splits a clip at a frame inside it, and duplicates and deletes clips", () => {
    const { editor, sceneId } = makeEditor();
    const fps = editor.document.settings.fps;
    const slam = addAudio(editor, 4);
    const { clipId } = unwrap(editor.execute("audio.addClip", { sceneId, assetId: slam, startFrame: 24 }));
    unwrap(editor.execute("audio.updateClip", { sceneId, clipId, fadeInSec: 0.5, fadeOutSec: 0.5 }));
    expect(editor.execute("audio.splitClip", { sceneId, clipId, frame: 24 }).ok).toBe(false);
    expect(editor.execute("audio.splitClip", { sceneId, clipId, frame: 24 + 4 * fps }).ok).toBe(false);
    const right = unwrap(editor.execute("audio.splitClip", { sceneId, clipId, frame: 24 + fps })).clipId;
    expect(clipOf(editor, sceneId, clipId).clip).toMatchObject({
      inSec: 0,
      outSec: 1,
      fadeInSec: 0.5,
      fadeOutSec: 0,
    });
    expect(clipOf(editor, sceneId, right).clip).toMatchObject({
      startFrame: 24 + fps,
      inSec: 1,
      outSec: 4,
      fadeInSec: 0,
      fadeOutSec: 0.5,
    });

    const copy = unwrap(editor.execute("audio.duplicateClip", { sceneId, clipId: right })).clipId;
    expect(clipOf(editor, sceneId, copy).clip.startFrame).toBe(24 + fps + 3 * fps);
    expect(unwrap(editor.execute("audio.deleteClips", { sceneId, clipIds: [copy, right] })).deleted).toBe(2);
    expect(editor.execute("audio.deleteClips", { sceneId, clipIds: [copy] }).ok).toBe(false);
  });

  it("changes, reorders and deletes tracks; audio survives save and load", () => {
    const { editor, sceneId } = makeEditor();
    const slam = addAudio(editor);
    const a = unwrap(editor.execute("audio.addTrack", { sceneId, role: "dialogue" })).trackId;
    const b = unwrap(editor.execute("audio.addTrack", { sceneId, role: "music", name: "Theme" })).trackId;
    unwrap(editor.execute("audio.addClip", { sceneId, assetId: slam, startFrame: 0, trackId: b }));
    unwrap(editor.execute("audio.updateTrack", { sceneId, trackId: b, volume: 0.6, solo: true }));
    unwrap(editor.execute("audio.reorderTrack", { sceneId, trackId: b, toIndex: 0 }));
    expect(editor.document.scenes[sceneId]!.audioTrackOrder).toEqual([b, a]);

    const loaded = parseProject(serializeProject(editor.document));
    expect(loaded.ok).toBe(true);
    if (loaded.ok)
      expect(loaded.doc.scenes[sceneId]!.audioTracks[b]).toMatchObject({ volume: 0.6, solo: true });

    unwrap(editor.execute("audio.deleteTrack", { sceneId, trackId: b }));
    expect(editor.document.scenes[sceneId]!.audioTrackOrder).toEqual([a]);
    expect(editor.execute("asset.delete", { assetIds: [slam] }).ok).toBe(true);
  });

  it("keeps clips that are in use from losing their file", () => {
    const { editor, sceneId } = makeEditor();
    const slam = addAudio(editor);
    unwrap(editor.execute("audio.addClip", { sceneId, assetId: slam, startFrame: 0 }));
    expect(editor.execute("asset.delete", { assetIds: [slam] }).ok).toBe(false);
  });
});

describe("audio timing", () => {
  it("hears unmuted tracks, and only soloed ones when any is soloed", () => {
    const scene = {
      audioTracks: {
        a: { id: "a", muted: false, solo: false },
        b: { id: "b", muted: true, solo: false },
        c: { id: "c", muted: false, solo: false },
      },
    } as never;
    expect([...audibleTrackIds(scene)]).toEqual(["a", "c"]);
    const soloed = {
      audioTracks: {
        a: { id: "a", muted: false, solo: true },
        b: { id: "b", muted: false, solo: false },
        c: { id: "c", muted: true, solo: true },
      },
    } as never;
    expect([...audibleTrackIds(soloed)]).toEqual(["a"]);
  });

  it("fades in and out linearly", () => {
    const clip = { inSec: 1, outSec: 5, fadeInSec: 1, fadeOutSec: 2 };
    expect(fadeGainAt(clip, 0)).toBe(0);
    expect(fadeGainAt(clip, 0.5)).toBe(0.5);
    expect(fadeGainAt(clip, 1.5)).toBe(1);
    expect(fadeGainAt(clip, 3)).toBe(0.5);
    expect(fadeGainAt(clip, 4)).toBe(0);
    expect(clipLengthFrames(clip, 24)).toBe(96);
  });

  it("guesses a track kind from the file", () => {
    expect(guessAudioRole("Happy theme.mp3", 12)).toBe("music");
    expect(guessAudioRole("rain loop", 8)).toBe("music");
    expect(guessAudioRole("Forest ambience", 8)).toBe("ambient");
    expect(guessAudioRole("Narration 1", 8)).toBe("voiceover");
    expect(guessAudioRole("boy line 3", 2)).toBe("dialogue");
    expect(guessAudioRole("whoosh", 1)).toBe("sfx");
    expect(guessAudioRole("untitled", 95)).toBe("music");
  });

  it("lists the sounds to start from a frame, cut at the scene's end and across the story", () => {
    const { editor, sceneId } = makeEditor();
    const fps = editor.document.settings.fps;
    const slam = addAudio(editor, 4);
    unwrap(editor.execute("scene.update", { sceneId, durationFrames: 3 * fps }));
    const { clipId, trackId } = unwrap(
      editor.execute("audio.addClip", { sceneId, assetId: slam, startFrame: fps, inSec: 0.5 }),
    );
    unwrap(editor.execute("audio.updateTrack", { sceneId, trackId, volume: 0.5 }));
    unwrap(editor.execute("audio.updateClip", { sceneId, clipId, gain: 2, fadeInSec: 1 }));

    // From the start: the clip starts in a second and is cut at the scene's end (2 s later).
    const [cue] = sceneAudioCues(editor.document, sceneId, 0);
    expect(cue).toMatchObject({ when: 1, offset: 0.5, duration: 2, gain: 1, into: 0, length: 3.5 });
    // From the middle of the clip: it starts now, part way in.
    const [mid] = sceneAudioCues(editor.document, sceneId, 2 * fps);
    expect(mid).toMatchObject({ when: 0, offset: 1.5, duration: 1, into: 1 });
    // Past the scene's end nothing plays; a muted track is silent.
    expect(sceneAudioCues(editor.document, sceneId, 3 * fps)).toEqual([]);

    // The second scene's audio starts when it does in the story.
    const second = unwrap(editor.execute("scene.create", {})).sceneId;
    unwrap(editor.execute("audio.addClip", { sceneId: second, assetId: slam, startFrame: 0 }));
    const story = storyAudioCues(editor.document, fps);
    expect(story.map((c) => [c.sceneId, c.when])).toEqual([
      [sceneId, 0],
      [second, 2],
    ]);
    unwrap(editor.execute("audio.updateTrack", { sceneId, trackId: trackId, muted: true }));
    expect(sceneAudioCues(editor.document, sceneId, 0)).toEqual([]);
  });
});
