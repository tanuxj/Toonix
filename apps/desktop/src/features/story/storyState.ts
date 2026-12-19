/**
 * The story playhead. When the story is not playing, it is simply where the active scene starts plus
 * the scene's playhead, so the story strip, preview, Animation timeline and status bar always agree.
 * While playing it runs on its own clock across scenes; pausing moves the active scene and playhead to
 * where it stopped.
 */
import {
  storyMomentAt,
  storyStartOf,
  storyTimeline,
  type ProjectDocument,
  type SceneId,
  type ScriptBlockId,
} from "@toonix/core";
import { create } from "zustand";
import { requireEditor, useSession } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { pause as pauseScene, playbackFrame } from "../timeline/playback";
import { useWorkspace } from "../../app/workspaces";
import { toast } from "../../ui/overlays";

interface StoryView {
  playing: boolean;
  /** Story frame while playing. */
  playFrame: number;
  /** The script line selected in the Story workspace. */
  selectedLine: ScriptBlockId | null;
  selectLine: (id: ScriptBlockId | null) => void;
}

export const useStoryView = create<StoryView>()((set) => ({
  playing: false,
  playFrame: 0,
  selectedLine: null,
  selectLine: (id) => {
    set({ selectedLine: id });
  },
}));

function doc(): ProjectDocument | null {
  return useSession.getState().project?.editor.document ?? null;
}

/** The story frame shown now. */
export function storyFrameNow(d: Pick<ProjectDocument, "scenes" | "sceneOrder"> | null = doc()): number {
  const view = useStoryView.getState();
  if (view.playing) return view.playFrame;
  const { activeSceneId, frame } = useStudio.getState();
  if (!d || !activeSceneId) return 0;
  return (storyStartOf(storyTimeline(d), activeSceneId) ?? 0) + frame;
}

/** Moves the story playhead: to a scene and frame in it, so every view follows. */
export function seekStory(storyFrame: number): void {
  const d = doc();
  if (!d) return;
  const timeline = storyTimeline(d);
  if (useStoryView.getState().playing) {
    startFrame = Math.max(0, Math.min(timeline.totalFrames - 1, Math.round(storyFrame)));
    startTime = performance.now();
    useStoryView.setState({ playFrame: startFrame });
    return;
  }
  const moment = storyMomentAt(timeline, storyFrame);
  if (!moment) return;
  const studio = useStudio.getState();
  studio.setActiveScene(moment.sceneId);
  useStudio.getState().setFrame(moment.frame);
}

let raf = 0;
let startTime = 0;
let startFrame = 0;

function tick(now: number): void {
  const d = doc();
  if (!d) {
    pauseStory();
    return;
  }
  const timeline = storyTimeline(d);
  const frame = playbackFrame(startFrame, now - startTime, d.settings.fps, timeline.totalFrames, false);
  if (frame === null) {
    useStoryView.setState({ playFrame: timeline.totalFrames - 1 });
    pauseStory();
    return;
  }
  if (frame !== useStoryView.getState().playFrame) useStoryView.setState({ playFrame: frame });
  raf = requestAnimationFrame(tick);
}

export function playStory(): void {
  const d = doc();
  if (!d || useStoryView.getState().playing) return;
  pauseScene();
  const timeline = storyTimeline(d);
  let from = storyFrameNow(d);
  if (from >= timeline.totalFrames - 1) from = 0;
  startFrame = from;
  startTime = performance.now();
  useStoryView.setState({ playing: true, playFrame: from });
  raf = requestAnimationFrame(tick);
}

/** Stops story playback, leaving the active scene and playhead where it stopped. */
export function pauseStory(): void {
  if (!useStoryView.getState().playing) return;
  cancelAnimationFrame(raf);
  const at = useStoryView.getState().playFrame;
  useStoryView.setState({ playing: false });
  seekStory(at);
}

export function toggleStoryPlayback(): void {
  if (useStoryView.getState().playing) pauseStory();
  else playStory();
}

/**
 * Opens a script line's scene in the Animation workspace, at the start of the line's spoken audio when
 * it has one.
 */
export function goToLine(blockId: ScriptBlockId): void {
  const d = requireEditor().document;
  const block = d.script.blocks.find((b) => b.id === blockId);
  if (!block) return;
  if (!block.sceneId || !d.scenes[block.sceneId]) {
    toast(
      "info",
      "This line is not linked to a scene yet.",
      "Link its heading to a scene, or make scenes from the headings.",
    );
    return;
  }
  openScene(block.sceneId, audioStartOf(d, block.sceneId, blockId));
}

function audioStartOf(d: ProjectDocument, sceneId: SceneId, blockId: ScriptBlockId): number {
  const scene = d.scenes[sceneId];
  for (const track of Object.values(scene?.audioTracks ?? {})) {
    for (const clip of Object.values(track.clips)) if (clip.scriptBlockId === blockId) return clip.startFrame;
  }
  return 0;
}

export function openScene(sceneId: SceneId, frame = 0): void {
  pauseStory();
  useStudio.getState().setActiveScene(sceneId);
  useStudio.getState().setFrame(frame);
  useWorkspace.getState().setCurrent("animation");
}
