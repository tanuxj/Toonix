import { describe, expect, it } from "vitest";
import {
  apply,
  checkIntegrity,
  invert,
  matrixOf,
  ProjectEditor,
  sequentialIds,
  multiply,
  transformFromMatrix,
  worldMatrixOf,
  type KeyframeId,
  type NodeId,
  type ProjectDocument,
  type SceneId,
  type TrackId,
  type Transform,
} from "../src/index.js";
import { NOW, makeEditor, unwrap } from "./helpers.js";

function rect(
  editor: ProjectEditor,
  sceneId: SceneId,
  transform: Partial<Transform> = {},
  parentId?: NodeId,
) {
  return unwrap(
    editor.execute("node.create", {
      sceneId,
      ...(parentId ? { parentId } : {}),
      transform,
      shape: { type: "rect", width: 100, height: 50 },
    }),
  ).nodeId;
}

function worldOf(editor: ProjectEditor, sceneId: SceneId, nodeId: NodeId, x = 0, y = 0) {
  const scene = editor.document.scenes[sceneId]!;
  const p = apply(worldMatrixOf(scene, scene.nodes[nodeId]!), { x, y });
  return { x: Math.round(p.x * 1000) / 1000, y: Math.round(p.y * 1000) / 1000 };
}

describe("geometry", () => {
  it("composes translate, rotate, scale around a pivot", () => {
    const m = matrixOf({ x: 100, y: 50, rotation: 90, scaleX: 2, scaleY: 1, pivotX: 10, pivotY: 0 });
    // The pivot lands on (x, y).
    const pivot = apply(m, { x: 10, y: 0 });
    expect(pivot.x).toBeCloseTo(100);
    expect(pivot.y).toBeCloseTo(50);
    // One unit along local x is 2 units along world y after a 90° turn.
    const p = apply(m, { x: 11, y: 0 });
    expect(p.x).toBeCloseTo(100);
    expect(p.y).toBeCloseTo(52);
  });

  it("inverts and decomposes matrices", () => {
    const t: Transform = { x: -30, y: 12, rotation: -35, scaleX: 1.5, scaleY: 0.75, pivotX: 4, pivotY: 8 };
    const m = matrixOf(t);
    const round = multiply(m, invert(m));
    round.forEach((v, i) => {
      expect(v).toBeCloseTo([1, 0, 0, 1, 0, 0][i]!);
    });
    const back = transformFromMatrix(m, t.pivotX, t.pivotY);
    for (const key of Object.keys(t) as (keyof Transform)[]) expect(back[key]).toBeCloseTo(t[key]);
  });
});

