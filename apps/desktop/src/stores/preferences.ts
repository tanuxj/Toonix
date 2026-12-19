/** Per-user application preferences (not project data). */
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type ThemeName = "light";

interface PreferencesState {
  /** Folder where new projects are created. Null means the default, Documents/Toonix. */
  projectsDir: string | null;
  /** Only the light theme exists today; the attribute is wired so a dark theme is a token-only change. */
  theme: ThemeName;
  setProjectsDir: (dir: string | null) => void;
}

export const usePreferences = create<PreferencesState>()(
  persist(
    (set) => ({
      projectsDir: null,
      theme: "light",
      setProjectsDir: (dir) => {
        set({ projectsDir: dir });
      },
    }),
    {
      name: "toonix.preferences.v1",
      partialize: ({ projectsDir, theme }) => ({ projectsDir, theme }),
    },
  ),
);
