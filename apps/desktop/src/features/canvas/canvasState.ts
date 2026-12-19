/**
 * Canvas UI state that React shows (tool rail, status bar, view menu, inline text editor). The
 * canvas itself reads these stores directly and never re-renders through React.
 */
import type { NodeId } from "@toonix/core";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type ToolId =
  "select" | "hand" | "zoom" | "pen" | "pencil" | "rect" | "ellipse" | "line" | "polygon" | "text" | "bone";

export const useTool = create<{ tool: ToolId; setTool: (tool: ToolId) => void }>()((set) => ({
  tool: "select",
  setTool: (tool) => {
    set({ tool });
  },
}));

export const GRID_SIZES = [10, 20, 25, 50, 100] as const;

const COLOR = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

interface DrawStyle {
  /** Stroke for new pen and pencil paths. */
  strokeColor: string;
  strokeWidth: number;
  /** Fill for closed pen paths, or null for none. */
  fillColor: string | null;
  set: (change: Partial<Omit<DrawStyle, "set">>) => void;
}

/** The look of new pen and pencil drawings (per user, not in the project). */
export const useDrawStyle = create<DrawStyle>()(
  persist(
    (set) => ({
      strokeColor: "#1a1917",
      strokeWidth: 4,
      fillColor: null,
      set: (change) => {
        set(change);
      },
    }),
    {
      name: "toonix.drawStyle.v1",
      partialize: ({ strokeColor, strokeWidth, fillColor }) => ({ strokeColor, strokeWidth, fillColor }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<DrawStyle>;
        const color = (v: unknown, d: string) => (typeof v === "string" && COLOR.test(v) ? v : d);
        return {
          ...current,
          strokeColor: color(p.strokeColor, current.strokeColor),
          strokeWidth:
            typeof p.strokeWidth === "number" && p.strokeWidth >= 0 && p.strokeWidth <= 1000
              ? p.strokeWidth
              : current.strokeWidth,
          fillColor: p.fillColor === null ? null : color(p.fillColor, current.fillColor ?? "") || null,
        };
      },
    },
  ),
);

interface ViewSettings {
  showGrid: boolean;
  gridSize: number;
  snapToGrid: boolean;
  snapToObjects: boolean;
  showSafeAreas: boolean;
  set: (change: Partial<Omit<ViewSettings, "set">>) => void;
}

/** Per-user canvas view options. Not stored in the project. */
export const useViewSettings = create<ViewSettings>()(
  persist(
    (set) => ({
      showGrid: false,
      gridSize: 20,
      snapToGrid: false,
      snapToObjects: true,
      showSafeAreas: false,
      set: (change) => {
        set(change);
      },
    }),
    {
      name: "toonix.canvasView.v1",
      partialize: ({ showGrid, gridSize, snapToGrid, snapToObjects, showSafeAreas }) => ({
        showGrid,
        gridSize,
        snapToGrid,
        snapToObjects,
        showSafeAreas,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<ViewSettings>;
        const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
        return {
          ...current,
          showGrid: bool(p.showGrid, current.showGrid),
          snapToGrid: bool(p.snapToGrid, current.snapToGrid),
          snapToObjects: bool(p.snapToObjects, current.snapToObjects),
          showSafeAreas: bool(p.showSafeAreas, current.showSafeAreas),
          gridSize: GRID_SIZES.includes(p.gridSize as (typeof GRID_SIZES)[number])
            ? (p.gridSize as number)
            : current.gridSize,
        };
      },
    },
  ),
);

export interface TextEditState {
  /** The text being edited, or null for a new text that does not exist yet. */
  nodeId: NodeId | null;
  /** Where a new text goes, in its parent's space. */
  at: { x: number; y: number } | null;
  parentId: NodeId | null;
  maxWidth: number | null;
  value: string;
}

interface CanvasSession {
  /** Current zoom, for the status bar (the camera itself lives in the canvas controller). */
  zoom: number;
  /** The group the user has entered by double-clicking, or null for the whole scene. */
  scope: NodeId | null;
  textEdit: TextEditState | null;
  /** The path or polygon whose points are being edited, or null. */
  pointEdit: NodeId | null;
  /** Why the canvas could not start, if it could not. */
  rendererError: string | null;
}

export const useCanvasSession = create<CanvasSession>()(() => ({
  zoom: 1,
  scope: null,
  textEdit: null,
  pointEdit: null,
  rendererError: null,
}));
