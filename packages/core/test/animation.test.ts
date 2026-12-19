import { describe, expect, it } from "vitest";
import {
  animateNode,
  checkIntegrity,
  cubicBezierAt,
  ease,
  findTrack,
  indexTracks,
  keyframeAt,
  keyframeFrames,
  valueAt,
  type Keyframe,
  type KeyframeId,
  type NodeId,
  type ProjectEditor,
  type SceneId,
} from "../src/index.js";
import { makeEditor, unwrap } from "./helpers.js";

const key = (frame: number, value: number, easing: Keyframe["easing"] = { kind: "linear" }): Keyframe => ({
  id: `kfm_${String(frame).padStart(4, "0")}aaaaaaaaaaaa` as KeyframeId,
  frame,
  value,
  easing,
});

function setup(): { editor: ProjectEditor; sceneId: SceneId; nodeId: NodeId } {
  const { editor, sceneId } = makeEditor();
  const { nodeId } = unwrap(
    editor.execute("node.create", {
      sceneId,
      transform: { x: 100, y: 200 },
      shape: { type: "rect", width: 50, height: 50 },
    }),
  );
  return { editor, sceneId, nodeId };
}

function scene(editor: ProjectEditor, sceneId: SceneId) {
  return editor.document.scenes[sceneId]!;
}

function track(editor: ProjectEditor, sceneId: SceneId, nodeId: NodeId, property: "x" | "y" | "opacity") {
  return findTrack(scene(editor, sceneId).tracks, nodeId, property);
}

describe("easing", () => {
  it("solves cubic beziers and the named curves", () => {
    expect(cubicBezierAt(0, 0, 1, 1, 0.3)).toBeCloseTo(0.3, 5);
    expect(ease({ kind: "linear" }, 0.25)).toBe(0.25);
    expect(ease({ kind: "step" }, 0.99)).toBe(0);
    expect(ease({ kind: "step" }, 1)).toBe(1);
    // Ease in starts slow, ease out starts fast; ease in-out is symmetric.
    expect(ease({ kind: "easeIn" }, 0.25)).toBeLessThan(0.25);
    expect(ease({ kind: "easeOut" }, 0.25)).toBeGreaterThan(0.25);
    expect(ease({ kind: "easeInOut" }, 0.5)).toBeCloseTo(0.5, 5);
    expect(ease({ kind: "easeInOut" }, 0.2) + ease({ kind: "easeInOut" }, 0.8)).toBeCloseTo(1, 5);
    // Overshoot is allowed in y.
    expect(ease({ kind: "cubicBezier", x1: 0.3, y1: 1.6, x2: 0.7, y2: 1.6 }, 0.5)).toBeGreaterThan(1);
    // Monotonic in x even for steep curves.
    let last = -Infinity;
    for (let t = 0; t <= 1; t += 0.05) {
      const v = ease({ kind: "cubicBezier", x1: 0.9, y1: 0, x2: 0.1, y2: 1 }, t);
      expect(v).toBeGreaterThanOrEqual(last - 1e-9);
      last = v;
    }
  });

  it("interpolates a track, holding before the first and after the last keyframe", () => {
    const t = { keyframes: [key(10, 0), key(20, 100, { kind: "step" }), key(30, 50)] };
    expect(valueAt(t, 0)).toBe(0);
    expect(valueAt(t, 15)).toBe(50);
    expect(valueAt(t, 12.5)).toBe(25);
    expect(valueAt(t, 25)).toBe(100);
    expect(valueAt(t, 30)).toBe(50);
    expect(valueAt(t, 999)).toBe(50);
    expect(valueAt({ keyframes: [] }, 5)).toBeUndefined();
    expect(keyframeAt(t, 20)?.value).toBe(100);
    expect(keyframeAt(t, 21)).toBeUndefined();
  });
});

