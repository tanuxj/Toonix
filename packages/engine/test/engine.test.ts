import {
  ProjectEditor,
  apply,
  createProject,
  sequentialIds,
  type NodeId,
  type Scene,
  type SceneId,
  type Transform,
} from "@toonix/core";
import { describe, expect, it } from "vitest";
import {
  boxPlacement,
  collectSnapTargets,
  constrainAngle,
  dragRect,
  estimateTextWidth,
  evaluateScene,
  fitRect,
  hitTest,
  layoutText,
  marqueeSelect,
  nextZoomStep,
  ownBounds,
  parentWorldOf,
  polylinePlacement,
  resize,
  rotated,
  selectionTarget,
  snapMove,
  snapPoint,
  toScreen,
  toWorld,
  worldBounds,
  worldCorners,
  zoomAround,
  type TextNodeData,
} from "../src/index.js";

const NOW = "2026-01-01T00:00:00.000Z";

function setup() {
  const ids = sequentialIds();
  const doc = createProject({ name: "Engine", now: NOW, ids, appVersion: "test" });
  const editor = new ProjectEditor(doc, { ids, now: () => NOW });
  const sceneId = doc.sceneOrder[0] as SceneId;
  const scene = () => editor.document.scenes[sceneId] as Scene;
  const add = (
    shape: Parameters<typeof editor.execute<"node.create">>[1]["shape"],
    transform: Partial<Transform> = {},
    parentId?: NodeId,
  ) => {
    const result = editor.execute("node.create", {
      sceneId,
      shape,
      transform,
      ...(parentId ? { parentId } : {}),
    });
    if (!result.ok) throw new Error(result.error.message);
    return result.value.nodeId;
  };
  return { editor, sceneId, scene, add };
}

const near = (p: { x: number; y: number }) => ({
  x: Math.round(p.x * 100) / 100,
  y: Math.round(p.y * 100) / 100,
});

describe("evaluate", () => {
  it("resolves world matrices, opacity, visibility and locks through groups", () => {
    const { editor, sceneId, scene, add } = setup();
    const group = add({ type: "group" }, { x: 100, y: 100, rotation: 90 });
    const r = add({ type: "rect", width: 10, height: 20 }, { x: 5 }, group);
    editor.execute("node.update", { sceneId, nodeId: group, opacity: 0.5, visible: false });
    editor.execute("node.update", { sceneId, nodeId: r, opacity: 0.5 });
    editor.execute("node.update", { sceneId, nodeId: r, locked: true });
    const resolved = evaluateScene(scene());
    expect(resolved.order.map((n) => n.node.id)).toEqual([group, r]);
    const item = resolved.byId.get(r)!;
    expect(near(apply(item.world, { x: 0, y: 0 }))).toEqual({ x: 100, y: 105 });
    expect(item.opacity).toBe(0.25);
    expect(item.visible).toBe(false);
    expect(item.locked).toBe(true);
    expect(item.bounds).toEqual({ x: 0, y: 0, width: 10, height: 20 });
    expect(resolved.byId.get(group)!.bounds).toBeNull();
  });

  it("applies live overrides without touching the document", () => {
    const { scene, add } = setup();
    const r = add({ type: "rect", width: 10, height: 10 });
    const before = scene().nodes[r];
    const resolved = evaluateScene(scene(), {
      overrides: new Map([[r, { transform: { x: 50 }, props: { width: 40 } }]]),
    });
    expect(resolved.byId.get(r)!.node).toMatchObject({ width: 40, transform: { x: 50 } });
    expect(scene().nodes[r]).toBe(before);
    // Nodes without overrides keep their identity, so the renderer can skip them.
    const plain = evaluateScene(scene());
    expect(plain.byId.get(r)!.node).toBe(before);
  });

  it("computes group bounds from their contents, in any space", () => {
    const { scene, add } = setup();
    const group = add({ type: "group" }, { x: 10, y: 10, rotation: 90 });
    add({ type: "rect", width: 100, height: 20 }, {}, group);
    add({ type: "ellipse", radiusX: 5, radiusY: 5 }, { x: 200 }, group);
    const resolved = evaluateScene(scene());
    expect(ownBounds(resolved, group)).toEqual({ x: 0, y: -5, width: 205, height: 25 });
    const wb = worldBounds(resolved, group)!;
    expect(near({ x: wb.x, y: wb.y })).toEqual({ x: -10, y: 10 });
    expect(near({ x: wb.width, y: wb.height })).toEqual({ x: 25, y: 205 });
    expect(worldCorners(resolved, group)).toHaveLength(4);
  });
});

