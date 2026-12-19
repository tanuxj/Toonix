import {
  ProjectEditor,
  apply,
  cameraFrameCorners,
  createProject,
  sequentialIds,
  storyMomentAt,
  storyStartOf,
  storyTimeline,
  type SceneId,
} from "@toonix/core";
import { describe, expect, it } from "vitest";
import { mixColor, storyPicture } from "../src/index.js";

const NOW = "2026-01-01T00:00:00.000Z";

function ok<T>(r: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

/** Two scenes of 24 frames; the second dissolves in over 6 frames. Each holds one 100x100 box. */
function setup() {
  const ids = sequentialIds();
  const doc = createProject({ name: "T", now: NOW, ids, appVersion: "0" });
  const editor = new ProjectEditor(doc, { ids, now: () => NOW });
  const first = doc.sceneOrder[0] as SceneId;
  ok(editor.execute("scene.update", { sceneId: first, durationFrames: 24, backgroundColor: "#000000" }));
  const second = ok(editor.execute("scene.create", { durationFrames: 24 })).sceneId;
  ok(
    editor.execute("scene.update", {
      sceneId: second,
      backgroundColor: "#ffffff",
      transitionIn: { kind: "dissolve", durationFrames: 6 },
    }),
  );
  for (const sceneId of [first, second]) {
    ok(
      editor.execute("node.create", {
        sceneId,
        transform: { x: 100, y: 100 },
        shape: { type: "rect", width: 100, height: 100 },
      }),
    );
  }
  return { editor, first, second };
}

describe("story timeline", () => {
  it("places scenes one after another and plays transitions over the incoming scene's start", () => {
    const { editor, first, second } = setup();
    const timeline = storyTimeline(editor.document);
    expect(timeline.totalFrames).toBe(48);
    expect(storyStartOf(timeline, second)).toBe(24);
    expect(storyMomentAt(timeline, 5)).toEqual({ sceneId: first, frame: 5, transition: null });
    const mid = storyMomentAt(timeline, 26)!;
    expect(mid).toMatchObject({
      sceneId: second,
      frame: 2,
      transition: { kind: "dissolve", fromSceneId: first, fromFrame: 23 },
    });
    expect(mid.transition!.progress).toBeCloseTo(3 / 7);
    expect(storyMomentAt(timeline, 30)!.transition).toBeNull();
    // Past the end holds the last frame.
    expect(storyMomentAt(timeline, 500)).toMatchObject({ sceneId: second, frame: 23 });
    // The first scene never transitions in.
    ok(
      editor.execute("scene.update", { sceneId: first, transitionIn: { kind: "fade", durationFrames: 10 } }),
    );
    expect(storyMomentAt(storyTimeline(editor.document), 0)!.transition).toBeNull();
  });
});

describe("story picture", () => {
  it("frames the scene through its camera", () => {
    const { editor, first } = setup();
    const doc = editor.document;
    // Zoom 2 on the box's centre: the box fills a 200x200 area in the middle of the frame.
    ok(editor.execute("scene.update", { sceneId: first, camera: { x: 150, y: 150, zoom: 2 } }));
    const picture = storyPicture(editor.document, { sceneId: first, frame: 0, transition: null })!;
    const box = picture.resolved.order[0]!;
    const centre = apply(box.world, { x: 50, y: 50 });
    expect(centre.x).toBeCloseTo(doc.settings.width / 2);
    expect(centre.y).toBeCloseTo(doc.settings.height / 2);
    expect(apply(box.world, { x: 100, y: 100 }).x - centre.x).toBeCloseTo(100);
    expect(picture.background).toBe("#000000");
    const corners = cameraFrameCorners(editor.document.scenes[first]!.camera, doc.settings);
    expect(corners[0]!.x).toBeCloseTo(150 - doc.settings.width / 4);
  });

  it("cross-fades a dissolve and goes through black for a fade", () => {
    const { editor, first, second } = setup();
    const dissolve = storyPicture(editor.document, {
      sceneId: second,
      frame: 2,
      transition: { kind: "dissolve", fromSceneId: first, fromFrame: 23, progress: 0.25 },
    })!;
    expect(dissolve.resolved.order.map((i) => [i.key.startsWith("from:"), i.opacity])).toEqual([
      [true, 0.75],
      [false, 0.25],
    ]);
    expect(dissolve.background).toBe(mixColor("#000000", "#ffffff", 0.25));
    const fade = storyPicture(editor.document, {
      sceneId: second,
      frame: 2,
      transition: { kind: "fade", fromSceneId: first, fromFrame: 23, progress: 0.75 },
    })!;
    expect(fade.resolved.order).toHaveLength(1);
    expect(fade.resolved.order[0]!.opacity).toBeCloseTo(0.5);
    expect(fade.background).toBe("#808080");
  });
});
