import { describe, expect, it, vi } from "vitest";
import {
  ProjectEditor,
  builtinCommands,
  checkIntegrity,
  createRegistry,
  defineCommand,
  describeCommandsAsTools,
  runCoreSelfCheck,
  type DocumentChange,
} from "../src/index.js";
import { z } from "zod";
import { makeEditor, makeProject, unwrap } from "./helpers.js";

describe("commands", () => {
  it("creates scenes with unique default names, in the requested position", () => {
    const { editor, sceneId } = makeEditor();
    const a = unwrap(editor.execute("scene.create", {})).sceneId;
    const b = unwrap(editor.execute("scene.create", { afterSceneId: sceneId })).sceneId;
    expect(editor.document.sceneOrder).toEqual([sceneId, b, a]);
    expect(editor.document.scenes[a]?.name).toBe("Scene 2");
    expect(editor.document.scenes[b]?.name).toBe("Scene 3");
  });

  it("edits scene duration and background", () => {
    const { editor, sceneId } = makeEditor();
    unwrap(editor.execute("scene.update", { sceneId, durationFrames: 48, backgroundColor: "#102030" }));
    expect(editor.document.scenes[sceneId]).toMatchObject({
      durationFrames: 48,
      background: { kind: "solid", color: "#102030" },
    });
    expect(editor.execute("scene.update", { sceneId, durationFrames: 0 }).ok).toBe(false);
  });

  it("refuses to delete the last scene", () => {
    const { editor, sceneId } = makeEditor();
    const result = editor.execute("scene.delete", { sceneId });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_allowed");
  });

  it("reorders scenes and rejects out-of-range positions", () => {
    const { editor, sceneId } = makeEditor();
    const second = unwrap(editor.execute("scene.create", {})).sceneId;
    unwrap(editor.execute("scene.reorder", { sceneId: second, toIndex: 0 }));
    expect(editor.document.sceneOrder).toEqual([second, sceneId]);
    expect(editor.execute("scene.reorder", { sceneId, toIndex: 2 }).ok).toBe(false);
  });

  it("nests objects in groups and deletes whole subtrees with their tracks", () => {
    const { editor, sceneId } = makeEditor();
    const group = unwrap(editor.execute("node.create", { sceneId, shape: { type: "group" } })).nodeId;
    const child = unwrap(
      editor.execute("node.create", {
        sceneId,
        parentId: group,
        shape: { type: "rect", width: 10, height: 10 },
      }),
    ).nodeId;
    const scene = () => editor.document.scenes[sceneId]!;
    expect(scene().rootIds).toEqual([group]);
    expect(scene().nodes[group]).toMatchObject({ type: "group", children: [child] });

    const deleted = unwrap(editor.execute("node.delete", { sceneId, nodeIds: [group] }));
    expect(deleted.deleted).toBe(2);
    expect(scene().nodes).toEqual({});
    expect(scene().rootIds).toEqual([]);
    expect(checkIntegrity(editor.document)).toEqual([]);
  });

  it("deleting a parent and its child together works", () => {
    const { editor, sceneId } = makeEditor();
    const group = unwrap(editor.execute("node.create", { sceneId, shape: { type: "group" } })).nodeId;
    const child = unwrap(
      editor.execute("node.create", {
        sceneId,
        parentId: group,
        shape: { type: "ellipse", radiusX: 1, radiusY: 1 },
      }),
    ).nodeId;
    unwrap(editor.execute("node.delete", { sceneId, nodeIds: [child, group] }));
    expect(editor.document.scenes[sceneId]?.nodes).toEqual({});
  });

  it("only groups can hold children", () => {
    const { editor, sceneId } = makeEditor();
    const rect = unwrap(
      editor.execute("node.create", { sceneId, shape: { type: "rect", width: 1, height: 1 } }),
    ).nodeId;
    const result = editor.execute("node.create", { sceneId, parentId: rect, shape: { type: "group" } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_allowed");
  });

  it("locked objects refuse moves and deletes but can be unlocked", () => {
    const { editor, sceneId } = makeEditor();
    const nodeId = unwrap(
      editor.execute("node.create", { sceneId, shape: { type: "text", text: "Hi" } }),
    ).nodeId;
    unwrap(editor.execute("node.update", { sceneId, nodeId, locked: true }));
    expect(editor.execute("node.update", { sceneId, nodeId, transform: { x: 5 } }).ok).toBe(false);
    expect(editor.execute("node.delete", { sceneId, nodeIds: [nodeId] }).ok).toBe(false);
    unwrap(editor.execute("node.update", { sceneId, nodeId, locked: false, transform: { x: 5 } }));
    expect(editor.document.scenes[sceneId]?.nodes[nodeId]?.transform.x).toBe(5);
  });

  it("validates payloads and reports field paths", () => {
    const { editor, sceneId } = makeEditor();
    const result = editor.execute("node.create", { sceneId, shape: { type: "rect", width: -1, height: 1 } });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("invalid_payload");
      expect(result.error.issues?.[0]?.path).toBe("shape.width");
    }
  });

  it("rejects unknown fields instead of silently ignoring them", () => {
    const { editor } = makeEditor();
    const result = editor.transaction("x", (tx) =>
      tx.executeUnknown("project.rename", { name: "A", evil: true }),
    );
    expect(result.ok).toBe(false);
  });
});

describe("transactions and history", () => {
  it("rolls back every command in a failed transaction", () => {
    const { editor, sceneId } = makeEditor();
    const before = editor.document;
    const result = editor.transaction("Half-done", (tx) => {
      tx.execute("scene.create", { name: "Will vanish" });
      tx.execute("scene.rename", { sceneId: "scn_000nothere", name: "x" });
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_found");
    expect(editor.document).toBe(before);
    expect(editor.canUndo).toBe(false);
    expect(editor.document.sceneOrder).toEqual([sceneId]);
  });

  it("undo and redo restore exact document states", () => {
    const { editor, sceneId } = makeEditor();
    const s0 = editor.document;
    unwrap(editor.execute("scene.rename", { sceneId, name: "Bedroom" }));
    const s1 = editor.document;
    unwrap(editor.execute("project.rename", { name: "Wake up" }));
    expect(editor.undoLabel).toBe("Rename project");
    expect(editor.undo()).toBe(true);
    expect(editor.document).toEqual(s1);
    expect(editor.undo()).toBe(true);
    expect(editor.document).toEqual(s0);
    expect(editor.undo()).toBe(false);
    expect(editor.redo()).toBe(true);
    expect(editor.document).toEqual(s1);
  });

  it("a new change clears the redo stack", () => {
    const { editor, sceneId } = makeEditor();
    unwrap(editor.execute("scene.rename", { sceneId, name: "A" }));
    editor.undo();
    unwrap(editor.execute("scene.rename", { sceneId, name: "B" }));
    expect(editor.canRedo).toBe(false);
  });

  it("coalesces a drag into one undo step", () => {
    const { editor, sceneId } = makeEditor();
    const nodeId = unwrap(
      editor.execute("node.create", { sceneId, shape: { type: "rect", width: 1, height: 1 } }),
    ).nodeId;
    for (let x = 1; x <= 30; x += 1) {
      unwrap(editor.execute("node.update", { sceneId, nodeId, transform: { x } }, { coalesceKey: "drag:1" }));
    }
    expect(editor.history).toHaveLength(2);
    editor.undo();
    expect(editor.document.scenes[sceneId]?.nodes[nodeId]?.transform.x).toBe(0);
    editor.redo();
    expect(editor.document.scenes[sceneId]?.nodes[nodeId]?.transform.x).toBe(30);
  });

  it("does not record no-op changes", () => {
    const { editor, sceneId } = makeEditor();
    const name = editor.document.scenes[sceneId]!.name;
    const result = editor.execute("scene.rename", { sceneId, name });
    expect(result).toMatchObject({ ok: true, changed: false });
    expect(editor.canUndo).toBe(false);
  });

  it("keeps AI changes labelled and undoable", () => {
    const { editor } = makeEditor();
    unwrap(editor.execute("scene.create", { name: "From Claude" }, { source: "ai" }));
    expect(editor.history.at(-1)?.source).toBe("ai");
    editor.undo();
    expect(Object.values(editor.document.scenes).some((s) => s.name === "From Claude")).toBe(false);
  });

  it("tracks dirty state relative to the last save, including undo back to it", () => {
    const { editor, sceneId } = makeEditor();
    expect(editor.isDirty).toBe(false);
    unwrap(editor.execute("scene.rename", { sceneId, name: "A" }));
    expect(editor.isDirty).toBe(true);
    editor.markSaved();
    expect(editor.isDirty).toBe(false);
    unwrap(editor.execute("scene.rename", { sceneId, name: "B" }));
    editor.undo();
    expect(editor.isDirty).toBe(false);
    editor.undo();
    expect(editor.isDirty).toBe(true);
  });

  it("edits made while a save is in flight stay unsaved", () => {
    const { editor, sceneId } = makeEditor();
    unwrap(editor.execute("scene.rename", { sceneId, name: "A" }));
    const position = editor.captureSavePoint();
    unwrap(editor.execute("scene.rename", { sceneId, name: "B" }));
    editor.markSaved(position);
    expect(editor.isDirty).toBe(true);
    editor.undo();
    expect(editor.isDirty).toBe(false);
  });

  it("a gesture does not merge into a step captured for saving", () => {
    const { editor, sceneId } = makeEditor();
    const nodeId = unwrap(
      editor.execute("node.create", { sceneId, shape: { type: "rect", width: 1, height: 1 } }),
    ).nodeId;
    unwrap(editor.execute("node.update", { sceneId, nodeId, transform: { x: 1 } }, { coalesceKey: "g" }));
    const position = editor.captureSavePoint();
    unwrap(editor.execute("node.update", { sceneId, nodeId, transform: { x: 2 } }, { coalesceKey: "g" }));
    editor.markSaved(position);
    expect(editor.isDirty).toBe(true);
  });

  it("a coalesced gesture does not merge into an entry that was saved", () => {
    const { editor, sceneId } = makeEditor();
    const nodeId = unwrap(
      editor.execute("node.create", { sceneId, shape: { type: "rect", width: 1, height: 1 } }),
    ).nodeId;
    unwrap(editor.execute("node.update", { sceneId, nodeId, transform: { x: 1 } }, { coalesceKey: "g" }));
    editor.markSaved();
    unwrap(editor.execute("node.update", { sceneId, nodeId, transform: { x: 2 } }, { coalesceKey: "g" }));
    expect(editor.isDirty).toBe(true);
  });

  it("drops the oldest steps beyond the history limit", () => {
    const editor = new ProjectEditor(makeProject(), { historyLimit: 3 });
    for (let i = 0; i < 5; i += 1) unwrap(editor.execute("project.rename", { name: `N${i}` }));
    expect(editor.history).toHaveLength(3);
  });

  it("notifies listeners with patches for execute, undo and redo", () => {
    const { editor, sceneId } = makeEditor();
    const changes: DocumentChange[] = [];
    const listener = vi.fn((c: DocumentChange) => changes.push(c));
    const unsubscribe = editor.subscribe(listener);
    unwrap(editor.execute("scene.rename", { sceneId, name: "Kitchen" }));
    editor.undo();
    editor.redo();
    unsubscribe();
    editor.undo();
    expect(changes.map((c) => c.kind)).toEqual(["execute", "undo", "redo"]);
    expect(changes[0]?.patches[0]?.path).toEqual(["scenes", sceneId, "name"]);
  });

  it("refuses a command that would break document integrity", () => {
    const corrupt = defineCommand({
      name: "test.corrupt",
      title: "Corrupt",
      description: "Pushes a dangling scene ID.",
      destructive: false,
      payload: z.object({}),
      run({ doc }) {
        doc.sceneOrder.push(doc.sceneOrder[0]!);
      },
    });
    const editor = new ProjectEditor(makeProject(), {
      registry: createRegistry([...builtinCommands, corrupt]),
    });
    const before = editor.document;
    const result = editor.transaction("x", (tx) => tx.executeUnknown("test.corrupt", {}));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("integrity");
    expect(editor.document).toBe(before);
  });

  it("turns unexpected exceptions into internal errors and leaves the document alone", () => {
    const { editor } = makeEditor();
    const before = editor.document;
    const result = editor.transaction("x", () => {
      throw new TypeError("bug");
    });
    expect(result).toEqual({ ok: false, error: { code: "internal", message: "bug" } });
    expect(editor.document).toBe(before);
  });

  it("documents are frozen so nothing can mutate them behind the editor's back", () => {
    const { editor } = makeEditor();
    expect(Object.isFrozen(editor.document.meta)).toBe(true);
  });
});

describe("AI tool definitions", () => {
  it("every command becomes a valid tool with a JSON schema", () => {
    const tools = describeCommandsAsTools(builtinCommands);
    expect(tools.map((t) => t.name)).toContain("scene_create");
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
      expect(tool.input_schema.type).toBe("object");
      expect(tool.description.length).toBeGreaterThan(10);
    }
    expect(tools.find((t) => t.name === "scene_delete")?.destructive).toBe(true);
  });
});

describe("self check", () => {
  it("passes every step", () => {
    const steps = runCoreSelfCheck("0.0.0-test");
    expect(steps.filter((s) => !s.ok)).toEqual([]);
    expect(steps.length).toBeGreaterThanOrEqual(5);
  });
  it("documents that are not on disk start dirty until saved", () => {
    const doc = makeProject();
    const editor = new ProjectEditor(doc, { unsaved: true });
    expect(editor.isDirty).toBe(true);
    editor.markSaved(editor.captureSavePoint());
    expect(editor.isDirty).toBe(false);
    editor.replaceDocument(doc, { unsaved: true, label: "Restore version" });
    expect(editor.isDirty).toBe(true);
    editor.replaceDocument(doc);
    expect(editor.isDirty).toBe(false);
  });
});
