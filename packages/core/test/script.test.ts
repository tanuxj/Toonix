import { describe, expect, it } from "vitest";
import { formatScriptLine, parseScript, sceneNameFromHeading, type ScriptBlock } from "../src/index.js";
import { makeEditor, unwrap } from "./helpers.js";

const EXAMPLE = `Scene 1 — Bedroom

Action:
A boy sits on his bed looking at his phone.

Dialogue:
Boy: "I wonder if anyone replied."

Action:
His phone receives a notification. [2s]

Dialogue:
Boy (surprised): "Wait, what?"`;

const brief = (
  blocks: readonly {
    kind: string;
    text: string;
    speaker: string;
    direction: string;
    seconds: number | null;
  }[],
) => blocks.map((b) => [b.kind, b.speaker, b.text, b.direction, b.seconds]);

describe("script parsing", () => {
  it("reads the brief's example: heading, actions, dialogue, direction and timing", () => {
    expect(brief(parseScript(EXAMPLE))).toEqual([
      ["heading", "", "Scene 1 — Bedroom", "", null],
      ["action", "", "A boy sits on his bed looking at his phone.", "", null],
      ["dialogue", "Boy", "I wonder if anyone replied.", "", null],
      ["action", "", "His phone receives a notification.", "", 2],
      ["dialogue", "Boy", "Wait, what?", "surprised", null],
    ]);
  });

  it("reads free writing as action, and screenplay-style headings and parentheticals", () => {
    const lines = parseScript(
      [
        "It was raining.",
        "INT. KITCHEN - NIGHT",
        "MOM",
        "(whispering)",
        "Mom: Go to bed. [0:03]",
        "Narrator: She never slept.",
        "// check the lighting",
        "# The end",
        "Later that day. Everyone left: quietly.",
      ].join("\n"),
    );
    expect(brief(lines)).toEqual([
      ["action", "", "It was raining.", "", null],
      ["heading", "", "INT. KITCHEN - NIGHT", "", null],
      ["action", "", "MOM", "", null],
      ["dialogue", "Mom", "Go to bed.", "whispering", 3],
      ["narration", "Narrator", "She never slept.", "", null],
      ["note", "", "check the lighting", "", null],
      ["heading", "", "The end", "", null],
      ["action", "", "Later that day. Everyone left: quietly.", "", null],
    ]);
  });

  it("continues dialogue in a Dialogue section and guards names in an Action section", () => {
    const lines = parseScript(
      "Dialogue:\nBoy: Hi.\nAnyone there?\nAction:\nSuddenly: a bang.\nBoy: Who's there?",
    );
    expect(brief(lines)).toEqual([
      ["dialogue", "Boy", "Hi.", "", null],
      ["dialogue", "Boy", "Anyone there?", "", null],
      ["action", "", "Suddenly: a bang.", "", null],
      ["dialogue", "Boy", "Who's there?", "", null],
    ]);
  });

  it("names scenes from headings", () => {
    expect(sceneNameFromHeading("Scene 1 — Bedroom")).toBe("Bedroom");
    expect(sceneNameFromHeading("INT. KITCHEN - NIGHT")).toBe("Kitchen - Night");
    expect(sceneNameFromHeading("# Park")).toBe("Park");
  });

  it("writes lines that read back as the same block", () => {
    const cases: Pick<ScriptBlock, "kind" | "text" | "speaker" | "direction" | "seconds">[] = [
      { kind: "dialogue", text: "Hello: there", speaker: "Dr. Lee", direction: "softly", seconds: 1.5 },
      { kind: "action", text: "Note: the door opens", speaker: "", direction: "", seconds: null },
      { kind: "heading", text: "Garden", speaker: "", direction: "", seconds: null },
      { kind: "narration", text: "Years passed.", speaker: "Narrator", direction: "", seconds: 4 },
      { kind: "note", text: "fix later", speaker: "", direction: "", seconds: null },
    ];
    for (const block of cases) {
      const [read] = parseScript(formatScriptLine(block), ["Dr. Lee"]);
      expect(read).toMatchObject({
        kind: block.kind,
        text: block.text,
        direction: block.direction,
        seconds: block.seconds,
      });
    }
  });
});

