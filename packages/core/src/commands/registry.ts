import type { z } from "zod";
import { addAssets, deleteAssets, moveAssets, relinkAsset, renameAsset } from "./asset.js";
import {
  characterFromNodes,
  createCharacter,
  deleteCharacter,
  detachCharacter,
  duplicateCharacter,
  updateCharacter,
} from "./character.js";
import {
  deleteKeyframes,
  deleteTracks,
  duplicateKeyframes,
  moveKeyframes,
  setAnimatedValues,
  setKeyframe,
  setKeyframeEasing,
  setKeyframeValue,
} from "./keyframe.js";
import { createNode, deleteNodes, updateNode } from "./node.js";
import {
  addSkeleton,
  autoBindParts,
  bindParts,
  createBone,
  createClip,
  deleteBones,
  deleteClip,
  duplicateClip,
  placeClip,
  removePlacements,
  setBoneParent,
  unbindParts,
  updateBone,
  updateClip,
  updatePlacement,
} from "./rig.js";
import { convertToPath, pasteNodes } from "./vector.js";
import { renameProject, updateProjectSettings } from "./project.js";
import {
  duplicateNodes,
  groupNodes,
  moveNodes,
  reorderNode,
  setNodeProps,
  ungroupNode,
} from "./structure.js";
import {
  createSceneCommand,
  deleteScene,
  duplicateScene,
  renameScene,
  reorderScene,
  updateScene,
} from "./scene.js";
import {
  assignScriptCharacter,
  createScenesFromScript,
  linkScriptScene,
  setScriptSource,
  updateScriptBlock,
} from "./script.js";
import {
  addAudioClip,
  addAudioTrack,
  deleteAudioClips,
  deleteAudioTrack,
  duplicateAudioClip,
  reorderAudioTrack,
  splitAudioClip,
  updateAudioClip,
  updateAudioTrack,
} from "./audio.js";
import { assignVoice, placeSpokenLine, updateSpeechSettings } from "./voice.js";
import { resetScene, setStoryPlan } from "./story.js";
import type { CommandDef } from "./types.js";

/**
 * Every command the editor knows. Later phases append to this list; names are permanent once shipped.
 */
export const builtinCommands = [
  renameProject,
  updateProjectSettings,
  createSceneCommand,
  renameScene,
  updateScene,
  reorderScene,
  deleteScene,
  duplicateScene,
  setScriptSource,
  updateScriptBlock,
  assignScriptCharacter,
  linkScriptScene,
  createScenesFromScript,
  addAudioTrack,
  updateAudioTrack,
  deleteAudioTrack,
  reorderAudioTrack,
  addAudioClip,
  updateAudioClip,
  splitAudioClip,
  duplicateAudioClip,
  deleteAudioClips,
  assignVoice,
  updateSpeechSettings,
  placeSpokenLine,
  setStoryPlan,
  resetScene,
  createNode,
  updateNode,
  deleteNodes,
  setNodeProps,
  reorderNode,
  moveNodes,
  groupNodes,
  ungroupNode,
  duplicateNodes,
  pasteNodes,
  convertToPath,
  createCharacter,
  updateCharacter,
  deleteCharacter,
  duplicateCharacter,
  characterFromNodes,
  detachCharacter,
  setKeyframe,
  setAnimatedValues,
  deleteKeyframes,
  moveKeyframes,
  duplicateKeyframes,
  setKeyframeEasing,
  setKeyframeValue,
  deleteTracks,
  createBone,
  updateBone,
  setBoneParent,
  deleteBones,
  bindParts,
  unbindParts,
  autoBindParts,
  addSkeleton,
  createClip,
  updateClip,
  duplicateClip,
  deleteClip,
  placeClip,
  updatePlacement,
  removePlacements,
  addAssets,
  renameAsset,
  moveAssets,
  deleteAssets,
  relinkAsset,
] as const;

export type BuiltinCommand = (typeof builtinCommands)[number];
export type CommandName = BuiltinCommand["name"];
export type CommandByName<N extends CommandName> = Extract<BuiltinCommand, { name: N }>;
/** What callers pass: the schema's input type (branded IDs accept plain strings, then get checked). */
export type PayloadOf<N extends CommandName> = z.input<CommandByName<N>["payload"]>;
export type ResultOf<N extends CommandName> = ReturnType<CommandByName<N>["run"]>;

export type CommandRegistry = ReadonlyMap<string, CommandDef>;

export function createRegistry(commands: readonly CommandDef[] = builtinCommands): CommandRegistry {
  const map = new Map<string, CommandDef>();
  for (const command of commands) {
    if (map.has(command.name)) throw new Error(`Duplicate command name ${command.name}`);
    map.set(command.name, command);
  }
  return map;
}