describe("hit testing and selection", () => {
  it("finds the top-most object and respects shape outlines", () => {
    const { editor, sceneId, scene, add } = setup();
    const back = add({ type: "rect", width: 100, height: 100 });
    const circle = add({ type: "ellipse", radiusX: 20, radiusY: 20 }, { x: 50, y: 50 });
    const line = add({ type: "polygon", points: [0, 0, 100, 0], closed: false }, { y: 150 });
    let resolved = evaluateScene(scene());
    expect(hitTest(resolved, { x: 50, y: 50 }, 1)?.node.id).toBe(circle);
    // The circle's bounding-box corner is outside the circle itself.
    expect(hitTest(resolved, { x: 33, y: 33 }, 1)?.node.id).toBe(back);
    expect(hitTest(resolved, { x: 50, y: 152 }, 1)?.node.id).toBe(line);
    expect(hitTest(resolved, { x: 50, y: 170 }, 1)).toBeNull();

    editor.execute("node.update", { sceneId, nodeId: circle, visible: false });
    editor.execute("node.update", { sceneId, nodeId: back, locked: true });
    resolved = evaluateScene(scene());
    expect(hitTest(resolved, { x: 50, y: 50 }, 1)).toBeNull();
  });

  it("rotated objects are hit where they appear", () => {
    const { scene, add } = setup();
    const r = add({ type: "rect", width: 100, height: 10 }, { x: 0, y: 0, rotation: 90 });
    const resolved = evaluateScene(scene());
    expect(hitTest(resolved, { x: -5, y: 50 }, 0)?.node.id).toBe(r);
    expect(hitTest(resolved, { x: 50, y: 5 }, 0)).toBeNull();
  });

  it("clicks select the object at the level of the entered group", () => {
    const { scene, add } = setup();
    const outer = add({ type: "group" });
    const inner = add({ type: "group" }, {}, outer);
    const leaf = add({ type: "rect", width: 10, height: 10 }, {}, inner);
    const other = add({ type: "rect", width: 10, height: 10 }, { x: 100 });
    const resolved = evaluateScene(scene());
    expect(selectionTarget(resolved, leaf, null)).toEqual({ id: outer, scope: null });
    expect(selectionTarget(resolved, leaf, outer)).toEqual({ id: inner, scope: outer });
    expect(selectionTarget(resolved, leaf, inner)).toEqual({ id: leaf, scope: inner });
    // Clicking outside the entered group leaves it.
    expect(selectionTarget(resolved, other, inner)).toEqual({ id: other, scope: null });
  });

  it("marquee selects objects it touches at the current level", () => {
    const { scene, add } = setup();
    const a = add({ type: "rect", width: 10, height: 10 });
    const g = add({ type: "group" });
    const b = add({ type: "rect", width: 10, height: 10 }, { x: 50 }, g);
    add({ type: "rect", width: 10, height: 10 }, { x: 200 });
    const resolved = evaluateScene(scene());
    expect(marqueeSelect(resolved, { x: -5, y: -5, width: 60, height: 20 }, null)).toEqual([a, g]);
    expect(marqueeSelect(resolved, { x: -5, y: -5, width: 60, height: 20 }, g)).toEqual([b]);
  });
});

