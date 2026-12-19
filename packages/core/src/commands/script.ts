import { z } from "zod";
import type { Draft } from "immer";
import { createScene } from "../factories.js";
import {
  CharacterId,
  SceneId,
  ScriptBlockId,
  type ProjectDocument,
  type SceneId as SceneIdType,
  type ScriptBlock,
  type ScriptBlockId as ScriptBlockIdType,
} from "../schema.js";
import {
  MAX_SCRIPT_LENGTH,
  estimateSeconds,
  formatScriptLine,
  mergeBlocks,
  parseScript,
  sceneNameFromHeading,
  scriptSpeakers,
} from "../script.js";
import type { IdFactory } from "../ids.js";
import { CommandError, defineCommand } from "./types.js";

const knownSpeakers = (doc: Draft<ProjectDocument>) => scriptSpeakers(doc);

/** Re-reads the script text into blocks, keeping IDs, characters and scenes of unchanged lines. */
function rebuild(doc: Draft<ProjectDocument>, ids: IdFactory, source: string): ScriptBlock[] {
  const parsed = parseScript(source, knownSpeakers(doc));
  const blocks = mergeBlocks(doc.script.blocks, parsed, {
    characters: doc.characters,
    scenes: doc.scenes,
    newId: () => ids.next("scriptBlock") as ScriptBlockIdType,
  });
  doc.script.source = source;
  doc.script.blocks = blocks;
  // Spoken audio of a line that is gone is kept, just no longer linked.
  const alive = new Set<string>(blocks.map((b) => b.id));
  for (const scene of Object.values(doc.scenes)) {
    for (const track of Object.values(scene.audioTracks)) {
      for (const clip of Object.values(track.clips)) {
        if (clip.scriptBlockId && !alive.has(clip.scriptBlockId)) clip.scriptBlockId = null;
      }
    }
  }
  return blocks;
}

function requireBlock(doc: Draft<ProjectDocument>, blockId: ScriptBlockIdType): number {
  const index = doc.script.blocks.findIndex((b) => b.id === blockId);
  if (index < 0) throw new CommandError("not_found", `Script line ${blockId} does not exist.`);
  return index;
}

export const setScriptSource = defineCommand({
  name: "script.setText",
  title: "Edit script",
  description:
    "Replaces the story script text. Toonix reads scene headings (Scene 1 — Bedroom, INT. KITCHEN), Action:/Dialogue:/Narration: sections, `Name (direction): line` dialogue, // notes and [3s] timings; anything else is action. Unchanged lines keep their links to characters and scenes.",
  destructive: false,
  payload: z.object({ text: z.string().max(MAX_SCRIPT_LENGTH) }).strict(),
  run({ doc, ids }, { text }) {
    if (text === doc.script.source) return { blocks: doc.script.blocks.length };
    return { blocks: rebuild(doc, ids, text).length };
  },
});

export const updateScriptBlock = defineCommand({
  name: "script.updateLine",
  title: "Edit script line",
  description:
    "Changes one script line: its kind (heading, action, dialogue, narration, note), text, speaker, delivery direction or timing in seconds. The script text is rewritten to match.",
  destructive: false,
  payload: z
    .object({
      blockId: ScriptBlockId,
      kind: z.enum(["heading", "action", "dialogue", "narration", "note"]).optional(),
      text: z.string().min(1).max(20_000).optional(),
      speaker: z.string().min(1).max(120).optional(),
      direction: z.string().max(500).optional(),
      seconds: z.number().min(0).max(3600).nullable().optional(),
    })
    .strict(),
  run({ doc, ids }, { blockId, ...change }) {
    const index = requireBlock(doc, blockId);
    const block = doc.script.blocks[index] as ScriptBlock;
    const parsed = parseScript(doc.script.source, knownSpeakers(doc));
    const line = parsed[index];
    if (parsed.length !== doc.script.blocks.length || !line) {
      throw new CommandError(
        "not_allowed",
        "The script text and its lines are out of step; edit the text instead.",
      );
    }
    const next = { ...block, ...change };
    if (next.kind === "dialogue" && !next.speaker.trim()) next.speaker = "Someone";
    const formatted = formatScriptLine(next);
    if (/[\r\n]/.test(next.text))
      throw new CommandError("invalid_payload", "A script line is one line of text.");
    const lines = doc.script.source.split(/\r?\n/);
    lines[line.line] = formatted;
    const characterId = block.characterId;
    const blocks = rebuild(doc, ids, lines.join("\n"));
    // The edited line keeps its identity (and so its audio and scene links).
    const edited = blocks[index];
    if (edited && blocks.length === parsed.length) {
      const clash = blocks.findIndex((b, i) => i !== index && b.id === blockId);
      if (clash >= 0) (blocks[clash] as ScriptBlock).id = edited.id;
      edited.id = blockId;
      if (
        edited.kind === "dialogue" &&
        change.speaker === undefined &&
        characterId &&
        doc.characters[characterId]
      ) {
        edited.characterId = characterId;
      }
    }
  },
});

