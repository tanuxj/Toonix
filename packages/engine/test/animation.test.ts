import { ProjectEditor, createProject, sequentialIds, type SceneId } from "@toonix/core";
import { describe, expect, it } from "vitest";
import { evaluateScene, onionItems } from "../src/index.js";

const NOW = "2026-01-01T00:00:00.000Z";

function ok<T>(r: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

function setup() {
  const ids = sequentialIds();
  const doc = createProject({ name: "T", now: NOW, ids, appVersion: "0" });
  const editor = new ProjectEditor(doc, { ids, now: () => NOW });
  const sceneId = doc.sceneOrder[0] as SceneId;
  const box = ok(
    editor.execute("node.create", {
      sceneId,
      transform: { x: 0, y: 0 },
      shape: { type: "rect", width: 10, height: 10 },
    }),
  ).nodeId;
  const still = ok(
    editor.execute("node.create", {
      sceneId,
      transform: { x: 500, y: 0 },
      shape: { type: "rect", width: 10, height: 10 },
    }),
  ).nodeId;
  ok(editor.execute("keyframe.set", { sceneId, nodeId: box, property: "x", frame: 0, value: 0 }));
  ok(editor.execute("keyframe.set", { sceneId, nodeId: box, property: "x", frame: 10, value: 100 }));
  ok(editor.execute("keyframe.set", { sceneId, nodeId: box, property: "opacity", frame: 10, value: 0.5 }));
  return { editor, sceneId, box, still };
}

describe("animated evaluation", () => {
  it("applies tracks at the given frame, and static values without one", () => {
    const { editor, sceneId, box } = setup();
    const scene = editor.document.scenes[sceneId]!;
    expect(evaluateScene(scene, { frame: 5 }).byId.get(box)?.world[4]).toBe(50);
    expect(evaluateScene(scene, { frame: 10 }).byId.get(box)?.opacity).toBe(0.5);
    expect(evaluateScene(scene).byId.get(box)?.world[4]).toBe(0);
    // A gesture override wins over the animated value.
    const moved = evaluateScene(scene, { frame: 5, overrides: new Map([[box, { transform: { x: 7 } }]]) });
    expect(moved.byId.get(box)?.world[4]).toBe(7);
  });

  it("makes tinted onion-skin ghosts only for objects that move", () => {
    const { editor, sceneId, box, still } = setup();
    const scene = editor.document.scenes[sceneId]!;
    const at = (frame: number) => evaluateScene(scene, { frame });
    const frames = [
      { frame: 2, alpha: 0.3, tint: 0xff0000 },
      { frame: 8, alpha: 0.3, tint: 0x00ff00 },
    ];
    const ghosts = onionItems(at, at(5), frames, null);
    expect(ghosts.map((g) => g.key)).toEqual([`onion:2:${box}`, `onion:8:${box}`]);
    expect(ghosts[0]?.world[4]).toBe(20);
    expect(ghosts[0]?.tint).toBe(0xff0000);
    expect(ghosts[0]?.opacity).toBeCloseTo(0.5 * 0.3);
    expect(onionItems(at, at(5), frames, new Set([still]))).toEqual([]);
  });
});
