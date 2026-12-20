/**
 * Schema migrations.
 *
 * Each migration upgrades a raw JSON document from version N to N + 1. Migrations work on untyped JSON
 * (the old types no longer exist in the code) and must be pure: same input, same output, no I/O.
 * Loading runs every migration between the file's version and CURRENT_SCHEMA_VERSION in order, then
 * validates the result against the current schema.
 *
 * Adding a schema version:
 * 1. Change schema.ts and bump CURRENT_SCHEMA_VERSION.
 * 2. Add `MIGRATIONS[oldVersion] = (doc) => upgraded` below.
 * 3. Add a fixture of the old version under test/fixtures and a test that loads it.
 */
import { CURRENT_SCHEMA_VERSION, PROJECT_FORMAT } from "./schema.js";

export type JsonObject = Record<string, unknown>;
export type Migration = (doc: JsonObject) => JsonObject;
export type MigrationTable = Readonly<Record<number, Migration>>;

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
const valuesOf = (v: unknown): unknown[] => (isObject(v) ? Object.values(v) : []);

export const MIGRATIONS: MigrationTable = {
  /**
   * 1 -> 2 (Phase 6, rigging): placed characters get a `clips` list, bones get bend limits and a body
   * role. Version 1 had no way to make bones, but any that exist are upgraded too.
   */
  1: (doc) => {
    for (const scene of valuesOf(doc.scenes)) {
      if (!isObject(scene)) continue;
      for (const node of valuesOf(scene.nodes)) {
        if (isObject(node) && node.type === "character" && !Array.isArray(node.clips)) node.clips = [];
      }
    }
    for (const character of valuesOf(doc.characters)) {
      if (!isObject(character)) continue;
      for (const bone of valuesOf(character.bones)) {
        if (!isObject(bone)) continue;
        bone.minRotation ??= null;
        bone.maxRotation ??= null;
        bone.role ??= null;
      }
    }
    return doc;
  },
  /**
   * 2 -> 3 (Phase 7, story studio): script lines keep the speaker's name as written and an optional
   * timing in seconds.
   */
  2: (doc) => {
    const script = doc.script;
    if (isObject(script) && Array.isArray(script.blocks)) {
      // Version 2 had no script editor, so blocks (if any) get a plain text written from them.
      const lines: string[] = [];
      for (const block of script.blocks) {
        if (!isObject(block)) continue;
        block.speaker ??=
          block.kind === "dialogue" ? "Someone" : block.kind === "narration" ? "Narrator" : "";
        block.seconds ??= null;
        const text = typeof block.text === "string" ? block.text.replace(/\s*\n\s*/g, " ") : "";
        const speaker = typeof block.speaker === "string" ? block.speaker : "";
        if (block.kind === "heading") lines.push(`# ${text}`);
        else if (block.kind === "dialogue") lines.push(`${speaker}: ${text}`);
        else if (block.kind === "narration") lines.push(`Narrator: ${text}`);
        else if (block.kind === "note") lines.push(`// ${text}`);
        else lines.push(`Action: ${text}`);
      }
      script.source ??= lines.join("\n");
    }
    return doc;
  },
  /**
   * 3 -> 4 (Phase 9, voices): voice assignments get speech settings; assets record whether a voice
   * provider made them (none could have been before).
   */
  3: (doc) => {
    const defaults = {
      modelId: "eleven_multilingual_v2",
      stability: 0.5,
      similarity: 0.75,
      style: 0,
      speakerBoost: true,
      speed: 1,
    };
    const upgrade = (voice: unknown) => {
      if (isObject(voice)) voice.settings ??= { ...defaults };
    };
    if (isObject(doc.assets))
      for (const asset of Object.values(doc.assets)) if (isObject(asset)) asset.generated ??= null;
    if (isObject(doc.characters))
      for (const character of Object.values(doc.characters))
        if (isObject(character)) upgrade(character.voice);
    upgrade(doc.narratorVoice);
    return doc;
  },
  /** 4 -> 5 (Phase 11, story plans): a project may keep the story plan its scenes were made from. */
  4: (doc) => {
    doc.storyPlan ??= null;
    return doc;
  },
};

export type MigrationOutcome =
  | { ok: true; doc: JsonObject; fromVersion: number; applied: number[] }
  | { ok: false; code: "not_a_project" | "too_new" | "too_old" | "migration_failed"; message: string };

export function migrateDocument(
  raw: unknown,
  table: MigrationTable = MIGRATIONS,
  targetVersion: number = CURRENT_SCHEMA_VERSION,
): MigrationOutcome {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, code: "not_a_project", message: "The file does not contain a Toonix project." };
  }
  const doc = raw as JsonObject;
  if (doc.format !== PROJECT_FORMAT) {
    return { ok: false, code: "not_a_project", message: "The file does not contain a Toonix project." };
  }
  const version = doc.schemaVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return { ok: false, code: "not_a_project", message: "The project file has no valid schemaVersion." };
  }
  if (version > targetVersion) {
    return {
      ok: false,
      code: "too_new",
      message: `This project was saved by a newer version of Toonix (format ${version}). Update Toonix to open it.`,
    };
  }

  let current: JsonObject = doc;
  const applied: number[] = [];
  for (let v = version; v < targetVersion; v += 1) {
    const migration = table[v];
    if (!migration) {
      return {
        ok: false,
        code: "too_old",
        message: `No upgrade path from project format ${v}. This version of Toonix cannot open it.`,
      };
    }
    try {
      // The input came from JSON, so a JSON round trip is a faithful deep copy that keeps migrations
      // from mutating the caller's object.
      const copy = JSON.parse(JSON.stringify(current)) as JsonObject;
      current = { ...migration(copy), schemaVersion: v + 1 };
    } catch (error) {
      return {
        ok: false,
        code: "migration_failed",
        message: `Upgrading the project from format ${v} failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    applied.push(v);
  }
  return { ok: true, doc: current, fromVersion: version, applied };
}
