/**
 * Audio editing from the UI: put files on the timeline, split, duplicate, delete, fades, and the
 * selection of audio clips (which takes over the inspector, like a selected object).
 */
import {
  clipEndFrame,
  findAudioClip,
  guessAudioRole,
  type AssetId,
  type AudioClipId,
  type AudioTrackId,
  type SceneId,
} from "@toonix/core";
import { create } from "zustand";
import { requireEditor, useSession } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { toast } from "../../ui/overlays";

interface AudioSelection {
  sceneId: SceneId | null;
  clipIds: AudioClipId[];
  select: (sceneId: SceneId, clipIds: AudioClipId[]) => void;
  clear: () => void;
}

export const useAudioSelection = create<AudioSelection>()((set) => ({
  sceneId: null,
  clipIds: [],
  select: (sceneId, clipIds) => {
    set({ sceneId, clipIds });
    // Selecting audio deselects objects, so the inspector shows the clip.
    if (clipIds.length > 0 && useStudio.getState().selectedNodeIds.length > 0)
      useStudio.getState().select([]);
  },
  clear: () => {
    set({ sceneId: null, clipIds: [] });
  },
}));

// Selecting an object, changing scene or closing the project drops the audio selection.
useStudio.subscribe((s, p) => {
  const audio = useAudioSelection.getState();
  if (audio.clipIds.length === 0) return;
  if (
    (s.selectedNodeIds.length > 0 && s.selectedNodeIds !== p.selectedNodeIds) ||
    s.activeSceneId !== audio.sceneId
  )
    audio.clear();
});
useSession.subscribe((s, p) => {
  if (s.project !== p.project) useAudioSelection.getState().clear();
});

/** The selected clips that still exist. */
export function liveAudioSelection(): { sceneId: SceneId; clipIds: AudioClipId[] } | null {
  const { sceneId, clipIds } = useAudioSelection.getState();
  const scene = sceneId ? useSession.getState().project?.editor.document.scenes[sceneId] : undefined;
  if (!scene || !sceneId) return null;
  const live = clipIds.filter((id) => findAudioClip(scene, id));
  return live.length > 0 ? { sceneId, clipIds: live } : null;
}

function report(result: { ok: true } | { ok: false; error: { message: string } }, title: string): boolean {
  if (!result.ok) toast("error", title, result.error.message);
  return result.ok;
}

/**
 * Puts audio files on a scene's timeline at a frame: on the given track, or each on a track of the kind
 * its name suggests. One undo step; the new clips are selected.
 */
export function addAudioClips(
  sceneId: SceneId,
  assetIds: readonly AssetId[],
  startFrame: number,
  trackId?: AudioTrackId,
): AudioClipId[] {
  const editor = requireEditor();
  const doc = editor.document;
  const audio = assetIds.flatMap((id) => {
    const a = doc.assets[id];
    return a?.kind === "audio" ? [a] : [];
  });
  if (audio.length === 0) {
    toast("info", "Only audio goes on the timeline", "Drop images and drawings onto the canvas instead.");
    return [];
  }
  const fps = doc.settings.fps;
  const result = editor.transaction(audio.length === 1 ? "Add audio" : "Add audio clips", (tx) => {
    let at = Math.max(0, Math.round(startFrame));
    return audio.map((asset) => {
      const made = tx.execute("audio.addClip", {
        sceneId,
        assetId: asset.id,
        startFrame: at,
        ...(trackId ? { trackId } : { role: guessAudioRole(asset.name, asset.durationSec) }),
      });
      // Several files on one track follow each other.
      if (trackId) at += Math.max(1, Math.round((asset.durationSec ?? 0) * fps));
      return made.clipId;
    });
  });
  if (!report(result, "Could not add the audio")) return [];
  if (!result.ok) return [];
  useAudioSelection.getState().select(sceneId, result.value);
  return result.value;
}

export function splitAudioAt(sceneId: SceneId, clipIds: readonly AudioClipId[], frame: number): void {
  const editor = requireEditor();
  const scene = editor.document.scenes[sceneId];
  if (!scene) return;
  const fps = editor.document.settings.fps;
  const under = clipIds.filter((id) => {
    const found = findAudioClip(scene, id);
    return found && frame > found.clip.startFrame && frame < clipEndFrame(found.clip, fps);
  });
  if (under.length === 0) {
    toast("info", "Move the playhead over the clip to split it.");
    return;
  }
  const result = editor.transaction("Split audio", (tx) =>
    under.map((clipId) => tx.execute("audio.splitClip", { sceneId, clipId, frame }).clipId),
  );
  if (report(result, "Could not split the clip") && result.ok)
    useAudioSelection.getState().select(sceneId, result.value);
}

export function duplicateAudio(sceneId: SceneId, clipIds: readonly AudioClipId[]): void {
  const editor = requireEditor();
  const result = editor.transaction("Duplicate audio", (tx) =>
    clipIds.map((clipId) => tx.execute("audio.duplicateClip", { sceneId, clipId }).clipId),
  );
  if (report(result, "Could not duplicate the clip") && result.ok)
    useAudioSelection.getState().select(sceneId, result.value);
}

export function deleteAudio(sceneId: SceneId, clipIds: readonly AudioClipId[]): void {
  if (clipIds.length === 0) return;
  const result = requireEditor().execute("audio.deleteClips", { sceneId, clipIds: [...clipIds] });
  if (report(result, "Could not delete the clip")) useAudioSelection.getState().clear();
}

export function setFades(
  sceneId: SceneId,
  clipIds: readonly AudioClipId[],
  fades: { fadeInSec?: number; fadeOutSec?: number },
): void {
  const editor = requireEditor();
  const result = editor.transaction("Change fades", (tx) => {
    for (const clipId of clipIds) tx.execute("audio.updateClip", { sceneId, clipId, ...fades });
  });
  report(result, "Could not change the fades");
}

export function updateTrack(
  sceneId: SceneId,
  trackId: AudioTrackId,
  change: {
    name?: string;
    volume?: number;
    muted?: boolean;
    solo?: boolean;
    role?: ReturnType<typeof guessAudioRole>;
  },
): void {
  report(
    requireEditor().execute("audio.updateTrack", { sceneId, trackId, ...change }),
    "Could not change the track",
  );
}
