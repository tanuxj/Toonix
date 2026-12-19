import { describe, expect, it } from "vitest";
import {
  anchorsFromSegments,
  apply,
  checkIntegrity,
  ellipseSegments,
  flattenPath,
  insertAnchor,
  matrixOf,
  multiply,
  nearestOnPath,
  pathBounds,
  rectSegments,
  segmentsFromAnchors,
  simplifyPoints,
  smoothFreehand,
  worldMatrixOf,
  type NodeId,
  type PathSegment,
  type ProjectEditor,
} from "../src/index.js";
import { makeEditor, unwrap } from "./helpers.js";

function rectIn(editor: ProjectEditor, spaceId: string, x: number, y: number, name?: string): NodeId {
  return unwrap(
    editor.execute("node.create", {
      sceneId: spaceId,
      ...(name ? { name } : {}),
      transform: { x, y },
      shape: { type: "rect", width: 100, height: 50 },
    }),
  ).nodeId;
}

const round = (p: { x: number; y: number }) => ({
  x: Math.round(p.x * 1000) / 1000,
  y: Math.round(p.y * 1000) / 1000,
});

describe("path helpers", () => {
  const curve: PathSegment[] = [
    { op: "M", x: 0, y: 0 },
    { op: "C", x1: 0, y1: -100, x2: 100, y2: -100, x: 100, y: 0 },
    { op: "L", x: 100, y: 50 },
    { op: "Z" },
  ];

  it("measures the drawn curve, not its control points", () => {
    const b = pathBounds(curve)!;
    expect(b.x).toBe(0);
    expect(b.width).toBe(100);
    expect(b.y).toBeCloseTo(-75, 5);
    expect(b.height).toBeCloseTo(125, 5);
  });

  it("round-trips segments through the anchor model", () => {
    const paths = anchorsFromSegments(curve);
    expect(paths).toHaveLength(1);
    expect(paths[0]!.closed).toBe(true);
    expect(paths[0]!.anchors).toHaveLength(3);
    expect(paths[0]!.anchors[0]!.out).toEqual({ x: 0, y: -100 });
    expect(segmentsFromAnchors(paths)).toEqual(curve);
  });

  it("merges a duplicated end point when a path is closed onto its start", () => {
    const closedOnStart: PathSegment[] = [
      { op: "M", x: 0, y: 0 },
      { op: "L", x: 50, y: 0 },
      { op: "C", x1: 60, y1: 40, x2: 10, y2: 40, x: 0, y: 0 },
      { op: "Z" },
    ];
    const [path] = anchorsFromSegments(closedOnStart);
    expect(path!.anchors).toHaveLength(2);
    expect(path!.anchors[0]!.in).toEqual({ x: 10, y: 40 });
    expect(segmentsFromAnchors([path!])).toEqual(closedOnStart);
  });

  it("inserts a point without changing the shape", () => {
    const paths = anchorsFromSegments(curve);
    const before = flattenPath(segmentsFromAnchors(paths), 64)[0]!.points;
    const at = insertAnchor(paths[0]!, 0, 0.5);
    expect(at).toBe(1);
    expect(round(paths[0]!.anchors[1]!)).toEqual({ x: 50, y: -75 });
    const bounds = pathBounds(segmentsFromAnchors(paths))!;
    expect(bounds.y).toBeCloseTo(-75, 5);
    expect(before.length).toBeGreaterThan(10);
  });

  it("finds the closest curve to a point", () => {
    const hit = nearestOnPath(anchorsFromSegments(curve), { x: 50, y: -74 })!;
    expect(hit.index).toBe(0);
    expect(hit.t).toBeGreaterThan(0.4);
    expect(hit.t).toBeLessThan(0.6);
    expect(hit.distance).toBeLessThan(2);
  });

  it("simplifies and smooths a freehand stroke", () => {
    const samples = Array.from({ length: 101 }, (_, i) => ({ x: i, y: Math.sin(i / 16) * 30 }));
    expect(simplifyPoints(samples, 0.5).length).toBeLessThan(25);
    const path = smoothFreehand(samples, 0.5);
    expect(path.anchors[0]!.in).toBeNull();
    expect(path.anchors[1]!.out).not.toBeNull();
    const straight = simplifyPoints(
      Array.from({ length: 50 }, (_, i) => ({ x: i, y: 0 })),
      0.1,
    );
    expect(straight).toHaveLength(2);
  });

  it("builds rounded rectangles and ellipses", () => {
    expect(pathBounds(rectSegments(0, 0, 100, 60, 10))).toEqual({ x: 0, y: 0, width: 100, height: 60 });
    const e = pathBounds(ellipseSegments(0, 0, 40, 20))!;
    expect(e.width).toBeCloseTo(80, 5);
    expect(e.height).toBeCloseTo(40, 5);
  });
});

