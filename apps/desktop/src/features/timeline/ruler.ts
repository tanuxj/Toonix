/** Space before frame 0 and after the last frame, so the playhead knob and end labels are not clipped. */
export const INSET_START = 14;
export const INSET_END = 28;
const LABEL_STEPS_SECONDS = [1, 2, 5, 10, 15, 30, 60, 120, 300];

export interface RulerTick {
  frame: number;
  major: boolean;
  label?: string;
}

/**
 * Ruler ticks for a scene: labelled majors at a readable interval, minors in between. Zoomed in far
 * enough, majors fall on frames (labelled with the frame number) instead of whole seconds.
 */
export function rulerTicks(durationFrames: number, fps: number, pxPerFrame: number): RulerTick[] {
  const ticks: RulerTick[] = [];
  if (pxPerFrame <= 0) return ticks;
  // Zoomed in: label frames every 1/2/5/10 frames when a second is wider than ~4 labels.
  const frameSteps = [1, 2, 5, 10].filter((f) => f < fps);
  const frameMajor = fps * pxPerFrame >= 256 ? frameSteps.find((f) => f * pxPerFrame >= 48) : undefined;
  if (frameMajor !== undefined) {
    for (let frame = 0; frame <= durationFrames; frame += 1) {
      const seconds = frame % fps === 0;
      if (seconds || frame % frameMajor === 0) {
        ticks.push({ frame, major: true, label: seconds ? `${String(frame / fps)}s` : String(frame) });
      } else if (pxPerFrame >= 6) ticks.push({ frame, major: false });
    }
    return ticks;
  }
  const majorSeconds = LABEL_STEPS_SECONDS.find((s) => s * fps * pxPerFrame >= 64) ?? 600;
  const majorFrames = majorSeconds * fps;
  const minorCandidates = [1, 2, Math.round(fps / 4), Math.round(fps / 2), fps, majorFrames / 2, majorFrames];
  const minorFrames = minorCandidates.find((f) => f >= 1 && f * pxPerFrame >= 8) ?? majorFrames;
  for (let frame = 0; frame <= durationFrames; frame += minorFrames) {
    const major = frame % majorFrames === 0;
    ticks.push(major ? { frame, major, label: `${String(frame / fps)}s` } : { frame, major });
  }
  return ticks;
}
