/**
 * A short, real exercise of the core engine on an in-memory project. The desktop app runs it at
 * startup in the foundation build to prove the bundled engine works inside the WebView, and the test
 * suite runs it too. Nothing here is mocked.
 */
import { builtinCommands } from "./commands/registry.js";
import { ProjectEditor } from "./editor.js";
import { createProject } from "./factories.js";
import { sequentialIds } from "./ids.js";
import { checkIntegrity } from "./integrity.js";
import { parseProject, serializeProject } from "./persistence.js";
import { CURRENT_SCHEMA_VERSION, ProjectDocument, type SceneId } from "./schema.js";
import { describeCommandsAsTools } from "./tools.js";

export interface SelfCheckStep {
  name: string;
  ok: boolean;
  detail: string;
}

function step(name: string, fn: () => string): SelfCheckStep {
  try {
    return { name, ok: true, detail: fn() };
  } catch (error) {
    return { name, ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function runCoreSelfCheck(appVersion: string): SelfCheckStep[] {
  const now = "2026-01-01T00:00:00.000Z";
  const ids = sequentialIds();
  const doc = createProject({ name: "Self check", now, ids, appVersion });
  const editor = new ProjectEditor(doc, { ids, now: () => now });

  return [
    step("Project format", () => {
      ProjectDocument.parse(doc);
      const issues = checkIntegrity(doc);
      assert(issues.length === 0, `Integrity issues: ${issues.map((i) => i.message).join("; ")}`);
      const reloaded = parseProject(serializeProject(doc));
      assert(reloaded.ok, reloaded.ok ? "" : reloaded.error.message);
      assert(
        serializeProject(reloaded.doc) === serializeProject(doc),
        "Save and reload changed the document",
      );
      return `Schema v${CURRENT_SCHEMA_VERSION} validates and survives a save/load round trip`;
    }),
    step("Commands and undo", () => {
      const before = serializeProject(editor.document);
      const result = editor.transaction("Build test scene", (tx) => {
        const { sceneId } = tx.execute("scene.create", { name: "Bedroom" });
        const { nodeId } = tx.execute("node.create", { sceneId, shape: { type: "group" }, name: "Boy" });
        tx.execute("node.create", {
          sceneId,
          parentId: nodeId,
          shape: { type: "ellipse", radiusX: 40, radiusY: 40 },
        });
        tx.execute("node.update", { sceneId, nodeId, transform: { x: 200, y: 300 } });
        return sceneId;
      });
      assert(result.ok, result.ok ? "" : result.error.message);
      const sceneId: SceneId = result.value;
      assert(
        Object.keys(editor.document.scenes[sceneId]?.nodes ?? {}).length === 2,
        "Transaction did not create 2 objects",
      );
      editor.undo();
      assert(serializeProject(editor.document) === before, "Undo did not restore the original document");
      editor.redo();
      assert(editor.document.scenes[sceneId] !== undefined, "Redo did not bring the scene back");
      return "A 4-command transaction applied, undid and redid as one step";
    }),
    step("Invalid input rejected", () => {
      const before = editor.document;
      const bad = editor.execute("node.create", {
        sceneId: "scn_doesnotexist",
        shape: { type: "rect", width: -5, height: 10 },
      });
      assert(!bad.ok && bad.error.code === "invalid_payload", "Negative width was accepted");
      const unknown = editor.transaction("Unknown", (tx) =>
        tx.executeUnknown("system.runShell", { cmd: "dir" }),
      );
      assert(!unknown.ok && unknown.error.code === "unknown_command", "Unknown command was not refused");
      assert(editor.document === before, "A rejected command changed the document");
      return "Bad payloads and unknown commands are refused without side effects";
    }),
    step("Newer files refused", () => {
      const future = JSON.stringify({ ...doc, schemaVersion: CURRENT_SCHEMA_VERSION + 1 });
      const result = parseProject(future);
      assert(!result.ok && result.error.code === "too_new", "A file from a newer version was opened");
      return "Projects from newer versions are refused with an explanation";
    }),
    step("AI tool schemas", () => {
      const tools = describeCommandsAsTools(builtinCommands);
      assert(tools.length === builtinCommands.length, "Some commands could not be described as tools");
      return `${tools.length} commands exported as validated tool definitions`;
    }),
  ];
}