describe("node spaces", () => {
  it("runs node commands inside a character", () => {
    const { editor } = makeEditor();
    const characterId = unwrap(editor.execute("character.create", { name: "Boy" })).characterId;
    const head = rectIn(editor, characterId, 0, 0, "Head");
    const body = rectIn(editor, characterId, 0, 60, "Body");
    const group = unwrap(
      editor.execute("node.group", { sceneId: characterId, nodeIds: [head, body] }),
    ).groupId;
    unwrap(editor.execute("node.duplicate", { sceneId: characterId, nodeIds: [group] }));
    const character = editor.document.characters[characterId]!;
    expect(character.rootIds).toHaveLength(2);
    expect(Object.keys(character.nodes)).toHaveLength(6);
    expect(checkIntegrity(editor.document)).toEqual([]);
  });

  it("refuses a character inside a character", () => {
    const { editor } = makeEditor();
    const a = unwrap(editor.execute("character.create", {})).characterId;
    const b = unwrap(editor.execute("character.create", {})).characterId;
    const result = editor.execute("node.create", {
      sceneId: a,
      shape: { type: "character", characterId: b },
    });
    expect(result.ok).toBe(false);
    expect(editor.document.characters[b]!.name).toBe("Character 2");
  });

  it("creates and edits vector paths", () => {
    const { editor, sceneId } = makeEditor();
    const id = unwrap(
      editor.execute("node.create", {
        sceneId,
        shape: {
          type: "path",
          segments: [
            { op: "M", x: 0, y: 0 },
            { op: "L", x: 10, y: 10 },
          ],
          stroke: { color: "#112233", width: 6 },
        },
      }),
    ).nodeId;
    const node = editor.document.scenes[sceneId]!.nodes[id]!;
    expect(node).toMatchObject({ type: "path", name: "Path 1", fill: { kind: "none" } });
    expect(
      editor.execute("node.create", {
        sceneId,
        shape: {
          type: "path",
          segments: [
            { op: "L", x: 1, y: 1 },
            { op: "L", x: 2, y: 2 },
          ],
        },
      }).ok,
    ).toBe(false);
    unwrap(
      editor.execute("node.setProps", {
        sceneId,
        nodeId: id,
        props: {
          segments: [{ op: "M", x: 0, y: 0 }, { op: "L", x: 20, y: 0 }, { op: "Z" }],
          fillRule: "evenodd",
        },
      }),
    );
    expect(editor.document.scenes[sceneId]!.nodes[id]).toMatchObject({ fillRule: "evenodd" });
  });

  it("converts shapes to paths in place", () => {
    const { editor, sceneId } = makeEditor();
    const id = rectIn(editor, sceneId, 10, 20);
    unwrap(editor.execute("node.toPath", { sceneId, nodeId: id }));
    const node = editor.document.scenes[sceneId]!.nodes[id]!;
    expect(node.type).toBe("path");
    expect(node.transform).toMatchObject({ x: 10, y: 20 });
    editor.undo();
    expect(editor.document.scenes[sceneId]!.nodes[id]!.type).toBe("rect");
  });
});

