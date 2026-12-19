/**
 * A clip's waveform: the loudest sample of each pixel column of the trimmed part of the file, drawn
 * mirrored around the middle and scaled by the clip's gain. Built once per file, in the background.
 */
import { useEffect, useRef } from "react";
import { requestWaveform, useWaveforms, type Waveform } from "./audioEngine";

/** Widest canvas drawn; wider clips stretch it (the zoom is then far past the waveform's detail). */
const MAX_CANVAS = 4096;

export function drawWaveform(
  ctx: CanvasRenderingContext2D,
  waveform: Waveform,
  opts: { inSec: number; outSec: number; width: number; height: number; gain: number; color: string },
): void {
  const { inSec, outSec, width, height, gain } = opts;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = opts.color;
  const mid = height / 2;
  const perPx = (outSec - inSec) / width;
  for (let x = 0; x < width; x++) {
    const from = Math.floor((inSec + x * perPx) * waveform.rate);
    const to = Math.max(from + 1, Math.floor((inSec + (x + 1) * perPx) * waveform.rate));
    let peak = 0;
    for (let i = from; i < to && i < waveform.peaks.length; i++)
      peak = Math.max(peak, waveform.peaks[i] ?? 0);
    const h = Math.max(0.5, Math.min(1, peak * gain) * mid);
    ctx.fillRect(x, mid - h, 1, h * 2);
  }
}

export function AudioWaveform(props: {
  file: string;
  inSec: number;
  outSec: number;
  width: number;
  height: number;
  gain: number;
}) {
  const { file, inSec, outSec, width, height, gain } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const state = useWaveforms((s) => s.files[file]);

  useEffect(() => {
    requestWaveform(file);
  }, [file]);

  const columns = Math.max(1, Math.min(MAX_CANVAS, Math.round(width)));
  useEffect(() => {
    const el = canvas.current;
    if (!el || state?.status !== "ready") return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    el.width = Math.round(columns * dpr);
    el.height = Math.round(height * dpr);
    const ctx = el.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const color = getComputedStyle(el).color || "#6d32f0";
    drawWaveform(ctx, state.waveform, { inSec, outSec, width: columns, height, gain, color });
  }, [state, inSec, outSec, columns, height, gain]);

  return (
    <canvas
      ref={canvas}
      className={`tl-audio-wave${state?.status === "loading" ? " is-loading" : ""}`}
      style={{ width, height }}
      data-wave={state?.status ?? "loading"}
      aria-hidden
    />
  );
}
