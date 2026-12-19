/**
 * Workspace layout: panel sizes and which panels are open. Persisted per user so the workspace looks
 * the same after a restart. Never stored in the project file.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";

export const LAYOUT_LIMITS = {
  left: { min: 200, max: 420, default: 248 },
  right: { min: 240, max: 440, default: 288 },
  timeline: { min: 120, max: 640, default: 220 },
} as const;

export type PanelId = "left" | "right" | "timeline";
export type LeftTab = "story" | "assets" | "characters";

/** Space the canvas always keeps; panels give way before it shrinks below this. */
export const MIN_CANVAS = { width: 360, height: 200 } as const;

export interface PanelFitInput {
  /** Size of the workspace area, px (0 = not measured yet). */
  width: number;
  height: number;
  leftWidth: number;
  rightWidth: number;
  timelineHeight: number;
  leftOpen: boolean;
  rightOpen: boolean;
  timelineOpen: boolean;
}

/**
 * The sizes panels are drawn at. The stored sizes are the user's preference; when the window is too
 * small for them, side panels shrink toward their minimum (in proportion to how far above it they are)
 * and the timeline gives up height, so the canvas keeps `MIN_CANVAS`. Never below a panel's minimum:
 * past that point the user hides a panel instead.
 */
export function fitPanels(input: PanelFitInput): { left: number; right: number; timeline: number } {
  let left = input.leftWidth;
  let right = input.rightWidth;
  let timeline = input.timelineHeight;
  if (input.width > 0) {
    const used = (input.leftOpen ? left : 0) + (input.rightOpen ? right : 0);
    const overflow = used + MIN_CANVAS.width - input.width;
    if (overflow > 0) {
      const slackL = input.leftOpen ? left - LAYOUT_LIMITS.left.min : 0;
      const slackR = input.rightOpen ? right - LAYOUT_LIMITS.right.min : 0;
      const slack = slackL + slackR;
      if (slack > 0) {
        const take = Math.min(overflow, slack);
        left -= Math.round((take * slackL) / slack);
        right -= Math.round((take * slackR) / slack);
      }
    }
  }
  if (input.height > 0 && input.timelineOpen) {
    const room = input.height - MIN_CANVAS.height;
    timeline = Math.max(LAYOUT_LIMITS.timeline.min, Math.min(timeline, room));
  }
  return { left, right, timeline };
}

interface LayoutState {
  leftWidth: number;
  rightWidth: number;
  timelineHeight: number;
  leftOpen: boolean;
  rightOpen: boolean;
  timelineOpen: boolean;
  leftTab: LeftTab;
  setLeftTab: (tab: LeftTab) => void;
  setSize: (panel: PanelId, size: number) => void;
  resetSize: (panel: PanelId) => void;
  toggle: (panel: PanelId) => void;
  /** Hides every panel, or restores them if all are hidden. */
  toggleAll: () => void;
}

export function clampSize(panel: PanelId, size: number): number {
  const { min, max } = LAYOUT_LIMITS[panel];
  return Math.round(Math.min(max, Math.max(min, size)));
}

const SIZE_KEY = { left: "leftWidth", right: "rightWidth", timeline: "timelineHeight" } as const;
const OPEN_KEY = { left: "leftOpen", right: "rightOpen", timeline: "timelineOpen" } as const;

export const useLayout = create<LayoutState>()(
  persist(
    (set, get) => ({
      leftWidth: LAYOUT_LIMITS.left.default,
      rightWidth: LAYOUT_LIMITS.right.default,
      timelineHeight: LAYOUT_LIMITS.timeline.default,
      leftOpen: true,
      rightOpen: true,
      timelineOpen: true,
      leftTab: "story",
      setLeftTab: (tab) => {
        set({ leftTab: tab, leftOpen: true });
      },
      setSize: (panel, size) => {
        set({ [SIZE_KEY[panel]]: clampSize(panel, size) });
      },
      resetSize: (panel) => {
        set({ [SIZE_KEY[panel]]: LAYOUT_LIMITS[panel].default });
      },
      toggle: (panel) => {
        set({ [OPEN_KEY[panel]]: !get()[OPEN_KEY[panel]] });
      },
      toggleAll: () => {
        const { leftOpen, rightOpen, timelineOpen } = get();
        const anyOpen = leftOpen || rightOpen || timelineOpen;
        set({ leftOpen: !anyOpen, rightOpen: !anyOpen, timelineOpen: !anyOpen });
      },
    }),
    {
      name: "toonix.layout.v1",
      partialize: ({
        leftWidth,
        rightWidth,
        timelineHeight,
        leftOpen,
        rightOpen,
        timelineOpen,
        leftTab,
      }) => ({
        leftWidth,
        rightWidth,
        timelineHeight,
        leftOpen,
        rightOpen,
        timelineOpen,
        leftTab,
      }),
      // Sizes written by an older build or edited by hand are clamped back into range.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<LayoutState>;
        const num = (v: unknown, panel: PanelId, fallback: number) =>
          typeof v === "number" && Number.isFinite(v) ? clampSize(panel, v) : fallback;
        const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
        return {
          ...current,
          leftWidth: num(p.leftWidth, "left", current.leftWidth),
          rightWidth: num(p.rightWidth, "right", current.rightWidth),
          timelineHeight: num(p.timelineHeight, "timeline", current.timelineHeight),
          leftOpen: bool(p.leftOpen, current.leftOpen),
          rightOpen: bool(p.rightOpen, current.rightOpen),
          timelineOpen: bool(p.timelineOpen, current.timelineOpen),
          leftTab:
            p.leftTab === "assets" || p.leftTab === "story" || p.leftTab === "characters"
              ? p.leftTab
              : current.leftTab,
        };
      },
    },
  ),
);
