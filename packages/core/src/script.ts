/**
 * The story script. Writers type plain text; Toonix reads it line by line into blocks:
 *
 * - Scene headings: "Scene 1 — Bedroom", "INT. KITCHEN - NIGHT", "# Bedroom".
 * - Section labels on their own line ("Action:", "Dialogue:", "Narration:", "Notes:") set how the
 *   lines after them are read; a label followed by text ("Action: He waves.") is just that one line.
 * - Dialogue: `Name: line`, `Name (whispering): line`, quotes optional. A "(direction)" line on its own
 *   applies to the next line of dialogue. Narrator, Narration, V.O. and Voiceover speak narration.
 * - Notes: lines starting with "//".
 * - Timing anywhere in a line: "[3s]", "[2.5 sec]", "[0:04]", "(3 seconds)".
 * - Anything else is action, so free writing works without any format.
 *
 * The text (`script.source`) is what the writer edits. Blocks are always derived from it; `mergeBlocks`
 * keeps each block's ID, assigned character and scene across edits, so links to audio clips and
 * scenes survive rewording.
 */
import type { Character, CharacterId, Scene, SceneId, ScriptBlock, ScriptBlockId } from "./schema.js";

export type ScriptKind = ScriptBlock["kind"];

export interface ParsedLine {
  kind: ScriptKind;
  text: string;
  speaker: string;
  direction: string;
  seconds: number | null;
  /** 0-based line in the source. */
  line: number;
}

export const MAX_SCRIPT_LENGTH = 500_000;
export const MAX_SCRIPT_BLOCKS = 10_000;

const LABELS: Record<string, Exclude<ScriptKind, "heading">> = {
  action: "action",
  actions: "action",
  dialogue: "dialogue",
  dialog: "dialogue",
  narration: "narration",
  narrator: "narration",
  note: "note",
  notes: "note",
};

const NARRATORS = new Set(["narrator", "narration", "voiceover", "voice-over", "voice over", "v.o.", "vo"]);

const HEADING_MARK = /^#{1,6}\s*(.+)$/;
const HEADING_SCENE = /^(?:scene|sc\.?)\s*\d+[a-z]?\b/i;
const HEADING_SLUG = /^(?:int|ext|int\.?\s*\/\s*ext|i\/e)\.?\s+\S/i;
const LABEL_LINE = /^([a-z]+)\s*:\s*(.*)$/i;
const SPEAKER_LINE = /^([^\s:()"“”'[][^:()"“”[]{0,39}?)\s*(?:\(([^)]{1,120})\))?\s*:\s*(.+)$/;
const DIRECTION_ONLY = /^\(([^)]{1,120})\)$/;
const LEADING_DIRECTION = /^\(([^)]{1,120})\)\s*(.+)$/;
const TIMINGS: readonly RegExp[] = [
  /\[\s*(\d{1,2}):(\d{2})\s*\]/,
  /\[\s*(\d+(?:\.\d+)?)\s*(?:s|secs?|seconds?)?\s*\]/i,
  /\(\s*(\d+(?:\.\d+)?)\s*(?:s|secs?|seconds?)\s*\)/i,
];

function takeTiming(text: string): { text: string; seconds: number | null } {
  for (const [i, re] of TIMINGS.entries()) {
    const m = re.exec(text);
    if (!m) continue;
    const seconds = i === 0 ? Number(m[1]) * 60 + Number(m[2]) : Number(m[1]);
    if (!Number.isFinite(seconds) || seconds > 3600) continue;
    const rest = (text.slice(0, m.index) + text.slice(m.index + m[0].length)).replace(/\s{2,}/g, " ").trim();
    return { text: rest, seconds };
  }
  return { text, seconds: null };
}

