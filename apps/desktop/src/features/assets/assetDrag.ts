/**
 * Dragging assets from the library onto the canvas, with pointer events. (HTML5 drag and drop is off
 * inside the window on Windows because the window takes OS file drops; see useFileDrop.)
 */
import type { AssetId, AudioTrackId, Point, SceneId } from "@toonix/core";
import { activeCanvas } from "../canvas/controller";
import { create } from "zustand";

interface AssetDragState {
  /** Asset or character IDs being dragged. */
  ids: string[];
  label: string;
  active: boolean;
  x: number;
  y: number;
  /** Whether the pointer is over the canvas (the drop target). */
  overCanvas: boolean;
  /** Whether the pointer is over the timeline and the drag can drop there (audio). */
  overTimeline: boolean;
}

/** Where on the timeline a drop lands: a scene, a frame, and the audio track under the pointer. */
export interface TimelineDrop {
  sceneId: SceneId;
  frame: number;
  trackId: AudioTrackId | null;
}

let timelineResolver: ((clientX: number, clientY: number) => TimelineDrop | null) | null = null;

/** The timeline registers how to read a drop point; returns the unregister function. */
export function registerTimelineDrop(
  fn: (clientX: number, clientY: number) => TimelineDrop | null,
): () => void {
  timelineResolver = fn;
  return () => {
    if (timelineResolver === fn) timelineResolver = null;
  };
}

export function timelineDropAt(clientX: number, clientY: number): TimelineDrop | null {
  return timelineResolver?.(clientX, clientY) ?? null;
}

export const useAssetDrag = create<AssetDragState>()(() => ({
  ids: [],
  label: "",
  active: false,
  x: 0,
  y: 0,
  overCanvas: false,
  overTimeline: false,
}));

const THRESHOLD = 4;

/** Scene coordinates under a viewport point when it is over the canvas, otherwise null. */
export function canvasPointAt(clientX: number, clientY: number): Point | null {
  return activeCanvas()?.worldAtClient(clientX, clientY) ?? null;
}

/**
 * Call from a tile's pointerdown. The drag starts once the pointer moves a few pixels; on release over
 * the canvas `onDrop` gets the scene point under the pointer.
 */
export function beginAssetDrag<T extends string = AssetId>(
  event: { clientX: number; clientY: number; button: number },
  ids: T[],
  label: string,
  onDrop: ((at: Point, ids: T[]) => void) | null,
  onTimelineDrop?: (at: TimelineDrop, ids: T[]) => void,
): void {
  if (event.button !== 0 || ids.length === 0) return;
  const startX = event.clientX;
  const startY = event.clientY;
  let started = false;

  const move = (e: PointerEvent) => {
    if (!started && Math.hypot(e.clientX - startX, e.clientY - startY) < THRESHOLD) return;
    started = true;
    useAssetDrag.setState({
      ids,
      label,
      active: true,
      x: e.clientX,
      y: e.clientY,
      overCanvas: onDrop !== null && canvasPointAt(e.clientX, e.clientY) !== null,
      overTimeline: onTimelineDrop !== undefined && timelineDropAt(e.clientX, e.clientY) !== null,
    });
  };
  const end = (e: PointerEvent | null) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("keydown", key, true);
    const wasStarted = started;
    useAssetDrag.setState({ active: false, overCanvas: false, overTimeline: false, ids: [] });
    if (!wasStarted || e === null) return;
    const slot = onTimelineDrop ? timelineDropAt(e.clientX, e.clientY) : null;
    if (slot && onTimelineDrop) {
      onTimelineDrop(slot, ids);
      return;
    }
    const at = onDrop ? canvasPointAt(e.clientX, e.clientY) : null;
    if (at && onDrop) onDrop(at, ids);
  };
  const up = (e: PointerEvent) => {
    end(e);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      end(null);
    }
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("keydown", key, true);
}