describe("keyframe commands", () => {
  it("keys a position, interpolates between keyframes and applies to the node", () => {
    const { editor, sceneId, nodeId } = setup();
    unwrap(editor.execute("keyframe.set", { sceneId, nodeId, property: "x", frame: 0, value: 100 }));
    unwrap(editor.execute("keyframe.set", { sceneId, nodeId, property: "x", frame: 24, value: 340 }));
    const tracks = indexTracks(scene(editor, sceneId).tracks);
    const node = scene(editor, sceneId).nodes[nodeId]!;
    expect(animateNode(node, tracks.get(nodeId), 12).transform.x).toBe(220);
    expect(animateNode(node, tracks.get(nodeId), 12).transform.y).toBe(200);
    // Same frame again replaces the value instead of adding a keyframe.
    unwrap(editor.execute("keyframe.set", { sceneId, nodeId, property: "x", frame: 24, value: 300 }));
    expect(track(editor, sceneId, nodeId, "x")?.keyframes.map((k) => [k.frame, k.value])).toEqual([
      [0, 100],
      [24, 300],
    ]);
    expect(checkIntegrity(editor.document)).toEqual([]);
    editor.undo();
    editor.undo();
    editor.undo();
    expect(Object.keys(scene(editor, sceneId).tracks)).toHaveLength(0);
  });

  it("refuses bad values and locked objects", () => {
    const { editor, sceneId, nodeId } = setup();
    const bad = editor.execute("keyframe.set", { sceneId, nodeId, property: "opacity", frame: 0, value: 2 });
    expect(bad.ok).toBe(false);
    unwrap(editor.execute("node.update", { sceneId, nodeId, locked: true }));
    const locked = editor.execute("keyframe.set", { sceneId, nodeId, property: "x", frame: 0, value: 1 });
    expect(locked.ok ? "" : locked.error.message).toMatch(/locked/);
  });

  it("setValues keys animated properties, changes static ones, and auto-keys from the old value", () => {
    const { editor, sceneId, nodeId } = setup();
    unwrap(editor.execute("keyframe.set", { sceneId, nodeId, property: "x", frame: 0, value: 100 }));
    const r = unwrap(
      editor.execute("animation.setValues", { sceneId, nodeId, frame: 10, values: { x: 150, y: 260 } }),
    );
    expect(r.keyed).toEqual(["x"]);
    expect(track(editor, sceneId, nodeId, "x")?.keyframes).toHaveLength(2);
    expect(scene(editor, sceneId).nodes[nodeId]?.transform.y).toBe(260);
    unwrap(
      editor.execute("animation.setValues", {
        sceneId,
        nodeId,
        frame: 20,
        values: { opacity: 0.5 },
        autoKey: true,
      }),
    );
    expect(track(editor, sceneId, nodeId, "opacity")?.keyframes.map((k) => [k.frame, k.value])).toEqual([
      [0, 1],
      [20, 0.5],
    ]);
  });

  it("moves, duplicates and deletes keyframes; an emptied track leaves the last value", () => {
    const { editor, sceneId, nodeId } = setup();
    const a = unwrap(editor.execute("keyframe.set", { sceneId, nodeId, property: "x", frame: 0, value: 0 }));
    const b = unwrap(
      editor.execute("keyframe.set", { sceneId, nodeId, property: "x", frame: 10, value: 10 }),
    );
    unwrap(editor.execute("keyframe.set", { sceneId, nodeId, property: "x", frame: 20, value: 20 }));
    // Moving b onto 20 replaces the keyframe there.
    unwrap(editor.execute("keyframe.move", { sceneId, keys: [b], delta: 10 }));
    expect(track(editor, sceneId, nodeId, "x")?.keyframes.map((k) => [k.frame, k.value])).toEqual([
      [0, 0],
      [20, 10],
    ]);
    expect(editor.execute("keyframe.move", { sceneId, keys: [a], delta: -1 }).ok).toBe(false);
    const copies = unwrap(editor.execute("keyframe.duplicate", { sceneId, keys: [a, b], delta: 30 }));
    expect(copies.keys).toHaveLength(2);
    expect(keyframeFrames([track(editor, sceneId, nodeId, "x")!])).toEqual([0, 20, 30, 50]);
    unwrap(editor.execute("keyframe.setEasing", { sceneId, keys: [a], easing: { kind: "easeOut" } }));
    expect(track(editor, sceneId, nodeId, "x")?.keyframes[0]?.easing).toEqual({ kind: "easeOut" });
    unwrap(editor.execute("keyframe.setValue", { sceneId, key: b, value: 99 }));
    expect(keyframeAt(track(editor, sceneId, nodeId, "x")!, 20)?.value).toBe(99);
    const all = track(editor, sceneId, nodeId, "x")!.keyframes.map((k) => ({
      trackId: track(editor, sceneId, nodeId, "x")!.id,
      keyframeId: k.id,
    }));
    unwrap(editor.execute("keyframe.delete", { sceneId, keys: all }));
    expect(track(editor, sceneId, nodeId, "x")).toBeUndefined();
    expect(scene(editor, sceneId).nodes[nodeId]?.transform.x).toBe(10);
  });

  it("stops animating a property, keeping its value at a frame", () => {
    const { editor, sceneId, nodeId } = setup();
    const { trackId } = unwrap(
      editor.execute("keyframe.set", { sceneId, nodeId, property: "y", frame: 0, value: 0 }),
    );
    unwrap(editor.execute("keyframe.set", { sceneId, nodeId, property: "y", frame: 10, value: 100 }));
    unwrap(editor.execute("track.delete", { sceneId, trackIds: [trackId], atFrame: 5 }));
    expect(scene(editor, sceneId).nodes[nodeId]?.transform.y).toBe(50);
    expect(Object.keys(scene(editor, sceneId).tracks)).toHaveLength(0);
  });

  it("retimes scenes and keyframes when the frame rate changes", () => {
    const { editor, sceneId, nodeId } = setup();
    unwrap(editor.execute("keyframe.set", { sceneId, nodeId, property: "x", frame: 12, value: 1 }));
    unwrap(editor.execute("keyframe.set", { sceneId, nodeId, property: "x", frame: 48, value: 2 }));
    const before = scene(editor, sceneId).durationFrames;
    expect(editor.document.settings.fps).toBe(24);
    unwrap(editor.execute("project.updateSettings", { fps: 30 }));
    expect(editor.document.settings.fps).toBe(30);
    expect(scene(editor, sceneId).durationFrames).toBe(Math.round((before * 30) / 24));
    expect(track(editor, sceneId, nodeId, "x")?.keyframes.map((k) => k.frame)).toEqual([15, 60]);
    unwrap(editor.execute("project.updateSettings", { fps: 12, retime: false }));
    expect(track(editor, sceneId, nodeId, "x")?.keyframes.map((k) => k.frame)).toEqual([15, 60]);
  });
});