function unquote(text: string): string {
  const m = /^["“'](.*)["”']$/.exec(text.trim());
  return (m ? (m[1] ?? "") : text).trim();
}

function plausibleName(name: string): boolean {
  const words = name.trim().split(/\s+/);
  if (words.length > 4 || !/^\p{L}/u.test(name)) return false;
  // "Later that day." is a sentence, not a name; "V.O." and "Dr. Lee" are fine.
  return !/[.!?]$/.test(name) || /^(?:[A-Z]\.)+$|^(?:mr|mrs|ms|dr)\.\s/i.test(name);
}

const isAllCaps = (name: string) => /\p{L}/u.test(name) && name === name.toUpperCase();

/** A scene name from a heading: "Scene 1 — Bedroom" → "Bedroom", "INT. KITCHEN - NIGHT" → "Kitchen - Night". */
export function sceneNameFromHeading(heading: string): string {
  let name = heading.trim();
  const marked = HEADING_MARK.exec(name);
  if (marked) name = (marked[1] ?? "").trim();
  name = name.replace(/^(?:scene|sc\.?)\s*\d+[a-z]?\s*(?:[—–:.-]\s*)?/i, "");
  name = name.replace(/^(?:int\.?\s*\/\s*ext|int|ext|i\/e)\.?\s+/i, "");
  name = name.trim();
  if (isAllCaps(name))
    name = name
      .toLowerCase()
      .replace(/(^|[\s\-/(])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());
  return name.slice(0, 120) || heading.trim().slice(0, 120);
}

/** Reads script text into blocks (without IDs or links). */
export function parseScript(source: string, knownSpeakers: readonly string[] = []): ParsedLine[] {
  const known = new Set(knownSpeakers.map((s) => s.trim().toLowerCase()));
  const out: ParsedLine[] = [];
  let mode: Exclude<ScriptKind, "heading"> | null = null;
  let lastSpeaker = "";
  let pendingDirection = "";
  const lines = source.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line) continue;
    const push = (kind: ScriptKind, text: string, speaker = "", direction = "") => {
      const timed = takeTiming(text);
      const lead = kind === "dialogue" || kind === "narration" ? LEADING_DIRECTION.exec(timed.text) : null;
      const body = lead ? (lead[2] ?? "") : timed.text;
      const dir =
        direction ||
        (lead ? (lead[1] ?? "") : "") ||
        (kind === "dialogue" || kind === "narration" ? pendingDirection : "");
      if (kind === "dialogue" || kind === "narration") pendingDirection = "";
      out.push({
        kind,
        text: kind === "dialogue" || kind === "narration" ? unquote(body) : body,
        speaker,
        direction: dir.trim(),
        seconds: timed.seconds,
        line: index,
      });
    };

    if (line.startsWith("//")) {
      push("note", line.slice(2).trim());
      continue;
    }
    const marked = HEADING_MARK.exec(line);
    if (marked || HEADING_SCENE.test(line) || HEADING_SLUG.test(line)) {
      push("heading", marked ? (marked[1] ?? "").trim() : line);
      mode = null;
      lastSpeaker = "";
      continue;
    }
    const label = LABEL_LINE.exec(line);
    const labelKind = label ? LABELS[(label[1] ?? "").toLowerCase()] : undefined;
    if (label && labelKind) {
      const rest = (label[2] ?? "").trim();
      if (!rest) {
        // A label on its own sets how the following lines are read.
        mode = labelKind;
        continue;
      }
      if (labelKind === "dialogue") {
        // "Dialogue: Boy: hi" is a line of dialogue.
        const inner = SPEAKER_LINE.exec(rest);
        if (inner && plausibleName(inner[1] ?? "")) {
          lastSpeaker = (inner[1] ?? "").trim();
          push("dialogue", inner[3] ?? "", lastSpeaker, inner[2] ?? "");
          continue;
        }
      }
      push(labelKind, rest, labelKind === "narration" ? "Narrator" : "");
      continue;
    }
    const direction = DIRECTION_ONLY.exec(line);
    if (direction && mode !== "action") {
      pendingDirection = (direction[1] ?? "").trim();
      continue;
    }
    const speaker = SPEAKER_LINE.exec(line);
    if (speaker) {
      const name = (speaker[1] ?? "").trim();
      const lower = name.toLowerCase();
      // In an "Action:" section only names already known (or in capitals) start dialogue.
      const accepted =
        plausibleName(name) &&
        (mode !== "action" || known.has(lower) || isAllCaps(name) || NARRATORS.has(lower));
      if (accepted) {
        if (NARRATORS.has(lower)) {
          push("narration", speaker[3] ?? "", name, speaker[2] ?? "");
        } else {
          lastSpeaker = name;
          known.add(lower);
          push("dialogue", speaker[3] ?? "", name, speaker[2] ?? "");
        }
        continue;
      }
    }
    if (mode === "dialogue" && lastSpeaker) push("dialogue", line, lastSpeaker);
    else if (mode === "narration") push("narration", line, "Narrator");
    else if (mode === "note") push("note", line);
    else push("action", line);
    if (out.length >= MAX_SCRIPT_BLOCKS) break;
  }
  return out;
}