describe("camera", () => {
  it("converts between screen and world and zooms around the pointer", () => {
    const cam = { zoom: 2, x: 100, y: 50 };
    expect(toScreen(cam, { x: 10, y: 10 })).toEqual({ x: 120, y: 70 });
    expect(toWorld(cam, { x: 120, y: 70 })).toEqual({ x: 10, y: 10 });
    const zoomed = zoomAround(cam, { x: 120, y: 70 }, 4);
    expect(toWorld(zoomed, { x: 120, y: 70 })).toEqual({ x: 10, y: 10 });
    expect(zoomAround(cam, { x: 0, y: 0 }, 1000).zoom).toBe(64);
  });

  it("fits a page and steps through zoom levels", () => {
    const cam = fitRect({ x: 0, y: 0, width: 1920, height: 1080 }, 1000, 600, 50);
    expect(cam.zoom).toBeCloseTo(500 / 1080);
    expect(near(toScreen(cam, { x: 960, y: 540 }))).toEqual({ x: 500, y: 300 });
    expect(nextZoomStep(1, 1)).toBe(1.25);
    expect(nextZoomStep(1, -1)).toBe(0.75);
    expect(nextZoomStep(0.47, 1)).toBe(0.5);
  });
});

describe("snapping", () => {
  it("snaps edges and centres to other objects and the page, with guides", () => {
    const { scene, add } = setup();
    const moving = add({ type: "rect", width: 100, height: 100 });
    add({ type: "rect", width: 50, height: 50 }, { x: 300, y: 400 });
    const resolved = evaluateScene(scene());
    const targets = collectSnapTargets(resolved, new Set([moving]), {
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    });
    const box = worldBounds(resolved, moving)!;
    // Moving right by 197 puts the right edge 3 px short of x = 300.
    const result = snapMove(box, 197, 0, targets, { objects: true, grid: null, threshold: 5 });
    expect(result.dx).toBe(200);
    expect(result.guides.some((g) => g.axis === "x" && g.value === 300)).toBe(true);
    // Page centre: box centre at 960.
    const centred = snapMove(box, 908, 0, targets, { objects: true, grid: null, threshold: 5 });
    expect(centred.dx).toBe(910);
    // Without objects, positions round to the grid.
    expect(snapMove(box, 23, 0, targets, { objects: false, grid: 10, threshold: 5 }).dx).toBe(20);
    expect(snapMove(box, 23, 0, targets, { objects: true, grid: null, threshold: 2 }).dx).toBe(23);
  });

  it("snaps single points", () => {
    const targets = { xs: [{ value: 100, from: 0, to: 50 }], ys: [] };
    const { point, guides } = snapPoint({ x: 98, y: 33 }, targets, { objects: true, grid: 10, threshold: 4 });
    expect(point).toEqual({ x: 100, y: 30 });
    expect(guides).toEqual([{ axis: "x", value: 100, from: 0, to: 50 }]);
  });
});

