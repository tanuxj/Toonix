/**
 * Editor view state for the open project: which scene is active, whether a library character is open
 * for editing, what is selected, where the playhead is. Reset whenever a project is opened. Not saved
 * in the project.
 */
import {
  spaceOf,
  type CharacterId,
  type NodeId,
  type ProjectDocument,
  type SceneId,
  type SpaceId,
} from "@toonix/core";
import { create } from "zustand";

interface StudioState {
  activeSceneId: SceneId | null;
  /** The library character open on the canvas instead of the scene, or null. */
  editingCharacterId: CharacterId | null;
  /** Selection in the space on the canvas (the scene, or the character being edited). */
  selectedNodeIds: NodeId[];
  /** Playhead position in frames within the active scene. */
  frame: number;
  setActiveScene: (sceneId: SceneId) => void;
  /** Opens a character's parts on the canvas (null returns to the scene), selecting `select`. */
  editCharacter: (characterId: CharacterId | null, select?: NodeId[]) => void;
  select: (ids: NodeId[]) => void;
  setFrame: (frame: number) => void;
  reset: (doc: ProjectDocument | null) => void;
  /** Drops references to scenes, characters or objects that no longer exist (after delete, undo or redo). */
  reconcile: (doc: ProjectDocument) => void;
}

/** The space node commands and the canvas work on: the character being edited, else the scene. */
export function spaceIdOf(state: Pick<StudioState, "activeSceneId" | "editingCharacterId">): SpaceId | null {
  return state.editingCharacterId ?? state.activeSceneId;
}

export const useStudio = create<StudioState>()((set, get) => ({
  activeSceneId: null,
  editingCharacterId: null,
  selectedNodeIds: [],
  frame: 0,
  setActiveScene: (sceneId) => {
    const s = get();
    if (s.activeSceneId !== sceneId || s.editingCharacterId !== null) {
      set({ activeSceneId: sceneId, editingCharacterId: null, selectedNodeIds: [], frame: 0 });
    }
  },
  editCharacter: (characterId, select = []) => {
    set({ editingCharacterId: characterId, selectedNodeIds: select });
  },
  select: (ids) => {
    set({ selectedNodeIds: ids });
  },
  setFrame: (frame) => {
    set({ frame: Math.max(0, Math.round(frame)) });
  },
  reset: (doc) => {
    set({
      activeSceneId: doc?.sceneOrder[0] ?? null,
      editingCharacterId: null,
      selectedNodeIds: [],
      frame: 0,
    });
  },
  reconcile: (doc) => {
    const { activeSceneId, editingCharacterId, selectedNodeIds, frame } = get();
    const scene = activeSceneId ? doc.scenes[activeSceneId] : undefined;
    if (!scene) {
      set({
        activeSceneId: doc.sceneOrder[0] ?? null,
        editingCharacterId: null,
        selectedNodeIds: [],
        frame: 0,
      });
      return;
    }
    if (editingCharacterId && !doc.characters[editingCharacterId]) {
      set({ editingCharacterId: null, selectedNodeIds: [] });
      return;
    }
    const space = spaceOf(doc, editingCharacterId ?? scene.id);
    const kept = selectedNodeIds.filter((id) => space?.nodes[id] !== undefined);
    const lastFrame = scene.durationFrames - 1;
    if (kept.length !== selectedNodeIds.length || frame > lastFrame) {
      set({ selectedNodeIds: kept, frame: Math.min(frame, lastFrame) });
    }
  },
}));
