/**
 * Rigging UI state. While a character is open it is in one of three modes: Parts (draw and arrange its
 * drawing), Bones (build the skeleton and attach parts) or Animate (pose bones in one of its clips on the
 * clip's own timeline). In a scene, the bones of the selected placed character can be posed directly.
 * Not saved in the project.
 */
import type { BoneId, CharacterId, ClipId, NodeId } from "@toonix/core";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type CharacterMode = "parts" | "rig" | "animate";

interface RigState {
  mode: CharacterMode;
  /** The clip open in Animate mode, per character. */
  clipOf: Readonly<Record<string, ClipId>>;
  /** Playhead inside the open clip. */
  clipFrame: number;
  /** Selected bone: its ID inside a character, `<instanceId>/<boneId>` for a placed character. */
  selectedBone: string | null;
  /**
   * In a scene, the selected placed character's bones are on the canvas to pose. Off by default, so
   * dragging a selected character still moves it.
   */
  posing: boolean;
  setMode: (mode: CharacterMode) => void;
  setPosing: (on: boolean) => void;
  openClip: (characterId: CharacterId, clipId: ClipId | null) => void;
  setClipFrame: (frame: number) => void;
  selectBone: (key: string | null) => void;
  reset: () => void;
}

export const useRig = create<RigState>()((set, get) => ({
  mode: "parts",
  clipOf: {},
  clipFrame: 0,
  selectedBone: null,
  posing: false,
  setMode: (mode) => {
    if (get().mode !== mode) set({ mode, selectedBone: null });
  },
  setPosing: (on) => {
    if (get().posing !== on) set(on ? { posing: true } : { posing: false, selectedBone: null });
  },
  openClip: (characterId, clipId) => {
    const next = { ...get().clipOf };
    if (clipId) next[characterId] = clipId;
    else delete next[characterId];
    set({ clipOf: next, clipFrame: 0 });
  },
  setClipFrame: (frame) => {
    set({ clipFrame: Math.max(0, Math.round(frame)) });
  },
  selectBone: (key) => {
    if (get().selectedBone !== key) set({ selectedBone: key });
  },
  reset: () => {
    set({ mode: "parts", clipOf: {}, clipFrame: 0, selectedBone: null, posing: false });
  },
}));

interface RigPrefs {
  /** Dragging a bone's tip bends the bone above it too (inverse kinematics). */
  ik: boolean;
  set: (change: Partial<Omit<RigPrefs, "set">>) => void;
}

export const useRigPrefs = create<RigPrefs>()(
  persist(
    (set) => ({
      ik: false,
      set: (change) => {
        set(change);
      },
    }),
    {
      name: "toonix.rig.v1",
      partialize: ({ ik }) => ({ ik }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<RigPrefs>;
        return {
          ...current,
          ik: typeof p.ik === "boolean" ? p.ik : current.ik,
        };
      },
    },
  ),
);

/** Splits a bone key into its placed character (null inside a character) and bone ID. */
export function parseBoneKey(key: string): { nodeId: NodeId | null; boneId: BoneId } {
  const slash = key.indexOf("/");
  return slash < 0
    ? { nodeId: null, boneId: key as BoneId }
    : { nodeId: key.slice(0, slash) as NodeId, boneId: key.slice(slash + 1) as BoneId };
}
