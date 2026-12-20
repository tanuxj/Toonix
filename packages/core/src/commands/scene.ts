import { z } from "zod";
import { createScene } from "../factories.js";
import {
  Color,
  EntityName,
  SceneId,
  type AudioClipId,
  type AudioTrackId,
  type KeyframeId,
  type NodeId,
  type PlacementId,
  type SceneId as SceneIdType,
  type TrackId,
} from "../schema.js";
import { copySubtree, requireScene, uniqueName } from "./helpers.js";
import { CommandError, defineCommand } from "./types.js";

export const createSceneCommand = defineCommand({
  name: "scene.create",
  title: "Create scene",
  description:
    "Adds an empty scene, after the given scene or at the end of the story. Returns the new scene's ID.",
  destructive: false,
  payload: z
    .object({
      name: EntityName.optional(),
      durationFrames: z.number().int().min(1).max(100_000).optional(),
      afterSceneId: SceneId.optional(),
    })
    .strict(),
  run({ doc, ids }, payload) {
    const name =
      payload.name ??
      uniqueName(
        "Scene",
        Object.values(doc.scenes).map((s) => s.name),
        doc.sceneOrder.length + 1,
      );
    const scene = createScene({ ids, name, settings: doc.settings, durationFrames: payload.durationFrames });
    let index = doc.sceneOrder.length;
    if (payload.afterSceneId !== undefined) {
      const after = doc.sceneOrder.indexOf(payload.afterSceneId);
      if (after === -1) throw new CommandError("not_found", `Scene ${payload.afterSceneId} does not exist.`);
      index = after + 1;
    }
    doc.scenes[scene.id] = scene;
    doc.sceneOrder.splice(index, 0, scene.id);
    return { sceneId: scene.id };
  },
});

export const renameScene = defineCommand({
  name: "scene.rename",
  title: "Rename scene",
  description: "Changes a scene's name.",
  destructive: false,
  payload: z.object({ sceneId: SceneId, name: EntityName }).strict(),
  run({ doc }, { sceneId, name }) {
    requireScene(doc, sceneId).name = name;
  },
});

