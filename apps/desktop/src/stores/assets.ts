/** Asset files the open project refers to but that are not in its folder (moved or deleted by hand). */
import type { ProjectDocument } from "@toonix/core";
import { create } from "zustand";
import { backend } from "../platform/backend";

interface AssetFilesState {
  missing: ReadonlySet<string>;
  /** Re-checks every asset file of `doc` on disk. Failures leave the last known state. */
  check: (path: string, doc: ProjectDocument) => Promise<void>;
  reset: () => void;
}

export const useAssetFiles = create<AssetFilesState>()((set) => ({
  missing: new Set(),
  check: async (path, doc) => {
    const files = [...new Set(Object.values(doc.assets).map((a) => a.file))];
    if (files.length === 0) {
      set({ missing: new Set() });
      return;
    }
    try {
      set({ missing: new Set(await backend.assetsMissing(path, files)) });
    } catch (error) {
      console.warn("Could not check asset files:", error);
    }
  },
  reset: () => {
    set({ missing: new Set() });
  },
}));
