import type { Draft } from "immer";
import { z } from "zod";
import { retimeFrame } from "../animation.js";
import { Color, EntityName, type PropertyTrack } from "../schema.js";
import { defineCommand } from "./types.js";

/** Moves a track's keyframes to a new frame rate; keyframes that land on one frame keep the later. */
function retimeTrack(track: Draft<PropertyTrack>, from: number, to: number): void {
  const byFrame = new Map<number, (typeof track.keyframes)[number]>();
  for (const key of track.keyframes) {
    key.frame = retimeFrame(key.frame, from, to);
    byFrame.set(key.frame, key);
  }
  track.keyframes = [...byFrame.values()].sort((a, b) => a.frame - b.frame);
}

export const renameProject = defineCommand({
  name: "project.rename",
  title: "Rename project",
  description: "Changes the project's display name.",
  destructive: false,
  payload: z.object({ name: EntityName }).strict(),
  run({ doc }, { name }) {
    doc.meta.name = name;
  },
});

export const updateProjectSettings = defineCommand({
  name: "project.updateSettings",
  title: "Change project settings",
  description:
    "Changes the canvas size, the default background colour for new scenes, or the frame rate. A new frame rate keeps every scene, keyframe and audio clip at the same time in seconds unless retime is false.",
  destructive: false,
  payload: z
    .object({
      width: z.number().int().min(16).max(8192).optional(),
      height: z.number().int().min(16).max(8192).optional(),
      backgroundColor: Color.optional(),
      fps: z.number().int().min(1).max(120).optional(),
      retime: z.boolean().optional(),
    })
    .strict()
    .refine((p) => Object.keys(p).length > 0, "Give at least one setting to change"),
  run({ doc }, payload) {
    if (payload.width !== undefined) doc.settings.width = payload.width;
    if (payload.height !== undefined) doc.settings.height = payload.height;
    if (payload.backgroundColor !== undefined) doc.settings.backgroundColor = payload.backgroundColor;
    const from = doc.settings.fps;
    const to = payload.fps;
    if (to === undefined || to === from) return;
    doc.settings.fps = to;
    if (payload.retime === false) return;
    for (const scene of Object.values(doc.scenes)) {
      scene.durationFrames = Math.max(1, retimeFrame(scene.durationFrames, from, to));
      scene.transitionIn.durationFrames = retimeFrame(scene.transitionIn.durationFrames, from, to);
      for (const track of Object.values(scene.tracks)) retimeTrack(track, from, to);
      for (const node of Object.values(scene.nodes)) {
        if (node.type !== "character") continue;
        for (const placement of node.clips) {
          placement.startFrame = retimeFrame(placement.startFrame, from, to);
          placement.durationFrames = Math.max(1, retimeFrame(placement.durationFrames, from, to));
          placement.blendFrames = retimeFrame(placement.blendFrames, from, to);
        }
      }
      for (const audio of Object.values(scene.audioTracks)) {
        for (const clip of Object.values(audio.clips))
          clip.startFrame = retimeFrame(clip.startFrame, from, to);
      }
    }
    for (const character of Object.values(doc.characters)) {
      for (const clip of Object.values(character.clips)) {
        clip.durationFrames = Math.max(1, retimeFrame(clip.durationFrames, from, to));
        for (const track of Object.values(clip.tracks)) retimeTrack(track, from, to);
      }
    }
  },
});
