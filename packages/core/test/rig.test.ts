import { describe, expect, it } from "vitest";
import {
  apply,
  boneEnds,
  boneWorlds,
  characterFrame,
  instanceBoneTracks,
  loopedValueAt,
  parseProject,
  serializeProject,
  skinDeltas,
  solveIk,
  worldMatrixOf,
  type BoneId,
  type ClipId,
  type ProjectEditor,
} from "../src/index.js";
import { makeEditor, unwrap } from "./helpers.js";

const near = (p: { x: number; y: number }, digits = 3) => ({
  x: Number(p.x.toFixed(digits)) + 0,
  y: Number(p.y.toFixed(digits)) + 0,
});

function rect(
  editor: ProjectEditor,
  spaceId: string,
  x: number,
  y: number,
  w: number,
  h: number,
  name?: string,
) {
  return unwrap(
    editor.execute("node.create", {
      sceneId: spaceId,
      ...(name ? { name } : {}),
      transform: { x, y },
      shape: { type: "rect", width: w, height: h },
    }),
  ).nodeId;
}

/** A character with an upper arm and a forearm (connected at x = 100), each with a bound part. */
function armSetup() {
  const { editor, sceneId } = makeEditor();
  const characterId = unwrap(editor.execute("character.create", { name: "Robot" })).characterId;
  const upperPart = rect(editor, characterId, 0, -5, 100, 10, "Upper");
  const lowerPart = rect(editor, characterId, 100, -5, 80, 10, "Lower");
  const loose = rect(editor, characterId, 0, 50, 10, 10, "Loose");
  const upper = unwrap(
    editor.execute("bone.create", {
      characterId,
      start: { x: 0, y: 0 },
      end: { x: 100, y: 0 },
      name: "Upper arm",
    }),
  ).boneId;
  const lower = unwrap(
    editor.execute("bone.create", {
      characterId,
      parentId: upper,
      start: { x: 100, y: 0 },
      end: { x: 180, y: 0 },
      name: "Forearm",
    }),
  ).boneId;
  unwrap(editor.execute("bone.bind", { characterId, boneId: upper, nodeIds: [upperPart] }));
  unwrap(editor.execute("bone.bind", { characterId, boneId: lower, nodeIds: [lowerPart] }));
  const character = () => editor.document.characters[characterId]!;
  return { editor, sceneId, characterId, upper, lower, upperPart, lowerPart, loose, character };
}

