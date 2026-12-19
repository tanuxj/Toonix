/** The recent-projects list shown on Home (backed by the Rust `recent_*` commands). */
import { create } from "zustand";
import { backend, errorMessage, isDesktop, type RecentEntry } from "../platform/backend";
import { toast } from "../ui/overlays";

interface RecentState {
  entries: RecentEntry[];
  loaded: boolean;
  refresh: () => Promise<void>;
  remove: (path: string) => Promise<void>;
}

export const useRecent = create<RecentState>()((set, get) => ({
  entries: [],
  loaded: false,
  refresh: async () => {
    if (!isDesktop()) {
      set({ loaded: true });
      return;
    }
    try {
      set({ entries: await backend.recentList(), loaded: true });
    } catch (error) {
      set({ loaded: true });
      toast("error", "Could not load recent projects", errorMessage(error));
    }
  },
  remove: async (path) => {
    try {
      await backend.recentRemove(path);
      await get().refresh();
    } catch (error) {
      toast("error", "Could not update recent projects", errorMessage(error));
    }
  },
}));
