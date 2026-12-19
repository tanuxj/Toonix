import { findTrack, type NodeId, type Point, type Scene } from "@toonix/core";
import { toScreen } from "@toonix/engine";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useTool } from "../src/features/canvas/canvasState";
import { playbackFrame } from "../src/features/timeline/playback";
import { useTimelineSession, useTimelineView } from "../src/features/timeline/timelineState";
import { useStudio } from "../src/stores/studio";
import { FakeSceneView } from "./fakeSceneView";
import { createProject, editorDoc, press, useAppHarness } from "./harness";

useAppHarness();

async function openCanvas(name = "Timeline") {
  await createProject(name);
  const canvas = screen.getByTestId("canvas");
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 500);
  await waitFor(() => {
    expect(FakeSceneView.current?.overlay).toBeTruthy();
  });
  act(() => {
    useTimelineView.setState({ pxPerFrame: 10, autoKey: false, onion: false, loop: true });
    useTimelineSession.setState({ selectedKeys: new Set(), expanded: new Set(), playing: false });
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

function at(p: Point) {
  const s = toScreen(view().camera!, p);
  return { clientX: s.x, clientY: s.y };
}

function pointer(el: Element, type: string, world: Point) {
  act(() => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...at(world) }));
  });
}

function drag(el: Element, from: Point, to: Point) {
  pointer(el, "pointerdown", from);
  pointer(el, "pointermove", { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
  pointer(el, "pointermove", to);
  pointer(el, "pointerup", to);
}

function drawRect(canvas: Element): NodeId {
  act(() => {
    useTool.getState().setTool("rect");
  });
  drag(canvas, { x: 100, y: 100 }, { x: 300, y: 200 });
  const id = useStudio.getState().selectedNodeIds[0];
  if (!id) throw new Error("No rectangle");
  return id;
}

function goTo(frame: number) {
  const input = screen.getByLabelText("Current frame");
  fireEvent.change(input, { target: { value: String(frame) } });
  fireEvent.keyDown(input, { key: "Enter" });
}

/** World x of a node as drawn now. */
function drawnX(id: NodeId): number | undefined {
  return view().scene?.resolved.byId.get(id)?.node.transform.x;
}

function trackOf(id: NodeId, property: "x" | "y" | "opacity") {
  return findTrack(scene().tracks, id, property);
}

describe("timeline", () => {
  it("keys a position, changes it at another frame and interpolates when scrubbing", async () => {
    const canvas = await openCanvas();
    const id = drawRect(canvas);
    press("k");
    expect(Object.keys(scene().tracks)).toHaveLength(6);
    goTo(24);
    expect(useStudio.getState().frame).toBe(24);
    // Moving the object at frame 24 keys its (animated) position there.
    drag(canvas, { x: 200, y: 150 }, { x: 400, y: 150 });
    expect(trackOf(id, "x")?.keyframes.map((k) => [k.frame, k.value])).toEqual([
      [0, 200],
      [24, 400],
    ]);
    goTo(12);
    expect(drawnX(id)).toBeCloseTo(300);
    // The ruler is a slider over the scene's frames.
    expect(screen.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuenow")).toBe("12");
    press("z", { ctrl: true });
    expect(trackOf(id, "x")?.keyframes).toHaveLength(1);
    expect(drawnX(id)).toBeCloseTo(200);
  });

  it("adds keyframes from the inspector diamonds and keys edits of animated fields", async () => {
    const canvas = await openCanvas();
    const id = drawRect(canvas);
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    fireEvent.click(within(inspector).getByRole("button", { name: "Add Position Y keyframe" }));
    expect(trackOf(id, "y")?.keyframes).toHaveLength(1);
    expect(within(inspector).getByRole("button", { name: "Remove Position Y keyframe" })).toBeTruthy();
    goTo(10);
    expect(within(inspector).getByRole("button", { name: "Add Position Y keyframe" })).toBeTruthy();
    const y = within(inspector).getByLabelText("Y");
    fireEvent.focus(y);
    fireEvent.change(y, { target: { value: "500" } });
    fireEvent.blur(y);
    expect(trackOf(id, "y")?.keyframes.map((k) => [k.frame, k.value])).toEqual([
      [0, 150],
      [10, 500],
    ]);
    // A static field just changes the object.
    const x = within(inspector).getByLabelText("X");
    fireEvent.focus(x);
    fireEvent.change(x, { target: { value: "50" } });
    fireEvent.blur(x);
    expect(trackOf(id, "x")).toBeUndefined();
    expect(scene().nodes[id]?.transform.x).toBe(50);
  });

  it("auto-key starts animating changed properties from their old value", async () => {
    const canvas = await openCanvas();
    const id = drawRect(canvas);
    fireEvent.click(screen.getByRole("button", { name: /^Auto-key/ }));
    expect(useTimelineView.getState().autoKey).toBe(true);
    expect(canvas.className).toContain("is-autokey");
    goTo(20);
    const opacity = within(screen.getByRole("complementary", { name: "Inspector" })).getByLabelText(
      "Opacity",
    );
    fireEvent.focus(opacity);
    fireEvent.change(opacity, { target: { value: "40" } });
    fireEvent.blur(opacity);
    expect(trackOf(id, "opacity")?.keyframes.map((k) => [k.frame, k.value])).toEqual([
      [0, 1],
      [20, 0.4],
    ]);
  });

  it("selects, moves, copies, eases and deletes keyframes on the tracks", async () => {
    const canvas = await openCanvas();
    const id = drawRect(canvas);
    press("k");
    fireEvent.click(screen.getByRole("button", { name: `Show properties of Rectangle 1` }));
    const key = () => screen.getByRole("button", { name: /^Position X keyframe at frame/ });
    expect(key().getAttribute("aria-label")).toBe("Position X keyframe at frame 0");
    // Drag 50 px at 10 px per frame: 5 frames later.
    const k = key();
    act(() => {
      k.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, clientY: 10 }));
    });
    const tracks = screen.getByRole("region", { name: "Tracks" });
    act(() => {
      tracks.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 150, clientY: 10 }));
      tracks.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 150, clientY: 10 }));
    });
    expect(trackOf(id, "x")?.keyframes.map((f) => f.frame)).toEqual([5]);
    // Alt-drag copies.
    const k2 = key();
    act(() => {
      k2.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, clientY: 10, altKey: true }),
      );
      tracks.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 200, clientY: 10 }));
      tracks.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 200, clientY: 10 }));
    });
    expect(trackOf(id, "x")?.keyframes.map((f) => f.frame)).toEqual([5, 15]);
    // Easing from the keyframe's context menu.
    const copy = screen.getByRole("button", { name: "Position X keyframe at frame 15" });
    fireEvent.contextMenu(copy);
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Ease out" }));
    expect(trackOf(id, "x")?.keyframes[1]?.easing).toEqual({ kind: "easeOut" });
    // Delete with the tracks focused removes keyframes, not the object.
    act(() => {
      copy.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 0, clientY: 0 }));
      tracks.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 0, clientY: 0 }));
    });
    fireEvent.keyDown(tracks, { key: "Delete" });
    expect(trackOf(id, "x")?.keyframes.map((f) => f.frame)).toEqual([5]);
    expect(scene().nodes[id]).toBeTruthy();
  });

  it("jumps between keyframes and changes the frame rate keeping timing", async () => {
    const canvas = await openCanvas();
    const id = drawRect(canvas);
    press("k");
    goTo(30);
    press("k");
    goTo(0);
    press(">", { shift: true, code: "Period" });
    expect(useStudio.getState().frame).toBe(30);
    press("<", { shift: true, code: "Comma" });
    expect(useStudio.getState().frame).toBe(0);
    fireEvent.change(screen.getByLabelText("Frame rate"), { target: { value: "12" } });
    expect(editorDoc().settings.fps).toBe(12);
    expect(trackOf(id, "x")?.keyframes.map((k) => k.frame)).toEqual([0, 15]);
  });

  it("draws onion-skin ghosts of the animated selection", async () => {
    const canvas = await openCanvas();
    const id = drawRect(canvas);
    press("k");
    goTo(20);
    drag(canvas, { x: 200, y: 150 }, { x: 600, y: 150 });
    goTo(10);
    fireEvent.click(screen.getByRole("button", { name: "Onion skin" }));
    const keys = view().scene?.resolved.order.map((i) => i.key) ?? [];
    expect(keys).toContain(`onion:8:${id}`);
    expect(keys).toContain(`onion:12:${id}`);
    // Ghosts are drawn first (underneath) and never become hit targets.
    expect(keys.at(-1)).toBe(id);
  });

  it("plays at the project frame rate, looping or stopping at the end", async () => {
    expect(playbackFrame(0, 1000, 24, 48, false)).toBe(24);
    expect(playbackFrame(10, 500, 30, 100, false)).toBe(25);
    expect(playbackFrame(40, 1000, 24, 48, true)).toBe(16);
    expect(playbackFrame(40, 1000, 24, 48, false)).toBeNull();
    await openCanvas();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(useTimelineSession.getState().playing).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(useTimelineSession.getState().playing).toBe(false);
  });
});
