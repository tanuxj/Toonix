import { describe, expect, it } from "vitest";
import {
  CURRENT_SCHEMA_VERSION,
  DEFAULT_SPEECH_SETTINGS,
  LINE_GAP_FRAMES,
  clipLengthFrames,
  parseProject,
  serializeProject,
  type AssetId,
} from "../src/index.js";
import { makeEditor, unwrap } from "./helpers.js";

type Editor = ReturnType<typeof makeEditor>["editor"];

let seq = 0;
function addTake(editor: Editor, seconds: number, blockId: string | null = null): AssetId {
  const sha = (seq++).toString(16).padStart(64, "0");
  return unwrap(
    editor.execute("asset.add", {
      assets: [
        {
          kind: "audio",
          name: `Take ${String(seq)}`,
          file: `assets/audio/${sha.slice(0, 24)}.mp3`,
          mime: "audio/mpeg",
          bytes: 100,
          sha256: sha,
          width: null,
          height: null,
          durationSec: seconds,
          folder: "Voices",
          generated: {
            provider: "elevenlabs",
            voiceId: "voice123",
            voiceName: "Rachel",
            text: "Hello",
            scriptBlockId: blockId as never,
            settings: DEFAULT_SPEECH_SETTINGS,
            createdAt: "2026-12-19T10:00:00.000Z",
          },
        },
      ],
    }),
  ).assets[0]!.assetId;
}

const SCRIPT = `Scene 1 — Bedroom
Boy: I wonder if anyone replied.
A phone buzzes.
Boy (surprised): Wait, what?
Narrator: He never checked again.`;

function storyWithScenes(editor: Editor) {
  unwrap(editor.execute("script.setText", { text: SCRIPT }));
  unwrap(editor.execute("script.createScenes", {}));
  const boy = unwrap(editor.execute("character.create", { name: "Boy" })).characterId;
  unwrap(editor.execute("script.assignCharacter", { speaker: "Boy", characterId: boy }));
  const blocks = editor.document.script.blocks;
  return { boy, blocks, sceneId: blocks[0]!.sceneId! };
}

