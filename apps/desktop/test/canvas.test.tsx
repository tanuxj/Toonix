import type { NodeId, Point, Scene, SceneNode } from "@toonix/core";
import { toScreen } from "@toonix/engine";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useCanvasSession, useTool, useViewSettings } from "../src/features/canvas/canvasState";
import { useStudio } from "../src/stores/studio";
import { FakeSceneView } from "./fakeSceneView";
import { createProject, editorDoc, press, useAppHarness } from "./harness";

useAppHarness();

/** Portrait projects from the harness: 1080 x 1920. The canvas region is 800 x 500 at (0, 0). */
async function openCanvas(name = "Canvas") {
  await createProject(name);
  const canvas = screen.getByTestId("canvas");
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 500);
  await waitFor(() => {
    expect(FakeSceneView.current?.overlay).toBeTruthy();
  });
  return canvas;
}

function view() {
  const v = FakeSceneView.current;
  if (!v) throw new Error("No scene view");
  return v;
}

function scene(): Scene {
  const doc = editorDoc();
  return doc.scenes[doc.sceneOrder[0]!]!;
}

function nodes(): SceneNode[] {
  return Object.values(scene().nodes);
}

/** Screen position (client coordinates) of a world point. */
function at(p: Point): { clientX: number; clientY: number } {
  const s = toScreen(view().camera!, p);
  return { clientX: s.x, clientY: s.y };
}

function pointer(
  el: Element,
  type: "pointerdown" | "pointermove" | "pointerup" | "dblclick" | "contextmenu",
  world: Point,
  mods: { shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; button?: number } = {},
) {
  act(() => {
    el.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...at(world), ...mods }),
    );
  });
}

