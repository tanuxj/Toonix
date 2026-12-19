/**
 * Real-time playback of the active scene or open clip. The frame comes from the clock (elapsed seconds × fps), not
 * from counting animation frames, so playback keeps the project's frame rate even when the screen
 * refreshes at a different rate or a frame takes long to draw (frames are skipped, never slowed).
 */
import { useSession } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { useRig } from "../rig/rigState";
import { setPlayhead, timelineContext } from "./context";
import { useTimelineSession, useTimelineView } from "./timelineState";

let raf = 0;
let startTime = 0;
let startFrame = 0;
let unsubscribe: (() => void) | null = null;

function current() {
  const project = useSession.getState().project;
  const ctx = timelineContext();
  if (!project || !ctx) return null;
  return { ctx, fps: project.editor.document.settings.fps };
}

/** The frame playback shows `elapsedMs` after starting at `from`, or null once a non-looping run ends. */
export function playbackFrame(
  from: number,
  elapsedMs: number,
  fps: number,
  durationFrames: number,
  loop: boolean,
): number | null {
  const frame = from + Math.floor((elapsedMs / 1000) * fps + 1e-9);
  if (frame < durationFrames) return frame;
  return loop ? frame % durationFrames : null;
}

function tick(now: number): void {
  const live = current();
  if (!live) {
    pause();
    return;
  }
  const { ctx, fps } = live;
  const frame = playbackFrame(
    startFrame,
    now - startTime,
    fps,
    ctx.duration,
    useTimelineView.getState().loop,
  );
  if (frame === null) {
    setPlayhead(ctx.duration - 1, ctx);
    pause();
    return;
  }
  if (frame !== ctx.frame) setPlayhead(frame, ctx);
  raf = requestAnimationFrame(tick);
}

export function play(): void {
  const live = current();
  if (!live || useTimelineSession.getState().playing) return;
  const { ctx } = live;
  let from = ctx.frame;
  if (from >= ctx.duration - 1) from = 0;
  setPlayhead(from, ctx);
  startFrame = from;
  startTime = performance.now();
  useTimelineSession.setState({ playing: true });
  // Changing scene, opening or closing a character, switching clip or mode, or closing the project
  // stops playback.
  const { activeSceneId, editingCharacterId } = useStudio.getState();
  const rig = useRig.getState();
  const clipKey = editingCharacterId ? rig.clipOf[editingCharacterId] : undefined;
  const unsubStudio = useStudio.subscribe((s) => {
    if (s.activeSceneId !== activeSceneId || s.editingCharacterId !== editingCharacterId) pause();
  });
  const unsubRig = useRig.subscribe((s) => {
    if (s.mode !== rig.mode || (editingCharacterId && s.clipOf[editingCharacterId] !== clipKey)) pause();
  });
  const unsubProject = useSession.subscribe((s) => {
    if (!s.project) pause();
  });
  unsubscribe = () => {
    unsubStudio();
    unsubRig();
    unsubProject();
  };
  raf = requestAnimationFrame(tick);
}
export function pause(): void {
  cancelAnimationFrame(raf);
  raf = 0;
  unsubscribe?.();
  unsubscribe = null;
  if (useTimelineSession.getState().playing) useTimelineSession.setState({ playing: false });
}

export function togglePlay(): void {
  if (useTimelineSession.getState().playing) pause();
  else play();
}