export const updateScene = defineCommand({
  name: "scene.update",
  title: "Edit scene",
  description: "Changes a scene's name, length in frames or solid background colour.",
  destructive: false,
  payload: z
    .object({
      sceneId: SceneId,
      name: EntityName.optional(),
      durationFrames: z.number().int().min(1).max(100_000).optional(),
      backgroundColor: Color.optional(),
      notes: z.string().max(20_000).optional(),
      transitionIn: z
        .object({
          kind: z.enum(["cut", "fade", "dissolve"]),
          durationFrames: z.number().int().min(0).max(1000),
        })
        .strict()
        .optional(),
      camera: z
        .object({
          x: z.number().min(-1e6).max(1e6).optional(),
          y: z.number().min(-1e6).max(1e6).optional(),
          zoom: z.number().min(0.01).max(100).optional(),
          rotation: z.number().min(-3600).max(3600).optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
  run({ doc }, payload) {
    const scene = requireScene(doc, payload.sceneId);
    if (payload.name !== undefined) scene.name = payload.name;
    if (payload.durationFrames !== undefined) scene.durationFrames = payload.durationFrames;
    if (payload.backgroundColor !== undefined) {
      scene.background = { kind: "solid", color: payload.backgroundColor };
    }
    if (payload.notes !== undefined) scene.notes = payload.notes;
    if (payload.transitionIn !== undefined) {
      const { kind, durationFrames } = payload.transitionIn;
      scene.transitionIn = { kind, durationFrames: kind === "cut" ? 0 : Math.max(1, durationFrames) };
    }
    if (payload.camera !== undefined) {
      const c = payload.camera;
      if (c.x !== undefined) scene.camera.x = c.x;
      if (c.y !== undefined) scene.camera.y = c.y;
      if (c.zoom !== undefined) scene.camera.zoom = c.zoom;
      if (c.rotation !== undefined) scene.camera.rotation = c.rotation;
    }
  },
});

export const duplicateScene = defineCommand({
  name: "scene.duplicate",
  title: "Duplicate scene",
  description:
    "Copies a scene with everything in it (objects, placed characters and their clips, keyframes, audio, camera, transition) right after it. Script lines stay linked to the original. Returns the copy's ID.",
  destructive: false,
  payload: z.object({ sceneId: SceneId, name: EntityName.optional() }).strict(),
  run({ doc, ids }, { sceneId, name }) {
    const source = requireScene(doc, sceneId);
    const nextNode = () => ids.next("node") as NodeId;
    const copy = JSON.parse(JSON.stringify(source)) as typeof source;
    copy.id = ids.next("scene") as SceneIdType;
    const taken = Object.values(doc.scenes).map((s) => s.name);
    copy.name =
      name ??
      (taken.includes(`${source.name} copy`)
        ? uniqueName(`${source.name} copy`, taken, 2)
        : `${source.name} copy`
      ).slice(0, 120);
    copy.nodes = {};
    const idMap = new Map<NodeId, NodeId>();
    copy.rootIds = source.rootIds.map((id) =>
      copySubtree((n) => source.nodes[n], id, null, copy.nodes, nextNode, idMap),
    );
    for (const node of Object.values(copy.nodes)) {
      if (node.type === "character") {
        for (const placement of node.clips) placement.id = ids.next("placement") as PlacementId;
      }
    }
    copy.tracks = {};
    for (const track of Object.values(source.tracks)) {
      const t = JSON.parse(JSON.stringify(track)) as typeof track;
      if (t.target.kind === "node" || t.target.kind === "instanceBone") {
        const mapped = idMap.get(t.target.nodeId);
        if (!mapped) continue;
        t.target.nodeId = mapped;
      }
      t.id = ids.next("track") as TrackId;
      for (const key of t.keyframes) key.id = ids.next("keyframe") as KeyframeId;
      copy.tracks[t.id] = t;
    }
    copy.audioTracks = {};
    copy.audioTrackOrder = [];
    for (const trackId of source.audioTrackOrder) {
      const track = source.audioTracks[trackId];
      if (!track) continue;
      const t = JSON.parse(JSON.stringify(track)) as typeof track;
      t.id = ids.next("audioTrack") as AudioTrackId;
      t.clips = {};
      for (const clip of Object.values(track.clips)) {
        const c = JSON.parse(JSON.stringify(clip)) as typeof clip;
        c.id = ids.next("audioClip") as AudioClipId;
        // A script line's spoken audio stays with the original scene.
        c.scriptBlockId = null;
        t.clips[c.id] = c;
      }
      copy.audioTracks[t.id] = t;
      copy.audioTrackOrder.push(t.id);
    }
    doc.scenes[copy.id] = copy;
    doc.sceneOrder.splice(doc.sceneOrder.indexOf(sceneId) + 1, 0, copy.id);
    return { sceneId: copy.id };
  },
});

export const reorderScene = defineCommand({
  name: "scene.reorder",
  title: "Move scene",
  description: "Moves a scene to a new position (0 = first) in the story order.",
  destructive: false,
  payload: z.object({ sceneId: SceneId, toIndex: z.number().int().min(0) }).strict(),
  run({ doc }, { sceneId, toIndex }) {
    requireScene(doc, sceneId);
    if (toIndex >= doc.sceneOrder.length) {
      throw new CommandError(
        "not_allowed",
        `Position ${toIndex} is past the last scene (${doc.sceneOrder.length - 1}).`,
      );
    }
    const from = doc.sceneOrder.indexOf(sceneId);
    doc.sceneOrder.splice(from, 1);
    doc.sceneOrder.splice(toIndex, 0, sceneId);
  },
});

export const deleteScene = defineCommand({
  name: "scene.delete",
  title: "Delete scene",
  description:
    "Deletes a scene with everything in it. Script lines linked to it are kept and unlinked. The last scene cannot be deleted.",
  destructive: true,
  payload: z.object({ sceneId: SceneId }).strict(),
  run({ doc }, { sceneId }) {
    requireScene(doc, sceneId);
    if (doc.sceneOrder.length <= 1) {
      throw new CommandError("not_allowed", "A project needs at least one scene.");
    }
    delete doc.scenes[sceneId];
    doc.sceneOrder.splice(doc.sceneOrder.indexOf(sceneId), 1);
    for (const block of doc.script.blocks) {
      if (block.sceneId === sceneId) block.sceneId = null;
    }
    // A plan keeps its scene, just no longer linked to a generated one.
    for (const planScene of doc.storyPlan?.scenes ?? []) {
      if (planScene.sceneId === sceneId) {
        planScene.sceneId = null;
        planScene.fingerprint = null;
      }
    }
  },
});