describe("bones and skinning", () => {
  it("joins a bone drawn from its parent's tip and carries children through parent rotation", () => {
    const { character, upper, lower } = armSetup();
    const c = character();
    expect(c.bones[lower]).toMatchObject({ parentId: upper, x: 100, y: 0, rotation: 0, length: 80 });
    const pose = new Map([[upper, { x: 0, y: 0, rotation: 90, scaleX: 1, scaleY: 1 }]]);
    const worlds = boneWorlds(c.bones, pose);
    expect(near(boneEnds(worlds.get(lower)!, 80).start)).toEqual({ x: 0, y: 100 });
    expect(near(boneEnds(worlds.get(lower)!, 80).end)).toEqual({ x: 0, y: 180 });
  });

  it("moves bound parts with their bone and leaves unbound parts alone", () => {
    const { character, upper, upperPart, lowerPart, loose } = armSetup();
    const c = character();
    const pose = new Map([[upper, { x: 0, y: 0, rotation: 90, scaleX: 1, scaleY: 1 }]]);
    const deltas = skinDeltas(c.bones, pose);
    const lowerBone = Object.values(c.bones).find((b) => b.boundNodeIds.includes(lowerPart))!;
    // The lower part's corner (100, -5) follows the forearm round the shoulder to (5, 100).
    const corner = apply(
      deltas.get(lowerBone.id)!,
      apply(worldMatrixOf(c, c.nodes[lowerPart]!), { x: 0, y: 0 }),
    );
    expect(near(corner)).toEqual({ x: 5, y: 100 });
    const upperCorner = apply(
      deltas.get(upper)!,
      apply(worldMatrixOf(c, c.nodes[upperPart]!), { x: 0, y: 0 }),
    );
    expect(near(upperCorner)).toEqual({ x: 5, y: 0 });
    expect(Object.values(c.bones).some((b) => b.boundNodeIds.includes(loose))).toBe(false);
  });

  it("edits the rest pose without moving the drawing, and keeps bend limits", () => {
    const { editor, characterId, character, lower } = armSetup();
    unwrap(
      editor.execute("bone.update", {
        characterId,
        boneId: lower,
        rotation: 20,
        minRotation: -30,
        maxRotation: 45,
      }),
    );
    const c = character();
    // At rest the pose is the rest pose, so every delta is the identity.
    const rest = characterFrame(c, { frame: 0 });
    for (const d of skinDeltas(c.bones, rest.pose).values()) {
      expect(d.map((v) => Number(v.toFixed(9)))).toEqual([1, 0, 0, 1, 0, 0]);
    }
    expect(editor.execute("bone.update", { characterId, boneId: lower, minRotation: 50 }).ok).toBe(false);
  });

  it("refuses bone cycles and reparents keeping the bone in place", () => {
    const { editor, characterId, character, upper, lower } = armSetup();
    expect(editor.execute("bone.setParent", { characterId, boneId: upper, parentId: lower }).ok).toBe(false);
    const before = boneEnds(boneWorlds(character().bones).get(lower)!, 80);
    unwrap(editor.execute("bone.setParent", { characterId, boneId: lower, parentId: null }));
    const after = boneEnds(boneWorlds(character().bones).get(lower)!, 80);
    expect(near(after.start)).toEqual(near(before.start));
    expect(near(after.end)).toEqual(near(before.end));
  });

  it("solves two-bone IK to a reachable point and respects bend limits", () => {
    const { editor, characterId, character, upper, lower } = armSetup();
    const c = character();
    const rotations = solveIk(c.bones, characterFrame(c, { frame: 0 }).pose, [upper, lower], {
      x: 100,
      y: 100,
    });
    const pose = new Map(characterFrame(c, { frame: 0 }).pose);
    for (const [id, r] of rotations) pose.set(id, { ...pose.get(id)!, rotation: r });
    const tip = boneEnds(boneWorlds(c.bones, pose).get(lower)!, 80).end;
    expect(Math.hypot(tip.x - 100, tip.y - 100)).toBeLessThan(1);

    unwrap(editor.execute("bone.update", { characterId, boneId: lower, minRotation: 0, maxRotation: 10 }));
    const limited = character();
    const r2 = solveIk(limited.bones, characterFrame(limited, { frame: 0 }).pose, [upper, lower], {
      x: 60,
      y: 60,
    });
    expect(r2.get(lower)!).toBeGreaterThanOrEqual(0);
    expect(r2.get(lower)!).toBeLessThanOrEqual(10);
  });
});