describe("voices", () => {
  it("upgrades version 3 files: speech settings on voices, no generated audio yet", () => {
    const { editor } = makeEditor();
    const boy = unwrap(editor.execute("character.create", { name: "Boy" })).characterId;
    addTake(editor, 1);
    type Raw = Record<string, unknown> & {
      characters: Record<string, Record<string, unknown>>;
      assets: Record<string, Record<string, unknown>>;
    };
    const raw = JSON.parse(serializeProject(editor.document)) as Raw;
    raw.schemaVersion = 3;
    raw.characters[boy]!.voice = { provider: "elevenlabs", voiceId: "v1", voiceName: "Adam" };
    raw.narratorVoice = { provider: "elevenlabs", voiceId: "v2", voiceName: "Bella" };
    for (const asset of Object.values(raw.assets)) delete asset.generated;
    const loaded = parseProject(JSON.stringify(raw));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.doc.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(loaded.doc.characters[boy]!.voice?.settings).toEqual(DEFAULT_SPEECH_SETTINGS);
    expect(loaded.doc.narratorVoice?.settings).toEqual(DEFAULT_SPEECH_SETTINGS);
    expect(Object.values(loaded.doc.assets).every((a) => a.generated === null)).toBe(true);
  });

  it("assigns voices to characters and the narrator, keeping settings when the voice changes", () => {
    const { editor } = makeEditor();
    const boy = unwrap(editor.execute("character.create", { name: "Boy" })).characterId;
    unwrap(
      editor.execute("voice.assign", {
        target: boy,
        voice: { provider: "elevenlabs", voiceId: "v1", voiceName: "Adam" },
      }),
    );
    expect(editor.document.characters[boy]!.voice).toMatchObject({
      voiceId: "v1",
      settings: DEFAULT_SPEECH_SETTINGS,
    });
    unwrap(editor.execute("voice.updateSettings", { target: boy, settings: { stability: 0.2, speed: 1.1 } }));
    unwrap(
      editor.execute("voice.assign", {
        target: boy,
        voice: { provider: "elevenlabs", voiceId: "v9", voiceName: "Josh" },
      }),
    );
    expect(editor.document.characters[boy]!.voice).toMatchObject({
      voiceId: "v9",
      settings: { stability: 0.2, speed: 1.1, similarity: 0.75 },
    });
    expect(editor.execute("voice.updateSettings", { target: boy, settings: { speed: 2 } }).ok).toBe(false);
    expect(editor.execute("voice.updateSettings", { target: boy, settings: { modelId: "../x" } }).ok).toBe(
      false,
    );

    expect(editor.execute("voice.updateSettings", { target: "narrator", settings: { speed: 1 } }).ok).toBe(
      false,
    );
    unwrap(
      editor.execute("voice.assign", {
        target: "narrator",
        voice: { provider: "elevenlabs", voiceId: "v2", voiceName: "Bella" },
      }),
    );
    expect(editor.document.narratorVoice?.voiceName).toBe("Bella");
    unwrap(editor.execute("voice.assign", { target: boy, voice: null }));
    expect(editor.document.characters[boy]!.voice).toBeNull();
    expect(
      editor.execute("voice.assign", {
        target: "chr_nope",
        voice: null,
      }).ok,
    ).toBe(false);
  });

  it("records where generated audio came from, and keeps it through save and load", () => {
    const { editor } = makeEditor();
    const take = addTake(editor, 1.5, null);
    expect(editor.document.assets[take]).toMatchObject({
      folder: "Voices",
      generated: { voiceName: "Rachel", text: "Hello" },
    });
    const loaded = parseProject(serializeProject(editor.document));
    expect(loaded.ok && loaded.doc.assets[take]?.generated?.voiceId).toBe("voice123");
  });

  it("puts spoken lines on the speaker's track in script order, replacing a take in place", () => {
    const { editor } = makeEditor();
    const fps = editor.document.settings.fps;
    const { blocks, sceneId } = storyWithScenes(editor);
    const [, first, action, second, narration] = blocks;
    unwrap(editor.execute("scene.update", { sceneId, durationFrames: 24 }));

    const a = addTake(editor, 2, first!.id);
    const placedA = unwrap(editor.execute("voice.placeLine", { blockId: first!.id, assetId: a }));
    const scene = () => editor.document.scenes[sceneId]!;
    const track = scene().audioTracks[placedA.trackId]!;
    expect(track).toMatchObject({ name: "Boy", role: "dialogue" });
    expect(track.clips[placedA.clipId]).toMatchObject({ startFrame: 0, outSec: 2, scriptBlockId: first!.id });
    // The scene grew to fit the line.
    expect(scene().durationFrames).toBe(2 * fps + LINE_GAP_FRAMES);

    const b = addTake(editor, 1, second!.id);
    const placedB = unwrap(editor.execute("voice.placeLine", { blockId: second!.id, assetId: b }));
    expect(placedB.trackId).toBe(placedA.trackId);
    expect(scene().audioTracks[placedB.trackId]!.clips[placedB.clipId]!.startFrame).toBe(
      2 * fps + LINE_GAP_FRAMES,
    );

    const n = addTake(editor, 1, narration!.id);
    const placedN = unwrap(editor.execute("voice.placeLine", { blockId: narration!.id, assetId: n }));
    expect(scene().audioTracks[placedN.trackId]).toMatchObject({ name: "Narrator", role: "voiceover" });

    // Regenerating the first line replaces its take where it was.
    unwrap(
      editor.execute("audio.updateClip", { sceneId, clipId: placedA.clipId, startFrame: 5, fadeInSec: 0.5 }),
    );
    const again = addTake(editor, 1.25, first!.id);
    const replaced = unwrap(editor.execute("voice.placeLine", { blockId: first!.id, assetId: again }));
    expect(replaced.clipId).toBe(placedA.clipId);
    const clip = scene().audioTracks[replaced.trackId]!.clips[replaced.clipId]!;
    expect(clip).toMatchObject({ assetId: again, startFrame: 5, inSec: 0, outSec: 1.25, fadeInSec: 0 });
    expect(clipLengthFrames(clip, fps)).toBe(30);

    expect(editor.execute("voice.placeLine", { blockId: action!.id, assetId: a }).ok).toBe(false);
  });

  it("refuses lines that are not in a scene", () => {
    const { editor } = makeEditor();
    unwrap(editor.execute("script.setText", { text: "Boy: Hello there." }));
    const line = editor.document.script.blocks[0]!;
    const take = addTake(editor, 1, line.id);
    const result = editor.execute("voice.placeLine", { blockId: line.id, assetId: take });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/not in a scene/);
  });
});
