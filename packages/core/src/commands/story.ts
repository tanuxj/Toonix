import { z } from "zod";
import { SceneId, StoryPlan } from "../schema.js";
import { requireScene } from "./helpers.js";
import { CommandError, defineCommand } from "./types.js";

export const setStoryPlan = defineCommand({
  name: "story.setPlan",
  title: "Save story plan",
  description:
    "Keeps the story plan the project's scenes were made from (or clears it with null). Scenes and characters it names must exist. Used by Toonix when the user applies a plan; it makes no scenes itself.",
  destructive: false,
  payload: z.object({ plan: StoryPlan.nullable() }).strict(),
  run({ doc }, { plan }) {
    if (plan) {
      for (const scene of plan.scenes) {
        if (scene.sceneId && !doc.scenes[scene.sceneId]) {
          throw new CommandError("not_found", `Scene ${scene.sceneId} (${scene.title}) does not exist.`);
        }
      }
      for (const member of plan.cast) {
        if (member.characterId && !doc.characters[member.characterId]) {
          throw new CommandError(
            "not_found",
            `Character ${member.characterId} (${member.name}) does not exist.`,
          );
        }
      }
    }
    doc.storyPlan = plan;
  },
});

export const resetScene = defineCommand({
  name: "story.resetScene",
  title: "Clear scene for regeneration",
  description:
    "Empties a scene (all objects, keyframes and empty audio tracks, and the camera) so it can be built again from its plan. Keeps the scene itself, its name, length, order, script links and any recorded or generated audio.",
  destructive: true,
  payload: z.object({ sceneId: SceneId }).strict(),
  run({ doc }, { sceneId }) {
    const scene = requireScene(doc, sceneId);
    scene.nodes = {};
    scene.rootIds = [];
    scene.tracks = {};
    for (const id of [...scene.audioTrackOrder]) {
      const track = scene.audioTracks[id];
      if (track && Object.keys(track.clips).length === 0) {
        delete scene.audioTracks[id];
        scene.audioTrackOrder.splice(scene.audioTrackOrder.indexOf(id), 1);
      }
    }
    scene.camera = { x: doc.settings.width / 2, y: doc.settings.height / 2, zoom: 1, rotation: 0 };
  },
});
