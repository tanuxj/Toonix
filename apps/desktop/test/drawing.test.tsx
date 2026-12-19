import type { NodeId, Point, Scene, SceneNode } from "@toonix/core";
import { toScreen } from "@toonix/engine";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useDrawStyle, useTool } from "../src/features/canvas/canvasState";
import { useStudio } from "../src/stores/studio";
import { FakeSceneView } from "./fakeSceneView";
import { createProject, editorDoc, press, useAppHarness } from "./harness";

useAppHarness();

async function openCanvas(name = "Drawing") {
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

function scene(index = 0): Scene {
  const doc = editorDoc();
  return doc.scenes[doc.sceneOrder[index]!]!;
}

function nodes(index = 0): SceneNode[] {
  return Object.values(scene(index).nodes);
}

function at(p: Point): { clientX: number; clientY: number } {
  const s = toScreen(view().camera!, p);
  return { clientX: s.x, clientY: s.y };
}

type Kind = "pointerdown" | "pointermove" | "pointerup" | "dblclick" | "contextmenu";

function pointer(el: Element, type: Kind, world: Point, mods: { shiftKey?: boolean } = {}) {
  act(() => {
    el.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...at(world), ...mods }),
    );
  });
}

function drag(el: Element, from: Point, to: Point, mods: { shiftKey?: boolean } = {}) {
  pointer(el, "pointerdown", from, mods);
  pointer(el, "pointermove", { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, mods);
  pointer(el, "pointermove", to, mods);
  pointer(el, "pointerup", to, mods);
}

function click(el: Element, world: Point, mods: { shiftKey?: boolean } = {}) {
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

function only<T>(list: T[]): T {
  expect(list).toHaveLength(1);
  return list[0]!;
}

function pathOf(node: SceneNode | undefined) {
  if (node?.type !== "path") throw new Error(`Expected a path, got ${String(node?.type)}`);
  return node;
}

describe("vector drawing", () => {
  it("draws a closed curved shape with the pen, filled with the drawing style", async () => {
    const canvas = await openCanvas();
    act(() => {
      useDrawStyle.setState({ strokeColor: "#112233", strokeWidth: 6, fillColor: "#ffcc00" });
    });
    press("p");
    expect(useTool.getState().tool).toBe("pen");
    click(canvas, { x: 200, y: 200 });
    click(canvas, { x: 500, y: 200 });
    // A drag places a smooth point with handles.
    drag(canvas, { x: 500, y: 500 }, { x: 600, y: 560 });
    expect(view().overlay?.draft?.kind).toBe("path");
    expect(nodes()).toHaveLength(0);
    // Clicking the first point closes the shape.
    click(canvas, { x: 200, y: 200 });
    const path = pathOf(only(nodes()));
    expect(path.segments.at(-1)).toEqual({ op: "Z" });
    expect(path.segments.some((s) => s.op === "C")).toBe(true);
    expect(path.fill).toEqual({ kind: "solid", color: "#ffcc00" });
    expect(path.stroke).toMatchObject({ width: 6, paint: { kind: "solid", color: "#112233" } });
    // The pen stays active for the next shape, and the whole shape is one undo step.
    expect(useTool.getState().tool).toBe("pen");
    press("z", { ctrl: true });
    expect(nodes()).toHaveLength(0);
  });

  it("finishes an open pen line with Enter and removes the last point with Backspace", async () => {
    const canvas = await openCanvas();
    press("p");
    click(canvas, { x: 100, y: 100 });
    click(canvas, { x: 300, y: 100 });
    click(canvas, { x: 300, y: 400 });
    press("Backspace");
    press("Enter");
    const path = pathOf(only(nodes()));
    expect(path.segments.map((s) => s.op)).toEqual(["M", "L"]);
    expect(path.fill).toEqual({ kind: "none" });
    // Placed with its top-left at the drawn line's corner.
    expect(path.transform.x).toBeCloseTo(200);
    expect(path.transform.y).toBeCloseTo(100);
  });

  it("draws a smoothed freehand stroke with the pencil", async () => {
    const canvas = await openCanvas();
    press("n");
    expect(useTool.getState().tool).toBe("pencil");
    pointer(canvas, "pointerdown", { x: 100, y: 300 });
    for (let i = 1; i <= 40; i++)
      pointer(canvas, "pointermove", { x: 100 + i * 10, y: 300 + Math.sin(i / 4) * 80 });
    pointer(canvas, "pointerup", { x: 500, y: 300 });
    const path = pathOf(only(nodes()));
    expect(path.segments[0]?.op).toBe("M");
    // Simplified: far fewer segments than the 41 samples, and curved.
    expect(path.segments.length).toBeLessThan(30);
    expect(path.segments.some((s) => s.op === "C")).toBe(true);
    expect(path.fill).toEqual({ kind: "none" });
  });

  it("edits points: drags an anchor as one undo step and exits with Escape", async () => {
    const canvas = await openCanvas();
    press("p");
    click(canvas, { x: 100, y: 100 });
    click(canvas, { x: 400, y: 100 });
    click(canvas, { x: 400, y: 400 });
    press("Enter");
    press("v");
    const id = only(nodes()).id;
    act(() => {
      useStudio.getState().select([id]);
    });
    press("Enter");
    const points = view().overlay?.points;
    expect(points?.anchors).toHaveLength(3);
    expect(screen.getAllByRole("status").some((el) => /point/i.test(el.textContent))).toBe(true);
    drag(canvas, { x: 400, y: 400 }, { x: 450, y: 600 });
    const moved = view().overlay?.points?.anchors[2];
    expect(moved?.x).toBeCloseTo(450);
    expect(moved?.y).toBeCloseTo(600);
    const original = view().scene?.resolved.byId.get(id);
    expect(original).toBeTruthy();
    const edited = pathOf(nodes()[0]).segments;
    press("Escape");
    expect(view().overlay?.points).toBeFalsy();
    press("z", { ctrl: true });
    const undone = pathOf(nodes()[0]).segments;
    expect(undone).not.toEqual(edited);
    expect(undone).toHaveLength(edited.length);
    press("z", { ctrl: true, shift: true });
    expect(pathOf(nodes()[0]).segments).toEqual(edited);
  });

  it("turns a rectangle into an editable path, keeping its id", async () => {
    const canvas = await openCanvas();
    const id = drawRect(canvas, 100, 100, 200, 100);
    fireEvent.click(screen.getByRole("button", { name: "Convert to path" }));
    const path = pathOf(scene().nodes[id]);
    expect(path.segments.filter((s) => s.op === "L").length).toBeGreaterThanOrEqual(3);
  });

  it("copies, pastes with an offset, and cuts", async () => {
    const canvas = await openCanvas();
    drawRect(canvas, 100, 100, 200, 100);
    press("c", { ctrl: true });
    press("v", { ctrl: true });
    expect(nodes()).toHaveLength(2);
    const [a, b] = nodes();
    expect(b!.id).not.toBe(a!.id);
    expect(b!.transform.x - a!.transform.x).toBeCloseTo(20);
    expect(useStudio.getState().selectedNodeIds).toEqual([b!.id]);
    press("x", { ctrl: true });
    expect(nodes()).toHaveLength(1);
    press("v", { ctrl: true });
    expect(nodes()).toHaveLength(2);
  });

  it("picks a fill colour from the colour picker", async () => {
    const canvas = await openCanvas();
    const id = drawRect(canvas, 100, 100, 200, 100);
    fireEvent.click(screen.getByRole("button", { name: "Choose fill colour" }));
    const dialog = screen.getByRole("dialog", { name: "Fill colour picker" });
    const hex = within(dialog).getByLabelText("Hex colour");
    fireEvent.change(hex, { target: { value: "#1e90ff" } });
    fireEvent.keyDown(hex, { key: "Enter" });
    fireEvent.blur(hex);
    await waitFor(() => {
      expect(scene().nodes[id]).toMatchObject({ fill: { kind: "solid", color: "#1e90ff" } });
    });
  });
});

describe("characters", () => {
  async function makeCharacter() {
    const canvas = await openCanvas("Characters");
    const head = drawRect(canvas, 400, 400, 200, 200);
    const body = drawRect(canvas, 420, 600, 160, 300);
    act(() => {
      useStudio.getState().select([head, body]);
    });
    fireEvent.click(screen.getByRole("button", { name: "Make character" }));
    const doc = editorDoc();
    const character = only(Object.values(doc.characters));
    return { canvas, head, body, character };
  }

  it("makes a reusable character from selected parts, placed where they were", async () => {
    const { head, body, character } = await makeCharacter();
    expect(Object.keys(character.nodes).sort()).toEqual([head, body].sort());
    const instance = only(nodes());
    expect(instance).toMatchObject({ type: "character", characterId: character.id });
    // The anchor is the bottom centre of the parts.
    expect(instance.transform.x).toBeCloseTo(500);
    expect(instance.transform.y).toBeCloseTo(900);
    expect(useStudio.getState().selectedNodeIds).toEqual([instance.id]);
    // The parts render through the instance.
    expect(view().scene?.resolved.partsOf.get(instance.id)).toHaveLength(2);
    // The library lists it.
    const library = await screen.findByRole("listbox", { name: "Character library" });
    expect(within(library).getByRole("option", { name: character.name })).toBeTruthy();
    expect(within(library).getByText(/2 parts · placed once/)).toBeTruthy();
    // The new character's name is ready to type over; leaving it unchanged adds no undo step.
    const rename = screen.getByRole("textbox", { name: `Rename ${character.name}` });
    expect(document.activeElement).toBe(rename);
    fireEvent.blur(rename);
    press("z", { ctrl: true });
    expect(Object.keys(editorDoc().characters)).toHaveLength(0);
    expect(nodes()).toHaveLength(2);
  });

  it("edits a character's parts on their own and returns to the scene with Done", async () => {
    const { canvas, head, character } = await makeCharacter();
    // Double-click a part of the placed character.
    pointer(canvas, "dblclick", { x: 500, y: 450 });
    expect(useStudio.getState().editingCharacterId).toBe(character.id);
    expect(useStudio.getState().selectedNodeIds).toEqual([head]);
    const bar = screen.getByRole("region", { name: "Character editing" });
    expect(within(bar).getByText(`Editing ${character.name}`)).toBeTruthy();
    expect(view().scene?.page).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Scenes" }));
    expect(screen.getByRole("heading", { name: `Parts of ${character.name}` })).toBeTruthy();
    // Draw a new part (an eye) inside the character.
    act(() => {
      useTool.getState().setTool("ellipse");
    });
    drag(canvas, { x: -40, y: -440 }, { x: -20, y: -420 });
    const updated = editorDoc().characters[character.id]!;
    expect(Object.keys(updated.nodes)).toHaveLength(3);
    expect(nodes()).toHaveLength(1);
    fireEvent.click(within(bar).getByRole("button", { name: "Done" }));
    expect(useStudio.getState().editingCharacterId).toBeNull();
    expect(view().scene?.page).toBeTruthy();
    // The placed copy now shows three parts and is selected again.
    const instance = only(nodes());
    expect(view().scene?.resolved.partsOf.get(instance.id)).toHaveLength(3);
    expect(useStudio.getState().selectedNodeIds).toEqual([instance.id]);
  });

  it("places the same character in another scene from the library", async () => {
    const { character } = await makeCharacter();
    fireEvent.click(screen.getByRole("tab", { name: "Scenes" }));
    fireEvent.click(screen.getByRole("button", { name: "New scene" }));
    await waitFor(() => {
      expect(useStudio.getState().activeSceneId).toBe(editorDoc().sceneOrder[1]);
    });
    fireEvent.click(screen.getByRole("tab", { name: "Characters" }));
    fireEvent.click(screen.getByRole("button", { name: `Place ${character.name} in the scene` }));
    const placed = only(nodes(1));
    expect(placed).toMatchObject({ type: "character", characterId: character.id });
    expect(placed.transform.x).toBeCloseTo(540);
    expect(
      within(screen.getByRole("listbox", { name: "Character library" })).getByText(/placed 2×/),
    ).toBeTruthy();
  });

  it("breaks a placed character apart into a plain group", async () => {
    const { character } = await makeCharacter();
    fireEvent.click(screen.getByRole("button", { name: "Break apart" }));
    const group = only(nodes().filter((n) => n.parentId === null));
    expect(group.type).toBe("group");
    expect(nodes()).toHaveLength(3);
    // The library keeps the character.
    expect(editorDoc().characters[character.id]).toBeTruthy();
  });
});