describe("clips", () => {
  it("keys bones and parts inside a clip, starting from the rest pose", () => {
    const { editor, characterId, character, upper, upperPart } = armSetup();
    const clipId = unwrap(
      editor.execute("clip.create", { characterId, name: "Wave", durationFrames: 24, loop: true }),
    ).clipId;
    unwrap(
      editor.execute("animation.setValues", {
        sceneId: characterId,
        clipId,
        boneId: upper,
        frame: 12,
        values: { rotation: -60 },
      }),
    );
    unwrap(
      editor.execute("animation.setValues", {
        sceneId: characterId,
        clipId,
        nodeId: upperPart,
        frame: 6,
        values: { opacity: 0.5 },
      }),
    );
    const c = character();
    const tracks = Object.values(c.clips[clipId]!.tracks);
    expect(tracks).toHaveLength(2);
    expect(tracks.find((t) => t.target.kind === "bone")!.keyframes.map((k) => [k.frame, k.value])).toEqual([
      [0, 0],
      [12, -60],
    ]);
    expect(characterFrame(c, { frame: 6, clipId }).pose.get(upper)!.rotation).toBe(-30);
    // The loop closes: past the last key the value travels back to frame 0's.
    expect(characterFrame(c, { frame: 18, clipId }).pose.get(upper)!.rotation).toBe(-30);
    expect(characterFrame(c, { frame: 6, clipId }).parts.get(upperPart)).toEqual({ opacity: 0.5 });
    // Bones have no opacity; characters need a clip to be animated.
    expect(
      editor.execute("keyframe.set", {
        sceneId: characterId,
        clipId,
        boneId: upper,
        property: "opacity",
        frame: 0,
        value: 1,
      }).ok,
    ).toBe(false);
    expect(
      editor.execute("keyframe.set", {
        sceneId: characterId,
        boneId: upper,
        property: "rotation",
        frame: 0,
        value: 1,
      }).ok,
    ).toBe(false);
  });

  it("loops without a duplicate end key", () => {
    const track = {
      keyframes: [
        { id: "kfm_00000001" as never, frame: 0, value: 0, easing: { kind: "linear" as const } },
        { id: "kfm_00000002" as never, frame: 10, value: 100, easing: { kind: "linear" as const } },
      ],
    };
    expect(loopedValueAt(track, 15, 20)).toBe(50);
    expect(loopedValueAt(track, 5, 20)).toBe(50);
  });

  it("plays placed clips in a scene, layers them by property and blends one into the next", () => {
    const { editor, sceneId, characterId, character, upper, lower } = armSetup();
    const constant = (name: string, boneId: BoneId, value: number): ClipId => {
      const clipId = unwrap(editor.execute("clip.create", { characterId, name, durationFrames: 10 })).clipId;
      unwrap(
        editor.execute("keyframe.set", {
          sceneId: characterId,
          clipId,
          boneId,
          property: "rotation",
          frame: 0,
          value,
        }),
      );
      return clipId;
    };
    const a = constant("A", upper, 10);
    const b = constant("B", upper, 50);
    const elbow = constant("Elbow", lower, 30);
    const instance = unwrap(
      editor.execute("node.create", { sceneId, shape: { type: "character", characterId } }),
    ).nodeId;
    unwrap(editor.execute("clip.place", { sceneId, nodeId: instance, clipId: a, startFrame: 0 }));
    unwrap(
      editor.execute("clip.place", { sceneId, nodeId: instance, clipId: b, startFrame: 10, blendFrames: 4 }),
    );
    unwrap(
      editor.execute("clip.place", {
        sceneId,
        nodeId: instance,
        clipId: elbow,
        startFrame: 5,
        durationFrames: 20,
      }),
    );
    const node = editor.document.scenes[sceneId]!.nodes[instance]!;
    if (node.type !== "character") throw new Error("not a character");
    const at = (frame: number) => characterFrame(character(), { frame, placements: node.clips }).pose;
    expect(at(5).get(upper)!.rotation).toBe(10);
    expect(at(12).get(upper)!.rotation).toBe(30); // halfway through the blend from A to B
    expect(at(15).get(upper)!.rotation).toBe(50);
    expect(at(12).get(lower)!.rotation).toBe(30); // the elbow clip only moves the elbow
    expect(at(25).get(upper)!.rotation).toBe(0); // nothing playing: back to rest
  });

  it("poses a placed character's bones in the scene on top of its clips", () => {
    const { editor, sceneId, characterId, upper } = armSetup();
    const instance = unwrap(
      editor.execute("node.create", { sceneId, shape: { type: "character", characterId } }),
    ).nodeId;
    unwrap(
      editor.execute("animation.setValues", {
        sceneId,
        nodeId: instance,
        boneId: upper,
        frame: 10,
        values: { rotation: 45 },
      }),
    );
    const scene = editor.document.scenes[sceneId]!;
    const tracks = instanceBoneTracks(scene.tracks, instance);
    expect(tracks.get(upper)?.rotation?.keyframes.map((k) => [k.frame, k.value])).toEqual([
      [0, 0],
      [10, 45],
    ]);
    const c = editor.document.characters[characterId]!;
    expect(
      characterFrame(c, { frame: 5, placements: [], boneTracks: tracks }).pose.get(upper)!.rotation,
    ).toBe(22.5);
    // A shape has no bones.
    const box = rect(editor, sceneId, 0, 0, 10, 10);
    expect(
      editor.execute("animation.setValues", {
        sceneId,
        nodeId: box,
        boneId: upper,
        frame: 0,
        values: { rotation: 1 },
      }).ok,
    ).toBe(false);
  });
});