describe("characters", () => {
  function boyScene() {
    const { editor, sceneId } = makeEditor();
    const head = rectIn(editor, sceneId, 400, 300, "Head");
    const body = rectIn(editor, sceneId, 400, 360, "Body");
    const tree = rectIn(editor, sceneId, 900, 300, "Tree");
    return { editor, sceneId, head, body, tree };
  }

  it("turns selected objects into a character without moving anything", () => {
    const { editor, sceneId, head, body, tree } = boyScene();
    const before = editor.document.scenes[sceneId]!;
    const headWorld = apply(worldMatrixOf(before, before.nodes[head]!), { x: 0, y: 0 });
    const { characterId, instanceId } = unwrap(
      editor.execute("character.fromNodes", {
        sceneId,
        nodeIds: [body, head],
        name: "Boy",
        origin: { x: 450, y: 410 },
      }),
    );
    const doc = editor.document;
    const scene = doc.scenes[sceneId]!;
    const character = doc.characters[characterId]!;
    expect(scene.rootIds).toEqual([instanceId, tree]);
    expect(scene.nodes[head]).toBeUndefined();
    expect(character.rootIds).toEqual([head, body]);
    expect(character.nodes[head]!.parentId).toBeNull();
    const instance = scene.nodes[instanceId]!;
    expect(instance).toMatchObject({ type: "character", name: "Boy", transform: { x: 450, y: 410 } });
    // instance world · part local = where the head was.
    const partWorld = multiply(worldMatrixOf(scene, instance), matrixOf(character.nodes[head]!.transform));
    expect(round(apply(partWorld, { x: 0, y: 0 }))).toEqual(round(headWorld));
    expect(checkIntegrity(doc)).toEqual([]);
    editor.undo();
    expect(editor.document.scenes[sceneId]!.rootIds).toEqual([head, body, tree]);
    expect(Object.keys(editor.document.characters)).toHaveLength(0);
  });

  it("is reusable across scenes, and edits reach every copy", () => {
    const { editor, sceneId, head, body } = boyScene();
    const { characterId } = unwrap(
      editor.execute("character.fromNodes", { sceneId, nodeIds: [head, body], name: "Boy" }),
    );
    const second = unwrap(editor.execute("scene.create", {})).sceneId;
    const placed = unwrap(
      editor.execute("node.create", { sceneId: second, shape: { type: "character", characterId } }),
    ).nodeId;
    expect(editor.document.scenes[second]!.nodes[placed]!.name).toBe("Boy");
    unwrap(editor.execute("node.update", { sceneId: characterId, nodeId: head, name: "Big head" }));
    expect(editor.document.characters[characterId]!.nodes[head]!.name).toBe("Big head");
    expect(checkIntegrity(editor.document)).toEqual([]);
  });

  it("refuses parts with different parents, locked parts and nested characters", () => {
    const { editor, sceneId, head, body, tree } = boyScene();
    const group = unwrap(editor.execute("node.group", { sceneId, nodeIds: [head, body] })).groupId;
    expect(editor.execute("character.fromNodes", { sceneId, nodeIds: [head, tree] }).ok).toBe(false);
    unwrap(editor.execute("node.update", { sceneId, nodeId: tree, locked: true }));
    expect(editor.execute("character.fromNodes", { sceneId, nodeIds: [tree] }).ok).toBe(false);
    const made = unwrap(editor.execute("character.fromNodes", { sceneId, nodeIds: [group] }));
    expect(editor.execute("character.fromNodes", { sceneId, nodeIds: [made.instanceId] }).ok).toBe(false);
  });

  it("updates details, duplicates and deletes with every placed copy", () => {
    const { editor, sceneId, head, body } = boyScene();
    const { characterId, instanceId } = unwrap(
      editor.execute("character.fromNodes", { sceneId, nodeIds: [head, body], name: "Boy" }),
    );
    unwrap(
      editor.execute("character.update", {
        characterId,
        description: "Main character",
        tags: ["hero", "kid", "hero"],
      }),
    );
    expect(editor.document.characters[characterId]).toMatchObject({
      description: "Main character",
      tags: ["hero", "kid"],
    });
    const copyId = unwrap(editor.execute("character.duplicate", { characterId })).characterId;
    const copy = editor.document.characters[copyId]!;
    expect(copy.name).toBe("Boy copy");
    expect(copy.rootIds).toHaveLength(2);
    expect(copy.rootIds).not.toContain(head);
    expect(checkIntegrity(editor.document)).toEqual([]);
    const deleted = unwrap(editor.execute("character.delete", { characterId }));
    expect(deleted.removedInstances).toBe(1);
    expect(editor.document.scenes[sceneId]!.nodes[instanceId]).toBeUndefined();
    expect(checkIntegrity(editor.document)).toEqual([]);
  });

  it("breaks a placed character apart into an editable group", () => {
    const { editor, sceneId, head, body } = boyScene();
    const { characterId, instanceId } = unwrap(
      editor.execute("character.fromNodes", {
        sceneId,
        nodeIds: [head, body],
        name: "Boy",
        origin: { x: 10, y: 5 },
      }),
    );
    const { groupId } = unwrap(editor.execute("character.detach", { sceneId, nodeId: instanceId }));
    const scene = editor.document.scenes[sceneId]!;
    const group = scene.nodes[groupId]!;
    expect(group).toMatchObject({ type: "group", name: "Boy", transform: { x: 10, y: 5 } });
    expect(group.type === "group" && group.children).toHaveLength(2);
    expect(editor.document.characters[characterId]!.rootIds).toEqual([head, body]);
    expect(checkIntegrity(editor.document)).toEqual([]);
  });
});

