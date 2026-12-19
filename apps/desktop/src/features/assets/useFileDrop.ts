/**
 * Files dragged from the OS onto the window: while dragging, an overlay says what will happen; on drop
 * the files are imported, and images dropped on the canvas are also placed there.
 */
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffect } from "react";
import { create } from "zustand";
import { importAssetFiles } from "../../app/assetActions";
import { isDesktop } from "../../platform/backend";
import { useSession } from "../../stores/session";
import { spaceIdOf, useStudio } from "../../stores/studio";
import { addAudioClips } from "../audio/audioActions";
import { canvasPointAt, timelineDropAt } from "./assetDrag";

interface FileDropState {
  active: boolean;
  count: number;
  overCanvas: boolean;
}

export const useFileDropState = create<FileDropState>()(() => ({
  active: false,
  count: 0,
  overCanvas: false,
}));

/** Physical webview pixels (what Tauri reports) to CSS pixels. */
function toCss(position: { x: number; y: number }) {
  const ratio = window.devicePixelRatio || 1;
  return { x: position.x / ratio, y: position.y / ratio };
}

export async function handleFileDrop(paths: string[], clientX: number, clientY: number): Promise<void> {
  const project = useSession.getState().project;
  if (!project || paths.length === 0) return;
  // Dropped on the timeline: import, then put the sounds there.
  const slot = timelineDropAt(clientX, clientY);
  if (slot) {
    const ids = await importAssetFiles(paths);
    const doc = useSession.getState().project?.editor.document;
    const audio = ids.filter((id) => doc?.assets[id]?.kind === "audio");
    if (audio.length > 0 && doc?.scenes[slot.sceneId])
      addAudioClips(slot.sceneId, audio, slot.frame, slot.trackId ?? undefined);
    return;
  }
  const at = canvasPointAt(clientX, clientY);
  const sceneId = spaceIdOf(useStudio.getState());
  if (at && sceneId) {
    await importAssetFiles(paths, { place: { sceneId, ...at } });
  } else {
    await importAssetFiles(paths);
  }
}

export function useFileDrop(): void {
  useEffect(() => {
    if (!isDesktop()) return undefined;
    let unlisten: (() => void) | null = null;
    let disposed = false;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        const hasProject = useSession.getState().project !== null;
        if (payload.type === "leave" || !hasProject) {
          useFileDropState.setState({ active: false, overCanvas: false });
          return;
        }
        const { x, y } = toCss(payload.position);
        if (payload.type === "enter") {
          useFileDropState.setState({
            active: true,
            count: payload.paths.length,
            overCanvas: canvasPointAt(x, y) !== null,
          });
        } else if (payload.type === "over") {
          useFileDropState.setState({ active: true, overCanvas: canvasPointAt(x, y) !== null });
        } else {
          useFileDropState.setState({ active: false, overCanvas: false });
          void handleFileDrop(payload.paths, x, y);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((error: unknown) => {
        console.warn("File drop is unavailable:", error);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
