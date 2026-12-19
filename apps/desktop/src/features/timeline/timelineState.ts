/**
 * Timeline UI state. `useTimelineView` holds per-user preferences (zoom, column width, row height,
 * loop, auto-key, onion skin), saved outside the project. `useTimelineSession` holds what is going on
 * right now: playback, selected keyframes and which tracks are expanded.
 */
import type { KeyframeId, TrackId } from "@toonix/core";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type RowSize = "compact" | "normal" | "tall";
export const ROW_HEIGHT: Record<RowSize, number> = { compact: 22, normal: 28, tall: 36 };
export const MIN_PX_PER_FRAME = 0.25;
export const MAX_PX_PER_FRAME = 60;
export const HEAD_WIDTH = { min: 160, max: 420, initial: 220 };

interface TimelineView {
  /** Horizontal zoom in pixels per frame, or null to fit the scene in the visible width. */
  pxPerFrame: number | null;
  headWidth: number;
  rowSize: RowSize;
  loop: boolean;
  /** Changing an object at the playhead keys every changed property, not just animated ones. */
  autoKey: boolean;
  onion: boolean;
  /** Frames between onion-skin ghosts. */
  onionStep: number;
  set: (change: Partial<Omit<TimelineView, "set">>) => void;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export const useTimelineView = create<TimelineView>()(
  persist(
    (set) => ({
      pxPerFrame: null,
      headWidth: HEAD_WIDTH.initial,
      rowSize: "normal",
      loop: true,
      autoKey: false,
      onion: false,
      onionStep: 2,
      set: (change) => {
        set(change);
      },
    }),
    {
      name: "toonix.timeline.v1",
      partialize: ({ pxPerFrame, headWidth, rowSize, loop, autoKey, onion, onionStep }) => ({
        pxPerFrame,
        headWidth,
        rowSize,
        loop,
        autoKey,
        onion,
        onionStep,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<TimelineView>;
        const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
        return {
          ...current,
          pxPerFrame: num(p.pxPerFrame) ? clamp(p.pxPerFrame, MIN_PX_PER_FRAME, MAX_PX_PER_FRAME) : null,
          headWidth: num(p.headWidth)
            ? clamp(p.headWidth, HEAD_WIDTH.min, HEAD_WIDTH.max)
            : current.headWidth,
          rowSize: p.rowSize && p.rowSize in ROW_HEIGHT ? p.rowSize : current.rowSize,
          loop: typeof p.loop === "boolean" ? p.loop : current.loop,
          autoKey: typeof p.autoKey === "boolean" ? p.autoKey : current.autoKey,
          onion: typeof p.onion === "boolean" ? p.onion : current.onion,
          onionStep: num(p.onionStep) ? clamp(Math.round(p.onionStep), 1, 24) : current.onionStep,
        };
      },
    },
  ),
);

export interface KeyRef {
  trackId: TrackId;
  keyframeId: KeyframeId;
}

export const keyOf = (ref: KeyRef): string => `${ref.trackId}:${ref.keyframeId}`;
export const refOf = (key: string): KeyRef => {
  const [trackId, keyframeId] = key.split(":");
  return { trackId: trackId as TrackId, keyframeId: keyframeId as KeyframeId };
};

interface TimelineSession {
  playing: boolean;
  /** Selected keyframes as `trackId:keyframeId`. */
  selectedKeys: ReadonlySet<string>;
  /** Rows (objects, parts, bones) whose property rows are shown, by row key. */
  expanded: ReadonlySet<string>;
  selectKeys: (keys: Iterable<string>) => void;
  toggleExpanded: (rowKey: string, open?: boolean) => void;
}

export const useTimelineSession = create<TimelineSession>()((set, get) => ({
  playing: false,
  selectedKeys: new Set(),
  expanded: new Set(),
  selectKeys: (keys) => {
    set({ selectedKeys: new Set(keys) });
  },
  toggleExpanded: (rowKey, open) => {
    const next = new Set(get().expanded);
    const shouldOpen = open ?? !next.has(rowKey);
    if (shouldOpen) next.add(rowKey);
    else next.delete(rowKey);
    set({ expanded: next });
  },
}));