describe("paste", () => {
  it("pastes copied trees with fresh IDs and checks references", () => {
    const { editor, sceneId } = makeEditor();
    const a = rectIn(editor, sceneId, 0, 0);
    const b = rectIn(editor, sceneId, 0, 100);
    const group = unwrap(editor.execute("node.group", { sceneId, nodeIds: [a, b] })).groupId;
    const scene = editor.document.scenes[sceneId]!;
    const nodes = [group, a, b].map((id) => scene.nodes[id]!);
    const { nodeIds } = unwrap(
      editor.execute("node.paste", { sceneId, nodes, rootIds: [group], offsetX: 20, offsetY: 20 }),
    );
    const after = editor.document.scenes[sceneId]!;
    expect(after.rootIds).toEqual([group, nodeIds[0]]);
    expect(Object.keys(after.nodes)).toHaveLength(6);
    expect(after.nodes[nodeIds[0]!]!.transform.x).toBe(20);
    expect(checkIntegrity(editor.document)).toEqual([]);

    const missingAsset = {
      ...scene.nodes[a]!,
      type: "image" as const,
      assetId: "ast_00000000zz",
      width: 10,
      height: 10,
    };
    expect(editor.execute("node.paste", { sceneId, nodes: [missingAsset], rootIds: [a] }).ok).toBe(false);
    expect(editor.execute("node.paste", { sceneId, nodes, rootIds: ["nod_zzzzzzzz"] }).ok).toBe(false);
  });

  it("pastes into a character, but not a character into one", () => {
    const { editor, sceneId } = makeEditor();
    const head = rectIn(editor, sceneId, 0, 0, "Head");
    const characterId = unwrap(editor.execute("character.create", { name: "Boy" })).characterId;
    const scene = editor.document.scenes[sceneId]!;
    unwrap(
      editor.execute("node.paste", { sceneId: characterId, nodes: [scene.nodes[head]!], rootIds: [head] }),
    );
    expect(editor.document.characters[characterId]!.rootIds).toHaveLength(1);
    const placed = unwrap(
      editor.execute("node.create", { sceneId, shape: { type: "character", characterId } }),
    ).nodeId;
    const instance = editor.document.scenes[sceneId]!.nodes[placed]!;
    expect(
      editor.execute("node.paste", { sceneId: characterId, nodes: [instance], rootIds: [placed] }).ok,
    ).toBe(false);
  });
});