/** Names that start dialogue even inside an "Action:" section: library characters and known speakers. */
export function scriptSpeakers(doc: {
  characters: Readonly<Record<CharacterId, Character>>;
  script: { blocks: readonly ScriptBlock[] };
}): string[] {
  return [
    ...Object.values(doc.characters).map((c) => c.name),
    ...doc.script.blocks.filter((b) => b.kind === "dialogue").map((b) => b.speaker),
  ];
}

/** The script's lines as the editor reads them; `lines[i]` is the source line of `script.blocks[i]`. */
export function scriptLines(doc: {
  characters: Readonly<Record<CharacterId, Character>>;
  script: { source: string; blocks: readonly ScriptBlock[] };
}): ParsedLine[] {
  return parseScript(doc.script.source, scriptSpeakers(doc));
}

/** One block written back as a script line that reads back as the same block. */
export function formatScriptLine(
  block: Pick<ScriptBlock, "kind" | "text" | "speaker" | "direction" | "seconds">,
): string {
  const text = block.text.replace(/\s*\n\s*/g, " ").trim();
  const timing = block.seconds !== null ? ` [${String(Math.round(block.seconds * 100) / 100)}s]` : "";
  const dir = block.direction.trim() ? ` (${block.direction.trim()})` : "";
  switch (block.kind) {
    case "heading": {
      const line = text || "Scene";
      return HEADING_SCENE.test(line) || HEADING_SLUG.test(line) ? line : `# ${line}`;
    }
    case "dialogue":
      return `${block.speaker.trim() || "Someone"}${dir}: ${text}${timing}`;
    case "narration":
      return `Narrator${dir}: ${text}${timing}`;
    case "note":
      return `// ${text}`;
    case "action": {
      const line = `${text}${timing}`;
      const reread = parseScript(line);
      return reread.length === 1 && reread[0]?.kind === "action" ? line : `Action: ${line}`;
    }
  }
}

/** Writes blocks out as script text (for documents whose blocks were made without text). */
export function formatScript(blocks: readonly ScriptBlock[]): string {
  const lines: string[] = [];
  for (const block of blocks) {
    if (block.kind === "heading" && lines.length > 0) lines.push("");
    lines.push(formatScriptLine(block));
  }
  return lines.join("\n");
}

const keyOf = (b: { kind: string; speaker: string; text: string }) =>
  `${b.kind}\u0000${b.speaker}\u0000${b.text}`;

/** Longest common subsequence of two key lists, as index pairs. */
function lcs(a: readonly string[], b: readonly string[]): [number, number][] {
  // Trim the common head and tail first: typing changes one place, so this is usually all it takes.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const pairs: [number, number][] = [];
  for (let i = 0; i < start; i++) pairs.push([i, i]);
  const n = endA - start;
  const m = endB - start;
  if (n > 0 && m > 0 && n * m <= 4_000_000) {
    const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        const row = table[i] as Uint32Array;
        row[j] =
          a[start + i] === b[start + j]
            ? ((table[i + 1] as Uint32Array)[j + 1] ?? 0) + 1
            : Math.max((table[i + 1] as Uint32Array)[j] ?? 0, row[j + 1] ?? 0);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) {
        pairs.push([start + i, start + j]);
        i++;
        j++;
      } else if (((table[i + 1] as Uint32Array)[j] ?? 0) >= ((table[i] as Uint32Array)[j + 1] ?? 0)) i++;
      else j++;
    }
  }
  for (let k = 0; k < a.length - endA; k++) pairs.push([endA + k, endB + k]);
  return pairs;
}

