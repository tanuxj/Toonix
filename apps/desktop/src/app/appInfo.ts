/** Facts from the backend (version, default folders), loaded once at startup. */
import { create } from "zustand";
import { backend, isDesktop, type AppInfo } from "../platform/backend";
import { usePreferences } from "../stores/preferences";

interface AppInfoState {
  info: AppInfo | null;
  error: string | null;
  load: () => Promise<void>;
}

export const useAppInfo = create<AppInfoState>()((set) => ({
  info: null,
  error: null,
  load: async () => {
    if (!isDesktop()) {
      set({ error: "Not running inside the Toonix desktop window." });
      return;
    }
    try {
      set({ info: await backend.appInfo(), error: null });
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) });
    }
  },
}));

/** Folder for new and imported projects: the user's choice, else Documents/Toonix. */
export function projectsDir(): string | null {
  return usePreferences.getState().projectsDir ?? useAppInfo.getState().info?.defaultProjectsDir ?? null;
}

export function useProjectsDir(): string | null {
  const chosen = usePreferences((s) => s.projectsDir);
  const fallback = useAppInfo((s) => s.info?.defaultProjectsDir ?? null);
  return chosen ?? fallback;
}
