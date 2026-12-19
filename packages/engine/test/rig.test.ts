import { ProjectEditor, apply, createProject, sequentialIds, type SceneId } from "@toonix/core";
import { describe, expect, it } from "vitest";
import { evaluateScene, movedPosition, parentWorldOf } from "../src/index.js";

const NOW = "2026-01-01T00:00:00.000Z";

function ok<T>(r: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

const round = (p: { x: number; y: number }) => ({
  x: Math.round(p.x * 100) / 100 + 0,
  y: Math.round(p.y * 100) / 100 + 0,
});

/** A character with one bone along +x and a bound bar, placed in a scene at (300, 200). */
function setup() {
  const ids = sequentialIds();
  const doc = createProject({ name: "T", now: NOW, ids, appVersion: "0" });
  const editor = new ProjectEditor(doc, { ids, now: () => NOW });
  const sceneId = doc.sceneOrder[0] as SceneId;
  const characterId = ok(editor.execute("character.create", { name: "Arm" })).characterId;
  const bar = ok(
    editor.execute("node.create", {
      sceneId: characterId,
      transform: { x: 0, y: -5 },
      shape: { type: "rect", width: 100, height: 10 },
    }),
  ).nodeId;
  const boneId = ok(
    editor.execute("bone.create", { characterId, start: { x: 0, y: 0 }, end: { x: 100, y: 0 } }),
  ).boneId;
  ok(editor.execute("bone.bind", { characterId, boneId, nodeIds: [bar] }));
  const clipId = ok(editor.execute("clip.create", { characterId, durationFrames: 10 })).clipId;
  ok(
    editor.execute("keyframe.set", {
      sceneId: characterId,
      clipId,
      boneId,
      property: "rotation",
      frame: 0,
      value: 0,
    }),
  );
  ok(
    editor.execute("keyframe.set", {
      sceneId: characterId,
      clipId,
      boneId,
      property: "rotation",
      frame: 10,
      value: 90,
    }),
  );
  const instance = ok(
    editor.execute("node.create", {
      sceneId,
      transform: { x: 300, y: 200 },
      shape: { type: "character", characterId },
    }),
  ).nodeId;
  return { editor, sceneId, characterId, bar, boneId, clipId, instance };
}

describe("rigged evaluation", () => {
  it("draws a placed character's bound parts where its clip puts its bones", () => {
    const { editor, sceneId, instance, clipId, boneId, bar } = setup();
    // One play lasts the clip's 10 frames; play one frame longer to hold its last pose at frame 10.
    ok(
      editor.execute("clip.place", { sceneId, nodeId: instance, clipId, startFrame: 0, durationFrames: 11 }),
    );
    const doc = editor.document;
    const scene = doc.scenes[sceneId]!;
    const at = (frame: number) => evaluateScene(scene, { frame, characters: doc.characters });
    const part = (frame: number) =>
      at(frame)
        .partsOf.get(instance)
        ?.find((p) => p.node.id === bar);
    // At frame 10 the bone points down, so the bar's corner (0, -5) lands at (305, 200).
    expect(round(apply(part(10)!.world, { x: 0, y: 0 }))).toEqual({ x: 305, y: 200 });
    expect(round(apply(part(0)!.world, { x: 0, y: 0 }))).toEqual({ x: 300, y: 195 });
    const bone = at(10).bonesByKey.get(`${instance}/${boneId}`)!;
    expect(round(bone.end)).toEqual({ x: 300, y: 300 });
    expect(bone.owner).toBe(instance);
    // Without a frame (static view) the character is at rest.
    expect(
      round(
        apply(evaluateScene(scene, { characters: doc.characters }).partsOf.get(instance)![0]!.world, {
          x: 0,
          y: 0,
        }),
      ),
    ).toEqual({
      x: 300,
      y: 195,
    });
  });

  it("previews a clip while editing the character, and re-places bones at rest without moving parts", () => {
    const { editor, characterId, bar, boneId, clipId } = setup();
    const character = editor.document.characters[characterId]!;
    const posed = evaluateScene(character, { frame: 5, clipId });
    expect(round(apply(posed.byId.get(bar)!.world, { x: 100, y: 0 }))).toEqual({ x: 74.25, y: 67.18 });
    expect(posed.byId.get(bar)!.bone).toBe(boneId);

    const rest = evaluateScene(character, { boneOverrides: new Map([[boneId, { rotation: 45 }]]) });
    expect(round(apply(rest.byId.get(bar)!.world, { x: 0, y: 0 }))).toEqual({ x: 0, y: -5 });
    expect(round(rest.bonesByKey.get(boneId)!.end)).toEqual({ x: 70.71, y: 70.71 });

    // The same override in a clip poses the bone, and the part follows.
    const live = evaluateScene(character, {
      frame: 0,
      clipId,
      boneOverrides: new Map([[boneId, { rotation: 90 }]]),
    });
    expect(round(apply(live.byId.get(bar)!.world, { x: 0, y: 0 }))).toEqual({ x: 5, y: 0 });
  });

  it("moves a posed part in screen space through its skinned parent matrix", () => {
    const { editor, characterId, bar, clipId } = setup();
    const resolved = evaluateScene(editor.document.characters[characterId]!, { frame: 10, clipId });
    const parent = parentWorldOf(resolved, bar);
    // Dragging the part 10 px right on screen moves it 10 px along -y in its (rotated) parent space.
    expect(round(movedPosition(resolved.byId.get(bar)!.node.transform, parent, { x: 10, y: 0 }))).toEqual({
      x: 0,
      y: -15,
    });
  });

  it("applies scene bone posing over the clips", () => {
    const { editor, sceneId, instance, boneId, bar } = setup();
    ok(
      editor.execute("animation.setValues", {
        sceneId,
        nodeId: instance,
        boneId,
        frame: 0,
        values: { rotation: 180 },
      }),
    );
    const doc = editor.document;
    const r = evaluateScene(doc.scenes[sceneId]!, { frame: 3, characters: doc.characters });
    const part = r.partsOf.get(instance)!.find((p) => p.node.id === bar)!;
    expect(round(apply(part.world, { x: 100, y: 0 }))).toEqual({ x: 200, y: 205 });
  });
});
