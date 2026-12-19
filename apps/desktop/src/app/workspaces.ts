/**
 * Workspaces inside an open project. Each phase adds its workspace here when it is usable; the title
 * bar only lists workspaces that exist, so there are never tabs that lead nowhere.
 *
 * Built: story (Phase 7), animation. Planned: audio (Phase 8), export (Phase 13).
 */
import { create } from "zustand";

export type WorkspaceId = "animation" | "character" | "story" | "audio" | "export";

export const WORKSPACES: readonly { id: WorkspaceId; label: string }[] = [
  { id: "story", label: "Story" },
  { id: "animation", label: "Animation" },
];

export const useWorkspace = create<{ current: WorkspaceId; setCurrent: (id: WorkspaceId) => void }>()(
  (set) => ({
    current: "animation",
    setCurrent: (id) => {
      set({ current: id });
    },
  }),
);
