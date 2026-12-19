/**
 * Turning `project.json` text into a trusted ProjectDocument and back.
 *
 * Loading never throws for bad input: a corrupted, truncated, foreign or too-new file produces a
 * typed error the UI can explain. Only a document that parses, migrates, matches the schema and passes
 * the integrity check is handed to the editor.
 */
import { checkIntegrity, type IntegrityIssue } from "./integrity.js";
import { MIGRATIONS, migrateDocument, type MigrationTable } from "./migrations.js";
import { ProjectDocument } from "./schema.js";

export type LoadError =
  | { code: "invalid_json"; message: string }
  | { code: "not_a_project" | "too_new" | "too_old" | "migration_failed"; message: string }
  | { code: "invalid_schema"; message: string; issues: { path: string; message: string }[] }
  | { code: "integrity"; message: string; issues: IntegrityIssue[] };

export type LoadResult =
  { ok: true; doc: ProjectDocument; migratedFrom: number | null } | { ok: false; error: LoadError };

export function parseProject(text: string, migrations: MigrationTable = MIGRATIONS): LoadResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      error: {
        code: "invalid_json",
        message: `project.json is not valid JSON (${error instanceof Error ? error.message : "parse error"}).`,
      },
    };
  }

  const migrated = migrateDocument(raw, migrations);
  if (!migrated.ok) return { ok: false, error: { code: migrated.code, message: migrated.message } };

  const parsed = ProjectDocument.safeParse(migrated.doc);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 50).map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    }));
    return {
      ok: false,
      error: {
        code: "invalid_schema",
        message: "project.json does not match the Toonix project format.",
        issues,
      },
    };
  }

  const integrity = checkIntegrity(parsed.data);
  if (integrity.length > 0) {
    return {
      ok: false,
      error: {
        code: "integrity",
        message: "project.json contains inconsistent references.",
        issues: integrity,
      },
    };
  }

  return {
    ok: true,
    doc: parsed.data,
    migratedFrom: migrated.applied.length > 0 ? migrated.fromVersion : null,
  };
}

/** Stable, human-diffable JSON. Key order follows the document, which follows the schema factories. */
export function serializeProject(doc: ProjectDocument): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}