function drag(el: Element, from: Point, to: Point, mods: { shiftKey?: boolean; altKey?: boolean } = {}) {
  pointer(el, "pointerdown", from, mods);
  pointer(el, "pointermove", { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, mods);
  pointer(el, "pointermove", to, mods);
  pointer(el, "pointerup", to, mods);
}

function click(el: Element, world: Point, mods: { shiftKey?: boolean; ctrlKey?: boolean } = {}) {
  pointer(el, "pointerdown", world, mods);
  pointer(el, "pointerup", world, mods);
}

function drawRect(canvas: Element, x: number, y: number, w: number, h: number): NodeId {
  act(() => {
    useTool.getState().setTool("rect");
  });
  drag(canvas, { x, y }, { x: x + w, y: y + h });
  const id = useStudio.getState().selectedNodeIds[0];
  if (!id) throw new Error("No rectangle was created");
  return id;
}

describe("canvas", () => {
  it("draws the page and fits it into the canvas", async () => {
    await openCanvas();
    const v = view();
    expect(v.scene?.page).toEqual({ width: 1080, height: 1920, background: "#ffffff" });
    // 1920 px tall page in 500 - 2 * 48 px of height.
    expect(v.camera?.zoom).toBeCloseTo(404 / 1920);
    expect(screen.getByRole("button", { name: /^Zoom 21%/ })).toBeTruthy();
  });

  it("draws rectangles and ellipses with the tools, as one undo step each", async () => {
    const canvas = await openCanvas();
    press("r");
    expect(useTool.getState().tool).toBe("rect");
    expect(screen.getByRole("button", { name: "Rectangle" }).getAttribute("aria-pressed")).toBe("true");
    drag(canvas, { x: 100, y: 200 }, { x: 400, y: 350 });
    const rect = nodes()[0]!;
    expect(rect).toMatchObject({ type: "rect", width: 300, height: 150, transform: { x: 250, y: 275 } });
    expect(useStudio.getState().selectedNodeIds).toEqual([rect.id]);
    expect(useTool.getState().tool).toBe("select");

    press("o");
    drag(canvas, { x: 500, y: 500 }, { x: 600, y: 540 }, { shiftKey: true });
    const circle = nodes()[1]!;
    expect(circle).toMatchObject({ type: "ellipse", radiusX: 50, radiusY: 50 });

    press("z", { ctrl: true });
    expect(nodes()).toHaveLength(1);
    press("z", { ctrl: true });
    expect(nodes()).toHaveLength(0);
  });

  it("previews a draft while drawing without changing the document", async () => {
    const canvas = await openCanvas();
    press("r");
    pointer(canvas, "pointerdown", { x: 100, y: 100 });
    pointer(canvas, "pointermove", { x: 300, y: 260 });
    const draft = view().overlay?.draft;
    expect(draft?.kind).toBe("rect");
    const r = draft && draft.kind === "rect" ? draft.rect : null;
    expect([r?.x, r?.y, r?.width, r?.height].map((n) => Math.round(n ?? NaN))).toEqual([100, 100, 200, 160]);
    expect(nodes()).toHaveLength(0);
    pointer(canvas, "pointerup", { x: 300, y: 260 });
    expect(nodes()).toHaveLength(1);
    expect(view().overlay?.draft).toBeNull();
  });

  it("selects by clicking, shift-clicking and marquee", async () => {
    const canvas = await openCanvas();
    const a = drawRect(canvas, 100, 100, 100, 100);
    const b = drawRect(canvas, 400, 100, 100, 100);
    click(canvas, { x: 150, y: 150 });
    expect(useStudio.getState().selectedNodeIds).toEqual([a]);
    click(canvas, { x: 450, y: 150 }, { shiftKey: true });
    expect(useStudio.getState().selectedNodeIds).toEqual([a, b]);
    expect(view().overlay?.selection).toHaveLength(2);
    click(canvas, { x: 900, y: 900 });
    expect(useStudio.getState().selectedNodeIds).toEqual([]);
    drag(canvas, { x: 50, y: 50 }, { x: 460, y: 160 });
    expect(useStudio.getState().selectedNodeIds).toEqual([a, b]);
  });

  it("moves objects with snapping and guides, committing one step on release", async () => {
    const canvas = await openCanvas();
    const id = drawRect(canvas, 100, 100, 200, 100);
    pointer(canvas, "pointerdown", { x: 150, y: 150 });
    // Move so the rectangle's centre lands 3 px from the page's vertical centre line (x = 540).
    pointer(canvas, "pointermove", { x: 150 + 337, y: 150 + 40 });
    const preview = view().scene!.resolved.byId.get(id)!.node;
    expect(preview.transform.x).toBe(540);
    expect(view().overlay?.guides.some((g) => g.axis === "x" && g.value === 540)).toBe(true);
    // The document has not changed yet.
    expect(scene().nodes[id]!.transform.x).toBe(200);
    pointer(canvas, "pointerup", { x: 150 + 337, y: 150 + 40 });
    expect(scene().nodes[id]!.transform).toMatchObject({ x: 540, y: 190 });
    expect(view().overlay?.guides).toEqual([]);
    press("z", { ctrl: true });
    expect(scene().nodes[id]!.transform).toMatchObject({ x: 200, y: 150 });
  });

  it("resizes from a handle and rotates in 15° steps with Shift", async () => {
    const canvas = await openCanvas();
    const id = drawRect(canvas, 100, 100, 200, 100);
    act(() => {
      useViewSettings.getState().set({ snapToObjects: false });
    });
    // Bottom-right handle at (300, 200).
    drag(canvas, { x: 300, y: 200 }, { x: 400, y: 260 });
    expect(scene().nodes[id]).toMatchObject({ width: 300, height: 160, transform: { x: 250, y: 180 } });

    // Just outside the top-right corner (400, 100) is the rotate zone.
    pointer(canvas, "pointerdown", { x: 400 + 10 / view().camera!.zoom, y: 100 - 10 / view().camera!.zoom });
    pointer(canvas, "pointermove", { x: 400, y: 400 }, { shiftKey: true });
    pointer(canvas, "pointerup", { x: 400, y: 400 }, { shiftKey: true });
    const rotation = scene().nodes[id]!.transform.rotation;
    expect(rotation % 15).toBe(0);
    expect(rotation).not.toBe(0);
  });

  it("groups, enters groups by double-click, ungroups and duplicates", async () => {
    const canvas = await openCanvas();
    const a = drawRect(canvas, 100, 100, 100, 100);
    const b = drawRect(canvas, 300, 100, 100, 100);
    act(() => {
      useStudio.getState().select([a, b]);
    });
    press("g", { ctrl: true });
    const group = useStudio.getState().selectedNodeIds[0]!;
    expect(scene().nodes[group]).toMatchObject({ type: "group", children: [a, b] });
    expect(scene().rootIds).toEqual([group]);

    // A click selects the group; a double-click goes inside it.
    click(canvas, { x: 150, y: 150 });
    expect(useStudio.getState().selectedNodeIds).toEqual([group]);
    pointer(canvas, "dblclick", { x: 150, y: 150 });
    expect(useCanvasSession.getState().scope).toBe(group);
    expect(useStudio.getState().selectedNodeIds).toEqual([a]);
    // Escape clears the selection, then leaves the group.
    press("Escape");
    press("Escape");
    expect(useCanvasSession.getState().scope).toBeNull();
    expect(useStudio.getState().selectedNodeIds).toEqual([group]);

    press("g", { ctrl: true, shift: true });
    expect(scene().rootIds).toEqual([a, b]);
    expect(useStudio.getState().selectedNodeIds).toEqual([a, b]);

    press("d", { ctrl: true });
    expect(nodes()).toHaveLength(4);
    expect(nodes().map((n) => n.name)).toContain("Rectangle 1 copy");
  });

  it("changes stacking order with shortcuts and nudges with the arrow keys", async () => {
    const canvas = await openCanvas();
    const a = drawRect(canvas, 100, 100, 100, 100);
    const b = drawRect(canvas, 150, 150, 100, 100);
    act(() => {
      useStudio.getState().select([a]);
    });
    press("]", { ctrl: true, code: "BracketRight" });
    expect(scene().rootIds).toEqual([b, a]);
    press("[", { ctrl: true, shift: true, code: "BracketLeft" });
    expect(scene().rootIds).toEqual([a, b]);

    canvas.focus();
    press("ArrowRight");
    press("ArrowRight", { shift: true });
    press("ArrowDown");
    expect(scene().nodes[a]!.transform).toMatchObject({ x: 161, y: 151 });
    // Consecutive nudges are one undo step.
    press("z", { ctrl: true });
    expect(scene().nodes[a]!.transform).toMatchObject({ x: 150, y: 150 });
  });

  it("creates and edits text inline", async () => {
    const canvas = await openCanvas();
    press("t");
    click(canvas, { x: 200, y: 300 });
    const editor = await screen.findByRole("textbox", { name: "Text" });
    fireEvent.change(editor, { target: { value: "Hello\nworld" } });
    fireEvent.blur(editor);
    const text = nodes()[0]!;
    expect(text).toMatchObject({ type: "text", text: "Hello\nworld" });
    // The top-left of the text stays where it was clicked; its pivot is its middle.
    expect(text.transform.x - text.transform.pivotX).toBeCloseTo(200);
    expect(text.transform.y - text.transform.pivotY).toBeCloseTo(300);
    expect(useTool.getState().tool).toBe("select");

    // Double-click to edit; emptying the text removes it.
    pointer(canvas, "dblclick", { x: 210, y: 310 });
    const again = await screen.findByRole("textbox", { name: "Text" });
    expect((again as HTMLTextAreaElement).value).toBe("Hello\nworld");
    expect(view().scene!.resolved.byId.get(text.id)!.visible).toBe(false);
    fireEvent.change(again, { target: { value: "" } });
    fireEvent.keyDown(again, { key: "Escape" });
    expect(nodes()).toHaveLength(0);
  });

  it("draws polygons point by point and lines with the line tool", async () => {
    const canvas = await openCanvas();
    press("y");
    click(canvas, { x: 100, y: 100 });
    click(canvas, { x: 300, y: 100 });
    click(canvas, { x: 200, y: 300 });
    expect(view().overlay?.draft?.kind).toBe("polyline");
    press("Enter");
    const poly = nodes()[0]!;
    expect(poly).toMatchObject({ type: "polygon", closed: true, points: [0, 0, 200, 0, 100, 200] });
    expect(poly.transform).toMatchObject({ x: 200, y: 200 });

    press("l");
    drag(canvas, { x: 100, y: 500 }, { x: 400, y: 520 }, { shiftKey: true });
    const line = nodes()[1]!;
    // Shift keeps lines at 45° steps: this one is horizontal.
    expect(line).toMatchObject({ type: "polygon", closed: false });
    expect(line.type === "polygon" && line.points[3]).toBe(0);
  });

  it("zooms with Ctrl+wheel and shortcuts, and pans with Space-drag", async () => {
    const canvas = await openCanvas();
    const before = view().camera!;
    act(() => {
      canvas.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaY: -200,
          ctrlKey: true,
          clientX: 400,
          clientY: 250,
        }),
      );
    });
    expect(view().camera!.zoom).toBeGreaterThan(before.zoom);
    press("0", { shift: true, code: "Digit0" });
    expect(view().camera!.zoom).toBe(1);
    expect(useCanvasSession.getState().zoom).toBe(1);

    const cam = view().camera!;
    act(() => {
      canvas.dispatchEvent(new MouseEvent("pointerenter"));
    });
    fireEvent.keyDown(canvas, { key: " " });
    act(() => {
      canvas.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }),
      );
      canvas.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 160, clientY: 130 }));
      canvas.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 160, clientY: 130 }));
    });
    fireEvent.keyUp(canvas, { key: " " });
    expect(view().camera).toMatchObject({ x: cam.x + 60, y: cam.y + 30 });
    expect(nodes()).toHaveLength(0);

    press("1", { shift: true, code: "Digit1" });
    expect(view().camera!.zoom).toBeCloseTo(404 / 1920);
  });

  it("shows grid and safe areas from the view menu", async () => {
    await openCanvas();
    fireEvent.click(screen.getByRole("button", { name: /^Zoom \d+%/ }));
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: /^Show grid/ }));
    expect(view().overlay?.grid).toBe(20);
    fireEvent.click(screen.getByRole("button", { name: /^Zoom \d+%/ }));
    const safe = await screen.findByRole("menuitemcheckbox", { name: /^Show safe areas/ });
    expect(safe.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(safe);
    expect(view().overlay?.safeAreas).toBe(true);
  });

  it("edits shape properties in the inspector", async () => {
    const canvas = await openCanvas();
    const id = drawRect(canvas, 100, 100, 200, 100);
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    const width = within(inspector).getByLabelText("Width");
    fireEvent.change(width, { target: { value: "320" } });
    fireEvent.blur(width);
    expect(scene().nodes[id]).toMatchObject({ width: 320 });
    fireEvent.click(within(inspector).getByRole("checkbox", { name: "Stroke" }));
    expect(scene().nodes[id]).toMatchObject({ stroke: { paint: { kind: "solid" }, width: 4 } });
    fireEvent.click(within(inspector).getByRole("button", { name: "Align centres horizontally (to page)" }));
    expect(scene().nodes[id]!.transform.x).toBe(540);
  });

  it("reorders and nests layers by dragging in the layers panel", async () => {
    const canvas = await openCanvas();
    const a = drawRect(canvas, 100, 100, 100, 100);
    const b = drawRect(canvas, 300, 100, 100, 100);
    act(() => {
      useStudio.getState().select([a]);
    });
    press("g", { ctrl: true });
    const group = useStudio.getState().selectedNodeIds[0]!;
    const list = screen.getByRole("listbox", { name: "Layers" });
    const rows = within(list).getAllByRole("option");
    // Rows: Rectangle 2 (top), Group 1, Rectangle 1. Give them positions for the drag.
    rows.forEach((row, i) => {
      row.getBoundingClientRect = () => new DOMRect(0, 100 + i * 30, 200, 30);
    });
    const rowB = rows.find((r) => r.dataset.layerId === b)!;
    const rowGroup = rows.find((r) => r.dataset.layerId === group)!;
    const groupTop = rowGroup.getBoundingClientRect().top;
    fireEvent.pointerDown(rowB, { button: 0, clientX: 10, clientY: rowB.getBoundingClientRect().top + 5 });
    act(() => {
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 10, clientY: groupTop + 15 }));
    });
    expect(rowGroup.className).toContain("is-drop-inside");
    act(() => {
      window.dispatchEvent(new MouseEvent("pointerup", { clientX: 10, clientY: groupTop + 15 }));
    });
    expect(scene().nodes[group]).toMatchObject({ children: [a, b] });
    expect(scene().nodes[b]!.parentId).toBe(group);
  });
});