describe("direct manipulation", () => {
  it("resizes a rectangle from a corner, keeping the opposite corner in place", () => {
    const { scene, add } = setup();
    const r = add({ type: "rect", width: 100, height: 50 }, { x: 50, y: 25, pivotX: 50, pivotY: 25 });
    const resolved = evaluateScene(scene());
    const item = resolved.byId.get(r)!;
    const result = resize({
      item,
      box: ownBounds(resolved, r)!,
      parentWorld: parentWorldOf(resolved, r),
      handle: "se",
      pointer: { x: 200, y: 100 },
      keepAspect: false,
      fromCenter: false,
    });
    expect(result.props).toEqual({ width: 200, height: 100 });
    expect(result.transform).toMatchObject({ x: 100, y: 50, pivotX: 100, pivotY: 50, scaleX: 1 });
  });

  it("resizes rotated objects along their own axes and keeps aspect with Shift", () => {
    const { scene, add } = setup();
    const r = add({ type: "rect", width: 100, height: 50 }, { x: 0, y: 0, rotation: 90 });
    const resolved = evaluateScene(scene());
    const item = resolved.byId.get(r)!;
    // Local +x points down the screen after the turn: dragging the east handle down to y = 150.
    const result = resize({
      item,
      box: ownBounds(resolved, r)!,
      parentWorld: parentWorldOf(resolved, r),
      handle: "e",
      pointer: { x: -25, y: 150 },
      keepAspect: true,
      fromCenter: false,
    });
    expect(result.props!.width).toBeCloseTo(150);
    expect(result.props!.height).toBeCloseTo(75);
  });

  it("scales groups, text and polygons instead of resizing them", () => {
    const { scene, add } = setup();
    const p = add({ type: "polygon", points: [0, 0, 100, 0, 100, 100], closed: true });
    const resolved = evaluateScene(scene());
    const result = resize({
      item: resolved.byId.get(p)!,
      box: ownBounds(resolved, p)!,
      parentWorld: parentWorldOf(resolved, p),
      handle: "w",
      pointer: { x: -100, y: 50 },
      keepAspect: false,
      fromCenter: false,
    });
    expect(result.props).toBeNull();
    expect(result.transform).toMatchObject({ scaleX: 2, scaleY: 1, x: -100 });
  });

  it("rotates around the pivot with optional 15° steps", () => {
    expect(rotated(0, { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }, [1, 0, 0, 1, 0, 0], false)).toBe(90);
    expect(rotated(0, { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 2 }, [1, 0, 0, 1, 0, 0], true)).toBe(15);
    expect(rotated(170, { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }, [1, 0, 0, 1, 0, 0], false)).toBe(
      -100,
    );
  });

  it("turns drags into shapes", () => {
    expect(dragRect({ x: 10, y: 10 }, { x: 0, y: 40 }, false, false)).toEqual({
      x: 0,
      y: 10,
      width: 10,
      height: 30,
    });
    expect(dragRect({ x: 10, y: 10 }, { x: 20, y: 40 }, true, false)).toEqual({
      x: 10,
      y: 10,
      width: 30,
      height: 30,
    });
    expect(dragRect({ x: 10, y: 10 }, { x: 20, y: 15 }, false, true)).toEqual({
      x: 0,
      y: 5,
      width: 20,
      height: 10,
    });
    expect(near(constrainAngle({ x: 0, y: 0 }, { x: 10, y: 1 }))).toEqual({ x: 10.05, y: 0 });
    const box = boxPlacement({ x: 100, y: 100, width: 50, height: 20 }, [1, 0, 0, 1, 0, 0], false);
    expect(box).toEqual({
      width: 50,
      height: 20,
      transform: { x: 125, y: 110, rotation: 0, pivotX: 25, pivotY: 10 },
    });
    const line = polylinePlacement(
      [
        { x: 10, y: 10 },
        { x: 110, y: 60 },
      ],
      [1, 0, 0, 1, 0, 0],
    );
    expect(line).toEqual({ points: [0, 0, 100, 50], transform: { x: 60, y: 35, pivotX: 50, pivotY: 25 } });
  });
});

describe("text layout", () => {
  const base: TextNodeData = {
    id: "nod_00000001" as NodeId,
    name: "T",
    parentId: null,
    type: "text",
    transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, pivotX: 0, pivotY: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    text: "Hello brave new world",
    fontFamily: "Inter",
    fontSize: 20,
    fontWeight: 400,
    align: "left",
    lineHeight: 1.5,
    maxWidth: null,
    fill: { kind: "solid", color: "#000000" },
  };
  const mono = (s: string) => s.length * 10;

  it("keeps lines as typed without a wrap width", () => {
    const layout = layoutText({ ...base, text: "one\ntwo three" }, mono);
    expect(layout.lines).toEqual(["one", "two three"]);
    expect(layout.width).toBe(90);
    expect(layout.height).toBe(60);
  });

  it("wraps between words at the wrap width", () => {
    const layout = layoutText({ ...base, maxWidth: 100 }, mono);
    expect(layout.lines).toEqual(["Hello", "brave new", "world"]);
    expect(layout.width).toBe(100);
  });

  it("estimates widths when no canvas is available", () => {
    expect(estimateTextWidth("Hello", "400 20px Inter")).toBeGreaterThan(40);
    expect(estimateTextWidth("Hello", "700 20px Inter")).toBeGreaterThan(
      estimateTextWidth("Hello", "400 20px Inter"),
    );
  });
});