describe("script commands", () => {
  function setup() {
    const { editor, sceneId } = makeEditor();
    const boy = unwrap(editor.execute("character.create", { name: "Boy" })).characterId;
    return { editor, sceneId, boy };
  }

  it("keeps line IDs, characters and scenes across edits, and assigns speakers to characters", () => {
    const { editor, boy } = setup();
    unwrap(editor.execute("script.setText", { text: EXAMPLE }));
    const first = editor.document.script.blocks;
    expect(first).toHaveLength(5);
    // "Boy" matches the library character by name.
    expect(first[2]).toMatchObject({ kind: "dialogue", characterId: boy });
    // Make the heading's scene, then reword a line and add one: links and IDs survive.
    const { sceneIds } = unwrap(editor.execute("script.createScenes", {}));
    expect(sceneIds).toHaveLength(1);
    const scene = editor.document.scenes[sceneIds[0]!]!;
    expect(scene.name).toBe("Bedroom");
    expect(editor.document.sceneOrder.at(-1)).toBe(scene.id);
    expect(editor.document.script.blocks.every((b) => b.sceneId === scene.id)).toBe(true);
    const edited = EXAMPLE.replace("I wonder if anyone replied.", "Did anyone reply?").replace(
      "Action:\nA boy",
      "Action:\nIt is late.\nA boy",
    );
    unwrap(editor.execute("script.setText", { text: edited }));
    const second = editor.document.script.blocks;
    expect(second).toHaveLength(6);
    expect(second[3]).toMatchObject({
      id: first[2]!.id,
      text: "Did anyone reply?",
      characterId: boy,
      sceneId: scene.id,
    });
    expect(second[2]!.id).toBe(first[1]!.id);
    expect(second[1]).toMatchObject({ text: "It is late.", sceneId: scene.id });
    expect(new Set(second.map((b) => b.id)).size).toBe(6);
    // Undo restores the text and lines.
    editor.undo();
    expect(editor.document.script.blocks.map((b) => b.id)).toEqual(first.map((b) => b.id));
  });

  it("edits one line through the text, keeping its identity", () => {
    const { editor } = setup();
    unwrap(editor.execute("script.setText", { text: EXAMPLE }));
    const line = editor.document.script.blocks[4]!;
    unwrap(editor.execute("script.updateLine", { blockId: line.id, direction: "shouting", seconds: 2 }));
    expect(editor.document.script.source.split("\n").at(-1)).toBe("Boy (shouting): Wait, what? [2s]");
    expect(editor.document.script.blocks[4]).toMatchObject({
      id: line.id,
      direction: "shouting",
      seconds: 2,
    });
    unwrap(editor.execute("script.updateLine", { blockId: line.id, kind: "narration" }));
    expect(editor.document.script.blocks[4]).toMatchObject({ id: line.id, kind: "narration" });
  });

  it("assigns a speaker to a character and links lines to scenes", () => {
    const { editor, sceneId } = setup();
    const kid = unwrap(editor.execute("character.create", { name: "Kid" })).characterId;
    unwrap(editor.execute("script.setText", { text: EXAMPLE }));
    expect(
      unwrap(editor.execute("script.assignCharacter", { speaker: "boy", characterId: kid })).assigned,
    ).toBe(2);
    expect(editor.document.script.blocks.filter((b) => b.characterId === kid)).toHaveLength(2);
    const heading = editor.document.script.blocks[0]!;
    unwrap(editor.execute("script.linkScene", { blockId: heading.id, sceneId }));
    expect(editor.document.script.blocks.every((b) => b.sceneId === sceneId)).toBe(true);
    // Deleting the character or scene unlinks rather than breaking the script.
    unwrap(editor.execute("character.delete", { characterId: kid }));
    expect(editor.document.script.blocks.some((b) => b.characterId === kid)).toBe(false);
  });

  it("duplicates a scene with fresh IDs and edits transition, camera and notes", () => {
    const { editor, sceneId } = setup();
    const rect = unwrap(
      editor.execute("node.create", {
        sceneId,
        transform: { x: 5, y: 5 },
        shape: { type: "rect", width: 10, height: 10 },
      }),
    ).nodeId;
    unwrap(editor.execute("keyframe.set", { sceneId, nodeId: rect, property: "x", frame: 4, value: 50 }));
    unwrap(
      editor.execute("scene.update", {
        sceneId,
        transitionIn: { kind: "fade", durationFrames: 12 },
        camera: { zoom: 2 },
        notes: "Morning light",
      }),
    );
    const { sceneId: copyId } = unwrap(editor.execute("scene.duplicate", { sceneId }));
    const doc = editor.document;
    const copy = doc.scenes[copyId]!;
    expect(doc.sceneOrder.indexOf(copyId)).toBe(doc.sceneOrder.indexOf(sceneId) + 1);
    expect(copy.name).toBe(`${doc.scenes[sceneId]!.name} copy`);
    expect(copy).toMatchObject({
      transitionIn: { kind: "fade", durationFrames: 12 },
      notes: "Morning light",
    });
    expect(copy.camera.zoom).toBe(2);
    const [copiedNode] = copy.rootIds;
    expect(copiedNode).not.toBe(rect);
    const track = Object.values(copy.tracks)[0]!;
    expect(track.target).toEqual({ kind: "node", nodeId: copiedNode });
    expect(Object.keys(doc.scenes[sceneId]!.tracks)).not.toContain(track.id);
    // A cut has no length.
    unwrap(editor.execute("scene.update", { sceneId, transitionIn: { kind: "cut", durationFrames: 12 } }));
    expect(editor.document.scenes[sceneId]!.transitionIn).toEqual({ kind: "cut", durationFrames: 0 });
  });
});