export interface MergeContext {
  characters: Readonly<Record<CharacterId, Character>>;
  scenes: Readonly<Record<SceneId, Scene>>;
  newId: () => ScriptBlockId;
}

/**
 * Turns freshly parsed lines into blocks, reusing the previous blocks' IDs, characters and scenes for
 * lines that are unchanged or were edited in place. New dialogue is given the character whose name
 * matches its speaker (or that other lines of the same speaker are assigned to); a new heading is
 * linked to the scene with its name. Lines under a heading belong to the heading's scene.
 */
export function mergeBlocks(
  previous: readonly ScriptBlock[],
  parsed: readonly ParsedLine[],
  ctx: MergeContext,
): ScriptBlock[] {
  const match = new Map<number, ScriptBlock>();
  const pairs = lcs(previous.map(keyOf), parsed.map(keyOf));
  for (const [i, j] of pairs) match.set(j, previous[i] as ScriptBlock);
  // Lines edited in place: pair the unmatched blocks between two anchors, in order, by kind.
  const anchors: [number, number][] = [[-1, -1], ...pairs, [previous.length, parsed.length]];
  for (let k = 0; k < anchors.length - 1; k++) {
    const [ai, aj] = anchors[k] as [number, number];
    const [bi, bj] = anchors[k + 1] as [number, number];
    const olds = previous.slice(ai + 1, bi);
    let o = 0;
    for (let j = aj + 1; j < bj; j++) {
      const line = parsed[j] as ParsedLine;
      while (o < olds.length && (olds[o] as ScriptBlock).kind !== line.kind) o++;
      if (o < olds.length) match.set(j, olds[o++] as ScriptBlock);
    }
  }

  const byName = new Map<string, CharacterId>();
  for (const c of Object.values(ctx.characters)) byName.set(c.name.trim().toLowerCase(), c.id);
  const bySpeaker = new Map<string, CharacterId>();
  for (const b of previous) {
    if (b.kind === "dialogue" && b.characterId && ctx.characters[b.characterId]) {
      bySpeaker.set(b.speaker.trim().toLowerCase(), b.characterId);
    }
  }
  const sceneByName = new Map<string, SceneId>();
  for (const s of Object.values(ctx.scenes)) sceneByName.set(s.name.trim().toLowerCase(), s.id);

  const used = new Set<string>();
  let currentScene: SceneId | null | undefined;
  return parsed.map((line, j) => {
    const old = match.get(j);
    const id = old && !used.has(old.id) ? old.id : ctx.newId();
    used.add(id);
    const speakerKey = line.speaker.trim().toLowerCase();
    let characterId: CharacterId | null = null;
    if (line.kind === "dialogue") {
      const kept =
        old && old.kind === "dialogue" && old.speaker.trim().toLowerCase() === speakerKey
          ? old.characterId
          : null;
      characterId =
        (kept && ctx.characters[kept] ? kept : null) ??
        bySpeaker.get(speakerKey) ??
        byName.get(speakerKey) ??
        null;
    }
    let sceneId: SceneId | null = old?.sceneId && ctx.scenes[old.sceneId] ? old.sceneId : null;
    if (line.kind === "heading") {
      sceneId ??=
        sceneByName.get(sceneNameFromHeading(line.text).toLowerCase()) ??
        sceneByName.get(line.text.trim().toLowerCase()) ??
        null;
      currentScene = sceneId;
    } else if (currentScene !== undefined) {
      sceneId = currentScene;
    }
    return {
      id,
      kind: line.kind,
      text: line.text,
      speaker: line.speaker,
      characterId,
      sceneId,
      direction: line.direction,
      seconds: line.seconds,
    };
  });
}

/** Seconds a stretch of script takes: given timings, else a reading-speed estimate. */
export function estimateSeconds(blocks: readonly ScriptBlock[]): number {
  let total = 0;
  for (const b of blocks) {
    if (b.kind === "heading" || b.kind === "note") continue;
    if (b.seconds !== null) total += b.seconds;
    else {
      const words = b.text.split(/\s+/).filter(Boolean).length;
      // About 2.5 spoken words a second; actions take a little longer to show.
      total += Math.max(1, words / (b.kind === "action" ? 2 : 2.5));
    }
  }
  return total;
}