describe("templates and ready-made motions", () => {
  function person() {
    const { editor, sceneId } = makeEditor();
    const characterId = unwrap(editor.execute("character.create", { name: "Kid" })).characterId;
    const head = rect(editor, characterId, -20, -300, 40, 50, "Head");
    rect(editor, characterId, -25, -240, 50, 100, "Body");
    rect(editor, characterId, -25, -130, 15, 120, "Left leg");
    rect(editor, characterId, 10, -130, 15, 120, "Right leg");
    const eye = rect(editor, characterId, -10, -285, 6, 6, "Left eye");
    return { editor, sceneId, characterId, head, eye };
  }

  it("adds a fitted person skeleton with roles and attaches every part", () => {
    const { editor, characterId, head } = person();
    const result = unwrap(editor.execute("rig.addSkeleton", { characterId, template: "person" }));
    const c = editor.document.characters[characterId]!;
    expect(result.boneIds).toHaveLength(16);
    expect(result.bound).toBe(5);
    const headBone = Object.values(c.bones).find((b) => b.role === "head")!;
    expect(headBone.boundNodeIds).toContain(head);
    expect(Object.values(c.bones).filter((b) => b.parentId === null)).toHaveLength(1);
  });

  it("builds walk, blink and other motions from roles and part names", () => {
    const { editor, characterId, eye } = person();
    expect(editor.execute("clip.create", { characterId, preset: "walk" }).ok).toBe(false);
    unwrap(editor.execute("rig.addSkeleton", { characterId, template: "person" }));
    const walk = unwrap(editor.execute("clip.create", { characterId, preset: "walk" }));
    const c = editor.document.characters[characterId]!;
    const clip = c.clips[walk.clipId]!;
    expect(clip).toMatchObject({ name: "Walk cycle", durationFrames: 24, loop: true });
    expect(walk.missing).toEqual([]);
    const thigh = Object.values(c.bones).find((b) => b.role === "thighL")!;
    const swing = [0, 12].map(
      (f) => characterFrame(c, { frame: f, clipId: walk.clipId }).pose.get(thigh.id)!.rotation,
    );
    expect(swing[0]! - thigh.rotation).toBeCloseTo(-20, 5);
    expect(swing[1]! - thigh.rotation).toBeCloseTo(20, 5);

    const blink = unwrap(editor.execute("clip.create", { characterId, preset: "blink" }));
    const blinkClip = editor.document.characters[characterId]!.clips[blink.clipId]!;
    expect(Object.values(blinkClip.tracks).map((t) => t.target)).toEqual([{ kind: "node", nodeId: eye }]);
    // The motions follow the project frame rate.
    unwrap(editor.execute("project.updateSettings", { fps: 12, retime: false }));
    const slow = unwrap(editor.execute("clip.create", { characterId, preset: "run" }));
    expect(editor.document.characters[characterId]!.clips[slow.clipId]!.durationFrames).toBe(8);
  });
});

