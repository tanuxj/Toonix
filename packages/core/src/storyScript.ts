/**
 * The script text a story plan writes: one marked section per plan scene, so a scene's lines can be
 * replaced later without touching anything else the user wrote.
 *
 *   # Wake up                      <- heading
 *   // toonix-plan: wake-up        <- marker (a script note)
 *   Action: The boy wakes up.
 *   Boy (sleepy): "Five more minutes." [2.2s]
 */
import { parseScript } from "./script.js";

export interface ScriptSectionLine {
  speaker: string;
  narration: boolean;
  text: string;
  direction: string;
  seconds: number;
}

export interface ScriptSectionInput {
  key: string;
  title: string;
  summary: string;
  lines: ScriptSectionLine[];
}

export const PLAN_MARKER_PREFIX = "toonix-plan:";

/** The script note that marks where a plan scene's section starts. */
export function planMarker(key: string): string {
  return `${PLAN_MARKER_PREFIX} ${key}`;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** A speaker name the script reader accepts as the start of a line of dialogue. */
function speakerName(name: string): string {
  const cleaned = oneLine(name.replace(/[:()[\]"“”]/g, " ")).slice(0, 38);
  return cleaned || "Someone";
}

function sectionLines(section: ScriptSectionInput): string[] {
  const lines = [`# ${oneLine(section.title) || "Scene"}`, `// ${planMarker(section.key)}`];
  if (section.summary.trim()) lines.push(`Action: ${oneLine(section.summary)}`);
  for (const l of section.lines) {
    const dir = oneLine(l.direction.replace(/[()]/g, " "));
    const who = l.narration ? "Narrator" : speakerName(l.speaker);
    const text = oneLine(l.text.replace(/\[/g, "(").replace(/\]/g, ")"));
    lines.push(`${who}${dir ? ` (${dir})` : ""}: ${text} [${String(l.seconds)}s]`);
  }
  return lines;
}

/** The script with a new section at the end (after a blank line). */
export function addScriptSection(source: string, section: ScriptSectionInput): string {
  const body = sectionLines(section).join("\n");
  const trimmed = source.replace(/\s+$/, "");
  return trimmed ? `${trimmed}\n\n${body}\n` : `${body}\n`;
}

/** The script with a plan scene's section replaced (or added at the end when it is gone). */
export function replaceSection(source: string, section: ScriptSectionInput): string {
  const parsed = parseScript(source);
  const marker = planMarker(section.key);
  const at = parsed.findIndex((l) => l.kind === "note" && l.text === marker);
  const head = at > 0 ? parsed[at - 1] : undefined;
  if (at < 0 || head?.kind !== "heading") return addScriptSection(source, section);
  const next = parsed.slice(at + 1).find((l) => l.kind === "heading");
  const rows = source.split(/\r?\n/);
  const from = head.line;
  const to = next ? next.line : rows.length;
  const replacement = sectionLines(section);
  // Keep a blank line before the next section.
  if (next) replacement.push("");
  return [...rows.slice(0, from), ...replacement, ...rows.slice(to)].join("\n");
}
