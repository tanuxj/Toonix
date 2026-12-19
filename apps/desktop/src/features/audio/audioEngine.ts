/**
 * Sound in the window: decodes the project's audio files once (Web Audio decodes every format Toonix
 * imports), keeps a waveform summary of each for drawing, and plays lists of cues worked out by
 * `@toonix/core` (`sceneAudioCues`, `storyAudioCues`), so what is heard is exactly what export will mix.
 *
 * Where Web Audio is missing (tests), files decode through an injectable decoder and playback only
 * records its cues, so the timing can still be checked.
 */
import { fadeGainAt, type AudioCue } from "@toonix/core";
import { create } from "zustand";
import { projectFileUrl } from "../../platform/backend";

/** The parts of an AudioBuffer Toonix reads. */
export interface DecodedAudio {
  duration: number;
  sampleRate: number;
  numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

/** A waveform summary: the loudest sample in each slice of `1 / rate` seconds, 0–1. */
export interface Waveform {
  peaks: Float32Array;
  rate: number;
  duration: number;
}

export const PEAKS_PER_SECOND = 200;

type Decoder = (file: string) => Promise<DecodedAudio>;

let context: AudioContext | null = null;
let master: GainNode | null = null;

function audioContext(): AudioContext | null {
  if (typeof AudioContext === "undefined") return null;
  if (!context) {
    context = new AudioContext({ latencyHint: "interactive" });
    master = context.createGain();
    master.connect(context.destination);
  }
  return context;
}

async function decodeWithWebAudio(file: string): Promise<DecodedAudio> {
  const ctx = audioContext();
  if (!ctx) throw new Error("Audio playback is not available in this window.");
  const url = projectFileUrl(file);
  if (url === null) throw new Error("No project is open.");
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The file could not be read (${String(response.status)}).`);
  return ctx.decodeAudioData(await response.arrayBuffer());
}

let decoder: Decoder = decodeWithWebAudio;
const decoded = new Map<string, Promise<DecodedAudio>>();

/** Tests replace the decoder; pass null to restore Web Audio. */
export function setAudioDecoder(next: Decoder | null): void {
  decoder = next ?? decodeWithWebAudio;
  forgetAudio();
}

/** Decodes a project file once; later calls share the result. */
export function decodeAudio(file: string): Promise<DecodedAudio> {
  let pending = decoded.get(file);
  if (!pending) {
    pending = decoder(file);
    decoded.set(file, pending);
    // A failed decode can be retried (for example after the file is relinked).
    pending.catch(() => {
      if (decoded.get(file) === pending) decoded.delete(file);
    });
  }
  return pending;
}

export function summarize(audio: DecodedAudio, rate = PEAKS_PER_SECOND): Waveform {
  const count = Math.max(1, Math.ceil(audio.duration * rate));
  const peaks = new Float32Array(count);
  const per = audio.sampleRate / rate;
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const data = audio.getChannelData(c);
    for (let i = 0; i < count; i++) {
      const start = Math.floor(i * per);
      const end = Math.min(data.length, Math.floor((i + 1) * per));
      let peak = peaks[i] ?? 0;
      for (let s = start; s < end; s++) {
        const v = Math.abs(data[s] ?? 0);
        if (v > peak) peak = v;
      }
      peaks[i] = Math.min(1, peak);
    }
  }
  return { peaks, rate, duration: audio.duration };
}

type WaveState = { status: "loading" } | { status: "ready"; waveform: Waveform } | { status: "failed" };

export const useWaveforms = create<{ files: Record<string, WaveState> }>()(() => ({ files: {} }));

/** Starts building a file's waveform if it is not known yet. */
export function requestWaveform(file: string): void {
  if (useWaveforms.getState().files[file]) return;
  const set = (state: WaveState) => {
    useWaveforms.setState((s) => ({ files: { ...s.files, [file]: state } }));
  };
  set({ status: "loading" });
  decodeAudio(file).then(
    (audio) => {
      set({ status: "ready", waveform: summarize(audio) });
    },
    (error: unknown) => {
      console.warn(`Could not read ${file} for its waveform:`, error);
      set({ status: "failed" });
    },
  );
}

/** Drops decoded audio and waveforms (a project closed, or files relinked). */
export function forgetAudio(): void {
  stopAudio();
  decoded.clear();
  useWaveforms.setState({ files: {} });
}

// ------------------------------------------------------------------------------------------ Playback

interface Playing {
  source: AudioBufferSourceNode;
  gain: GainNode;
}

/** What is playing now (cues as scheduled), for the UI and tests. */
export const useAudioPlayback = create<{ cues: AudioCue[]; startedAt: number | null }>()(() => ({
  cues: [],
  startedAt: null,
}));

let voices: Playing[] = [];
let generation = 0;

/** Starts a list of cues now (`when` is seconds from now). Replaces whatever was playing. */
export function playCues(cues: AudioCue[]): void {
  stopAudio();
  const run = ++generation;
  useAudioPlayback.setState({ cues, startedAt: performance.now() });
  const ctx = audioContext();
  if (!ctx || !master) return;
  if (ctx.state === "suspended") void ctx.resume();
  const t0 = ctx.currentTime;
  for (const cue of cues) {
    decodeAudio(cue.file).then(
      (audio) => {
        if (run !== generation || !master) return;
        start(ctx, master, audio as AudioBuffer, cue, t0);
      },
      (error: unknown) => {
        console.warn(`Could not play ${cue.file}:`, error);
      },
    );
  }
}

function start(ctx: AudioContext, out: GainNode, buffer: AudioBuffer, cue: AudioCue, t0: number): void {
  // A file that took long to decode joins late, at the right point.
  const late = Math.max(0, ctx.currentTime - (t0 + cue.when));
  if (late >= cue.duration) return;
  const at = t0 + cue.when + late;
  const into = cue.into + late;
  const duration = cue.duration - late;
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const gain = ctx.createGain();
  const clip = { inSec: 0, outSec: cue.length, fadeInSec: cue.fadeInSec, fadeOutSec: cue.fadeOutSec };
  gain.gain.setValueAtTime(cue.gain * fadeGainAt(clip, into), at);
  if (cue.fadeInSec > into) gain.gain.linearRampToValueAtTime(cue.gain, at + (cue.fadeInSec - into));
  const fadeOutStart = cue.length - cue.fadeOutSec;
  if (cue.fadeOutSec > 0) {
    if (fadeOutStart > into) gain.gain.setValueAtTime(cue.gain, at + (fadeOutStart - into));
    gain.gain.linearRampToValueAtTime(0, at + (cue.length - into));
  }
  source.connect(gain);
  gain.connect(out);
  source.start(at, cue.offset + late, duration);
  const voice = { source, gain };
  voices.push(voice);
  source.onended = () => {
    gain.disconnect();
    voices = voices.filter((v) => v !== voice);
  };
}

export function stopAudio(): void {
  generation++;
  for (const v of voices) {
    try {
      v.source.stop();
    } catch {
      /* never started */
    }
    v.gain.disconnect();
  }
  voices = [];
  if (useAudioPlayback.getState().startedAt !== null)
    useAudioPlayback.setState({ cues: [], startedAt: null });
}