export const assignScriptCharacter = defineCommand({
  name: "script.assignCharacter",
  title: "Assign character",
  description:
    "Chooses the library character who speaks dialogue: every line of a speaker (by the name written in the script), or the given lines. Null clears the assignment.",
  destructive: false,
  payload: z
    .object({
      characterId: CharacterId.nullable(),
      speaker: z.string().min(1).max(120).optional(),
      blockIds: z.array(ScriptBlockId).min(1).max(10_000).optional(),
    })
    .strict()
    .refine((p) => p.speaker !== undefined || p.blockIds !== undefined, "Give a speaker or lines."),
  run({ doc }, { characterId, speaker, blockIds }) {
    if (characterId && !doc.characters[characterId]) {
      throw new CommandError("not_found", `Character ${characterId} does not exist.`);
    }
    const ids = blockIds ? new Set<string>(blockIds) : null;
    const name = speaker?.trim().toLowerCase();
    let assigned = 0;
    for (const block of doc.script.blocks) {
      if (block.kind !== "dialogue") continue;
      if (ids ? !ids.has(block.id) : block.speaker.trim().toLowerCase() !== name) continue;
      block.characterId = characterId;
      assigned++;
    }
    if (assigned === 0) throw new CommandError("not_found", "No dialogue matches.");
    return { assigned };
  },
});

function linkFrom(doc: Draft<ProjectDocument>, index: number, sceneId: SceneIdType | null): void {
  const blocks = doc.script.blocks;
  const first = blocks[index];
  if (!first) return;
  first.sceneId = sceneId;
  if (first.kind !== "heading") return;
  for (let i = index + 1; i < blocks.length; i++) {
    const block = blocks[i] as Draft<ScriptBlock>;
    if (block.kind === "heading") break;
    block.sceneId = sceneId;
  }
}

export const linkScriptScene = defineCommand({
  name: "script.linkScene",
  title: "Link scene",
  description:
    "Links a script line to a scene; a heading links itself and every line under it. Null unlinks.",
  destructive: false,
  payload: z.object({ blockId: ScriptBlockId, sceneId: SceneId.nullable() }).strict(),
  run({ doc }, { blockId, sceneId }) {
    if (sceneId && !doc.scenes[sceneId])
      throw new CommandError("not_found", `Scene ${sceneId} does not exist.`);
    linkFrom(doc, requireBlock(doc, blockId), sceneId);
  },
});

export const createScenesFromScript = defineCommand({
  name: "script.createScenes",
  title: "Make scenes from script",
  description:
    "Makes a scene for every scene heading in the script that has none, named after the heading and as long as its lines (given timings, or reading time), in script order, and links the lines to it. Returns the new scenes.",
  destructive: false,
  payload: z.object({}).strict(),
  run({ doc, ids }) {
    const blocks = doc.script.blocks;
    const created: SceneIdType[] = [];
    const taken = new Set(Object.values(doc.scenes).map((s) => s.name.toLowerCase()));
    // New scenes go after the scene of the nearest linked heading above them.
    let after: SceneIdType | null = null;
    for (const [index, block] of blocks.entries()) {
      if (block.kind !== "heading") continue;
      if (block.sceneId && doc.scenes[block.sceneId]) {
        after = block.sceneId;
        continue;
      }
      let end = index + 1;
      while (end < blocks.length && blocks[end]?.kind !== "heading") end++;
      const seconds = estimateSeconds(blocks.slice(index + 1, end));
      const base = sceneNameFromHeading(block.text);
      let name = base;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${String(n)}`;
      taken.add(name.toLowerCase());
      const scene = createScene({
        ids,
        name: name.slice(0, 120),
        settings: doc.settings,
        durationFrames: Math.min(
          100_000,
          Math.max(doc.settings.fps, Math.round(Math.max(1, seconds) * doc.settings.fps)),
        ),
      });
      doc.scenes[scene.id] = scene;
      const at = after ? doc.sceneOrder.indexOf(after) + 1 : doc.sceneOrder.length;
      doc.sceneOrder.splice(at, 0, scene.id);
      linkFrom(doc, index, scene.id);
      after = scene.id;
      created.push(scene.id);
    }
    return { sceneIds: created };
  },
});