describe("cleanup, timing and saving", () => {
  it("drops bindings and clip tracks of deleted parts, and moves orphan bones up", () => {
    const { editor, sceneId, characterId, character, upper, lower, upperPart, lowerPart } = armSetup();
    const hand = unwrap(
      editor.execute("bone.create", {
        characterId,
        parentId: lower,
        start: { x: 180, y: 0 },
        end: { x: 200, y: 0 },
      }),
    ).boneId;
    const clipId = unwrap(editor.execute("clip.create", { characterId })).clipId;
    unwrap(
      editor.execute("keyframe.set", {
        sceneId: characterId,
        clipId,
        nodeId: lowerPart,
        property: "x",
        frame: 0,
        value: 1,
      }),
    );
    unwrap(
      editor.execute("keyframe.set", {
        sceneId: characterId,
        clipId,
        boneId: lower,
        property: "rotation",
        frame: 0,
        value: 5,
      }),
    );
    const instance = unwrap(
      editor.execute("node.create", { sceneId, shape: { type: "character", characterId } }),
    ).nodeId;
    unwrap(
      editor.execute("animation.setValues", {
        sceneId,
        nodeId: instance,
        boneId: lower,
        frame: 3,
        values: { rotation: 9 },
      }),
    );
    unwrap(editor.execute("clip.place", { sceneId, nodeId: instance, clipId, startFrame: 0 }));

    unwrap(editor.execute("node.delete", { sceneId: characterId, nodeIds: [upperPart] }));
    expect(character().bones[upper]!.boundNodeIds).toEqual([]);

    const handBefore = boneEnds(boneWorlds(character().bones).get(hand)!, 20);
    unwrap(editor.execute("bone.delete", { characterId, boneIds: [lower] }));
    const c = character();
    expect(c.bones[hand]!.parentId).toBe(upper);
    expect(near(boneEnds(boneWorlds(c.bones).get(hand)!, 20).start)).toEqual(near(handBefore.start));
    expect(c.bones[upper]!.boundNodeIds).toEqual([lowerPart]); // the forearm's part follows the upper arm now
    expect(Object.values(c.clips[clipId]!.tracks).map((t) => t.target.kind)).toEqual(["node"]);
    expect(Object.values(editor.document.scenes[sceneId]!.tracks)).toHaveLength(0);

    unwrap(editor.execute("clip.delete", { characterId, clipId }));
    const node = editor.document.scenes[sceneId]!.nodes[instance]!;
    expect(node.type === "character" ? node.clips : null).toEqual([]);
    editor.undo();
    editor.undo();
    expect(Object.values(editor.document.scenes[sceneId]!.tracks)).toHaveLength(1);
  });

  it("drops scene bone posing with the placed character", () => {
    const { editor, sceneId, characterId, upper } = armSetup();
    const instance = unwrap(
      editor.execute("node.create", { sceneId, shape: { type: "character", characterId } }),
    ).nodeId;
    unwrap(
      editor.execute("animation.setValues", {
        sceneId,
        nodeId: instance,
        boneId: upper,
        frame: 0,
        values: { rotation: 9 },
      }),
    );
    const copy = unwrap(editor.execute("node.duplicate", { sceneId, nodeIds: [instance] })).nodeIds[0]!;
    expect(Object.values(editor.document.scenes[sceneId]!.tracks)).toHaveLength(2);
    unwrap(editor.execute("node.delete", { sceneId, nodeIds: [instance] }));
    const left = Object.values(editor.document.scenes[sceneId]!.tracks);
    expect(left).toHaveLength(1);
    expect(left[0]!.target).toMatchObject({ kind: "instanceBone", nodeId: copy });
    unwrap(editor.execute("character.detach", { sceneId, nodeId: copy }));
    expect(Object.values(editor.document.scenes[sceneId]!.tracks)).toHaveLength(0);
  });

  it("edits placements, retimes them with the frame rate and survives saving", () => {
    const { editor, sceneId, characterId } = armSetup();
    const clipId = unwrap(
      editor.execute("clip.create", { characterId, durationFrames: 12, loop: true }),
    ).clipId;
    const instance = unwrap(
      editor.execute("node.create", { sceneId, shape: { type: "character", characterId } }),
    ).nodeId;
    const placementId = unwrap(
      editor.execute("clip.place", { sceneId, nodeId: instance, clipId, startFrame: 24, speed: 2 }),
    ).placementId;
    const placement = () => {
      const n = editor.document.scenes[sceneId]!.nodes[instance]!;
      return n.type === "character" ? n.clips[0] : undefined;
    };
    expect(placement()).toMatchObject({ startFrame: 24, durationFrames: 6, speed: 2, blendFrames: 0 });
    unwrap(
      editor.execute("clip.updatePlacement", {
        sceneId,
        nodeId: instance,
        placementId,
        durationFrames: 48,
        blendFrames: 6,
      }),
    );
    unwrap(editor.execute("project.updateSettings", { fps: 12 }));
    expect(placement()).toMatchObject({ startFrame: 12, durationFrames: 24, blendFrames: 3 });

    const loaded = parseProject(serializeProject(editor.document));
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.doc).toEqual(editor.document);

    unwrap(
      editor.execute("clip.removePlacement", { sceneId, nodeId: instance, placementIds: [placementId] }),
    );
    expect(placement()).toBeUndefined();
  });
});