describe("node.setProps", () => {
  it("edits only the properties the object type has, in one undo step", () => {
    const { editor, sceneId } = makeEditor();
    const id = rect(editor, sceneId);
    unwrap(
      editor.execute("node.setProps", {
        sceneId,
        nodeId: id,
        props: { width: 240, fill: { kind: "solid", color: "#ff8800" }, stroke: { width: 6 } },
      }),
    );
    const node = editor.document.scenes[sceneId]!.nodes[id]!;
    expect(node).toMatchObject({ width: 240, height: 50, fill: { kind: "solid", color: "#ff8800" } });
    expect(node.type === "rect" && node.stroke).toMatchObject({ width: 6, join: "round" });

    const bad = editor.execute("node.setProps", { sceneId, nodeId: id, props: { radiusX: 10 } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.message).toContain('no "radiusX"');

    editor.undo();
    expect(editor.document.scenes[sceneId]!.nodes[id]).toMatchObject({ width: 100 });
  });

  it("refuses locked objects", () => {
    const { editor, sceneId } = makeEditor();
    const id = rect(editor, sceneId);
    unwrap(editor.execute("node.update", { sceneId, nodeId: id, locked: true }));
    expect(editor.execute("node.setProps", { sceneId, nodeId: id, props: { width: 1 } }).ok).toBe(false);
  });
});

describe("stacking and hierarchy", () => {
  it("reorders among siblings", () => {
    const { editor, sceneId } = makeEditor();
    const [a, b, c] = [rect(editor, sceneId), rect(editor, sceneId), rect(editor, sceneId)];
    const order = () => editor.document.scenes[sceneId]!.rootIds;
    unwrap(editor.execute("node.reorder", { sceneId, nodeId: a, to: "front" }));
    expect(order()).toEqual([b, c, a]);
    unwrap(editor.execute("node.reorder", { sceneId, nodeId: a, to: "backward" }));
    expect(order()).toEqual([b, a, c]);
    unwrap(editor.execute("node.reorder", { sceneId, nodeId: c, to: "back" }));
    expect(order()).toEqual([c, b, a]);
    const same = unwrap(editor.execute("node.reorder", { sceneId, nodeId: c, to: "back" }));
    expect(same.moved).toBe(false);
  });

  it("moves objects into a transformed group without moving them on screen", () => {
    const { editor, sceneId } = makeEditor();
    const group = unwrap(
      editor.execute("node.create", {
        sceneId,
        transform: { x: 500, y: 300, rotation: 30, scaleX: 2, scaleY: 2 },
        shape: { type: "group" },
      }),
    ).nodeId;
    const id = rect(editor, sceneId, { x: 40, y: 60, rotation: 10 });
    const before = [worldOf(editor, sceneId, id), worldOf(editor, sceneId, id, 100, 50)];
    unwrap(editor.execute("node.move", { sceneId, nodeIds: [id], parentId: group }));
    const scene = editor.document.scenes[sceneId]!;
    expect(scene.nodes[id]!.parentId).toBe(group);
    expect(scene.rootIds).toEqual([group]);
    expect(worldOf(editor, sceneId, id)).toEqual(before[0]);
    expect(worldOf(editor, sceneId, id, 100, 50)).toEqual(before[1]);
    expect(scene.nodes[id]!.transform.rotation).toBeCloseTo(-20);
    expect(checkIntegrity(editor.document)).toEqual([]);

    // And back out to the top, below the group.
    unwrap(editor.execute("node.move", { sceneId, nodeIds: [id], parentId: null, index: 0 }));
    expect(editor.document.scenes[sceneId]!.rootIds).toEqual([id, group]);
    expect(worldOf(editor, sceneId, id)).toEqual(before[0]);
  });

  it("refuses to put a group inside itself or into a non-group", () => {
    const { editor, sceneId } = makeEditor();
    const outer = unwrap(editor.execute("node.create", { sceneId, shape: { type: "group" } })).nodeId;
    const inner = unwrap(
      editor.execute("node.create", { sceneId, parentId: outer, shape: { type: "group" } }),
    ).nodeId;
    const r = rect(editor, sceneId);
    expect(editor.execute("node.move", { sceneId, nodeIds: [outer], parentId: inner }).ok).toBe(false);
    expect(editor.execute("node.move", { sceneId, nodeIds: [outer], parentId: r }).ok).toBe(false);
  });

  it("groups siblings in place and ungroups them back", () => {
    const { editor, sceneId } = makeEditor();
    const [a, b, c] = [rect(editor, sceneId), rect(editor, sceneId, { x: 200 }), rect(editor, sceneId)];
    const { groupId } = unwrap(
      editor.execute("node.group", { sceneId, nodeIds: [c, a], pivot: { x: 150, y: 25 } }),
    );
    let scene = editor.document.scenes[sceneId]!;
    expect(scene.rootIds).toEqual([b, groupId]);
    const group = scene.nodes[groupId]!;
    expect(group.type === "group" && group.children).toEqual([a, c]);
    expect(group.name).toBe("Group 1");
    expect(worldOf(editor, sceneId, a)).toEqual({ x: 0, y: 0 });

    // Rotating the group turns its children around the pivot.
    unwrap(editor.execute("node.update", { sceneId, nodeId: groupId, transform: { rotation: 180 } }));
    expect(worldOf(editor, sceneId, a)).toEqual({ x: 300, y: 50 });

    const { nodeIds } = unwrap(editor.execute("node.ungroup", { sceneId, groupId }));
    scene = editor.document.scenes[sceneId]!;
    expect(nodeIds).toEqual([a, c]);
    expect(scene.rootIds).toEqual([b, a, c]);
    expect(scene.nodes[groupId]).toBeUndefined();
    expect(worldOf(editor, sceneId, a)).toEqual({ x: 300, y: 50 });
    expect(scene.nodes[a]!.transform.rotation).toBeCloseTo(180);
    expect(checkIntegrity(editor.document)).toEqual([]);
  });

  it("only groups objects that share a parent", () => {
    const { editor, sceneId } = makeEditor();
    const g = unwrap(editor.execute("node.create", { sceneId, shape: { type: "group" } })).nodeId;
    const inside = rect(editor, sceneId, {}, g);
    const outside = rect(editor, sceneId);
    const result = editor.execute("node.group", { sceneId, nodeIds: [inside, outside] });
    expect(result.ok).toBe(false);
  });

  it("duplicates subtrees with fresh IDs, names and animation", () => {
    const made = makeEditor();
    let editor = made.editor;
    const sceneId = made.sceneId;
    const g = unwrap(
      editor.execute("node.create", { sceneId, name: "Tree", shape: { type: "group" } }),
    ).nodeId;
    const leaf = rect(editor, sceneId, { x: 5 }, g);
    const other = rect(editor, sceneId);
    // No command creates tracks before Phase 5, so start a second editor from a document that has one.
    const doc = JSON.parse(JSON.stringify(editor.document)) as ProjectDocument;
    const trackId = "trk_00000100" as TrackId;
    doc.scenes[sceneId]!.tracks[trackId] = {
      id: trackId,
      target: { kind: "node", nodeId: leaf },
      property: "x",
      keyframes: [{ id: "kfm_00000101" as KeyframeId, frame: 0, value: 5, easing: { kind: "linear" } }],
    };
    editor = new ProjectEditor(doc, { ids: sequentialIds(200), now: () => NOW });
    const { nodeIds } = unwrap(
      editor.execute("node.duplicate", { sceneId, nodeIds: [g, leaf], offsetX: 10, offsetY: 0 }),
    );
    expect(nodeIds).toHaveLength(1);
    const scene = editor.document.scenes[sceneId]!;
    const copy = scene.nodes[nodeIds[0]!]!;
    expect(copy.name).toBe("Tree copy");
    expect(copy.transform.x).toBe(10);
    expect(scene.rootIds).toEqual([g, copy.id, other]);
    const copyChildren = copy.type === "group" ? copy.children : [];
    expect(copyChildren).toHaveLength(1);
    expect(copyChildren[0]).not.toBe(leaf);
    expect(scene.nodes[copyChildren[0]!]).toMatchObject({ parentId: copy.id, transform: { x: 5 } });
    const tracks = Object.values(scene.tracks);
    expect(tracks).toHaveLength(2);
    expect(tracks[1]!.target).toEqual({ kind: "node", nodeId: copyChildren[0] });
    expect(tracks[1]!.keyframes[0]!.id).not.toBe("kfm_00000101");
    expect(checkIntegrity(editor.document)).toEqual([]);

    const again = unwrap(editor.execute("node.duplicate", { sceneId, nodeIds: [g] }));
    expect(editor.document.scenes[sceneId]!.nodes[again.nodeIds[0]!]!.name).toBe("Tree copy 2");
    editor.undo();
    editor.undo();
    expect(Object.keys(editor.document.scenes[sceneId]!.nodes)).toHaveLength(3);
  });
});
