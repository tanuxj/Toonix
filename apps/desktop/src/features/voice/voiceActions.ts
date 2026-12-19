/**
 * Voices in the window: the saved-key status, the provider's voice list, sample playback, and
 * generating a script line's speech. The API key never reaches this code: the backend reads it from the
 * OS credential store and makes the request. A generated line becomes an audio asset (with what made
 * it) and goes on the line's scene timeline, in one undo step.
 */
import {
  type AssetId,
  type ExecuteOptions,
  type CharacterId,
  type ProjectDocument,
  type ScriptBlock,
  type ScriptBlockId,
  type VoiceAssignment,
} from "@toonix/core";
import { create } from "zustand";
import { useDialogs } from "../../app/dialogs";
import {
  backend,
  BackendError,
  errorMessage,
  projectFileUrl,
  type VoiceInfo,
  type VoiceKeyStatus,
} from "../../platform/backend";
import { useAssetFiles } from "../../stores/assets";
import { useSession } from "../../stores/session";
import { toast } from "../../ui/overlays";
import { decodeAudio, requestWaveform } from "../audio/audioEngine";

export const PROVIDER = "elevenlabs";

/** Models offered for speech, best quality first. */
export const SPEECH_MODELS: { id: string; label: string; hint: string }[] = [
  { id: "eleven_multilingual_v2", label: "Multilingual v2", hint: "Most natural, 29 languages" },
  { id: "eleven_turbo_v2_5", label: "Turbo v2.5", hint: "Faster, half the credits" },
  { id: "eleven_flash_v2_5", label: "Flash v2.5", hint: "Fastest, half the credits" },
];

/** Who speaks for a line: "narrator", or the character playing its speaker. */
export type VoiceTarget = "narrator" | CharacterId;

// ---------------------------------------------------------------------------------------------- Key

interface KeyState {
  /** null until asked. */
  status: VoiceKeyStatus | null;
  /** The backend could not answer (outside the desktop window, or no credential store). */
  error: string | null;
}

export const useVoiceKey = create<KeyState>()(() => ({ status: null, error: null }));

export async function refreshKeyStatus(): Promise<VoiceKeyStatus | null> {
  try {
    const status = await backend.voiceKeyStatus(PROVIDER);
    useVoiceKey.setState({ status, error: null });
    return status;
  } catch (error) {
    useVoiceKey.setState({ status: null, error: errorMessage(error) });
    return null;
  }
}

export async function saveKey(key: string): Promise<boolean> {
  try {
    const status = await backend.voiceKeySet(PROVIDER, key);
    useVoiceKey.setState({ status, error: null });
    // A different key may see different voices.
    useVoiceLibrary.setState({ voices: null, status: "idle", error: null });
    return true;
  } catch (error) {
    toast("error", "Could not save the key", errorMessage(error));
    return false;
  }
}

export async function clearKey(): Promise<boolean> {
  try {
    await backend.voiceKeyClear(PROVIDER);
    useVoiceKey.setState({ status: { configured: false, hint: null }, error: null });
    useVoiceLibrary.setState({ voices: null, status: "idle", error: null });
    return true;
  } catch (error) {
    toast("error", "Could not remove the key", errorMessage(error));
    return false;
  }
}

export function openVoiceSettings(): void {
  useDialogs.getState().show("voiceSettings");
}

/** Shows a provider error, with a way to the key settings when the key is the problem. */
export function reportVoiceError(title: string, error: unknown): void {
  const message = errorMessage(error);
  if (error instanceof BackendError && error.code === "auth") {
    toast("error", title, `${message} Open Settings → Voices to check the key.`);
  } else {
    toast("error", title, message);
  }
}

// ------------------------------------------------------------------------------------------- Voices

interface LibraryState {
  voices: VoiceInfo[] | null;
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
}

export const useVoiceLibrary = create<LibraryState>()(() => ({ voices: null, status: "idle", error: null }));

export async function loadVoices(force = false): Promise<void> {
  const state = useVoiceLibrary.getState();
  if (state.status === "loading" || (state.status === "ready" && !force)) return;
  useVoiceLibrary.setState({ status: "loading", error: null });
  try {
    const voices = await backend.voiceList(PROVIDER);
    useVoiceLibrary.setState({ voices, status: "ready", error: null });
  } catch (error) {
    useVoiceLibrary.setState({ status: "error", error: errorMessage(error) });
  }
}

// ----------------------------------------------------------------------------------------- Samples

/** Plays a short sound from a URL. Replaced in tests, where the window cannot play media. */
export type SamplePlayer = (url: string, onEnd: () => void) => () => void;

const htmlPlayer: SamplePlayer = (url, onEnd) => {
  const audio = new Audio(url);
  audio.onended = onEnd;
  audio.onerror = onEnd;
  audio.play().catch(onEnd);
  return () => {
    audio.pause();
    audio.removeAttribute("src");
  };
};

let player: SamplePlayer = htmlPlayer;
let stopCurrent: (() => void) | null = null;

export function setSamplePlayer(next: SamplePlayer | null): void {
  player = next ?? htmlPlayer;
}

/** The voice sample or take playing now ("voice:<id>" or "asset:<id>"), for the play buttons. */
export const useSample = create<{ playing: string | null }>()(() => ({ playing: null }));

export function stopSample(): void {
  stopCurrent?.();
  stopCurrent = null;
  if (useSample.getState().playing !== null) useSample.setState({ playing: null });
}

function play(key: string, url: string, cleanup?: () => void): void {
  stopSample();
  useSample.setState({ playing: key });
  const stop = player(url, () => {
    cleanup?.();
    if (useSample.getState().playing === key) {
      stopCurrent = null;
      useSample.setState({ playing: null });
    }
  });
  stopCurrent = () => {
    stop();
    cleanup?.();
  };
}

/** Plays a voice's public sample (downloaded by the backend; no key is involved). */
export async function previewVoice(voice: VoiceInfo): Promise<void> {
  if (!voice.previewUrl) return;
  const key = `voice:${voice.id}`;
  if (useSample.getState().playing === key) {
    stopSample();
    return;
  }
  stopSample();
  useSample.setState({ playing: key });
  try {
    const bytes = await backend.voicePreview(voice.previewUrl);
    if (useSample.getState().playing !== key) return;
    const url = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
    play(key, url, () => {
      URL.revokeObjectURL(url);
    });
  } catch (error) {
    if (useSample.getState().playing === key) useSample.setState({ playing: null });
    toast("error", `Could not play the ${voice.name} sample`, errorMessage(error));
  }
}

/** Plays an audio asset from the project (a take of a line). */
export function playAsset(assetId: AssetId, file: string): void {
  const key = `asset:${assetId}`;
  if (useSample.getState().playing === key) {
    stopSample();
    return;
  }
  const url = projectFileUrl(file);
  if (url !== null) play(key, url);
}

// -------------------------------------------------------------------------------------------- Lines

/** Who speaks a line, if it is spoken: the narrator, or the character cast as its speaker. */
export function speakerOf(block: ScriptBlock): VoiceTarget | null {
  if (block.kind === "narration") return "narrator";
  if (block.kind === "dialogue") return block.characterId;
  return null;
}

export function voiceFor(doc: ProjectDocument, target: VoiceTarget | null): VoiceAssignment | null {
  if (target === null) return null;
  if (target === "narrator") return doc.narratorVoice;
  return doc.characters[target]?.voice ?? null;
}

/** Why a line cannot be voiced yet, or null when it can. */
export function cannotVoice(doc: ProjectDocument, block: ScriptBlock): string | null {
  if (block.kind !== "dialogue" && block.kind !== "narration")
    return "Only dialogue and narration are spoken.";
  if (!block.text.trim()) return "The line has no text.";
  if (block.text.trim().length > 5000) return "A line can be up to 5000 characters to generate.";
  const target = speakerOf(block);
  if (target === null) return `Cast a character as ${block.speaker || "the speaker"} first (Cast, above).`;
  if (!voiceFor(doc, target)) {
    return target === "narrator"
      ? "Choose a voice for the narrator first (Cast, above)."
      : `Choose a voice for ${doc.characters[target]?.name ?? "the character"} first (Cast, above).`;
  }
  if (!block.sceneId || !doc.scenes[block.sceneId])
    return "This line is not in a scene yet. Make scenes from the script first.";
  return null;
}

/** The generated takes of a line, newest first. */
export function takesOf(assets: ProjectDocument["assets"], blockId: ScriptBlockId) {
  return Object.values(assets)
    .filter((a) => a.kind === "audio" && a.generated?.scriptBlockId === blockId)
    .sort((a, b) => (b.generated?.createdAt ?? "").localeCompare(a.generated?.createdAt ?? ""));
}

/** The audio asset on the timeline for a line, if any. */
export function currentTakeOf(doc: ProjectDocument, block: ScriptBlock): AssetId | null {
  const scene = block.sceneId ? doc.scenes[block.sceneId] : undefined;
  if (!scene) return null;
  for (const id of scene.audioTrackOrder)
    for (const clip of Object.values(scene.audioTracks[id]?.clips ?? {}))
      if (clip.scriptBlockId === block.id) return clip.assetId;
  return null;
}

interface GenerationState {
  /** Lines being generated now. */
  busy: Record<string, true>;
  /** "Voice all lines" progress. */
  batch: { done: number; total: number; failed: number; cancelled: boolean } | null;
}

export const useVoiceGeneration = create<GenerationState>()(() => ({ busy: {}, batch: null }));

function setBusy(blockId: ScriptBlockId, on: boolean) {
  useVoiceGeneration.setState((s) => {
    const busy = { ...s.busy };
    if (on) busy[blockId] = true;
    else delete busy[blockId];
    return { busy };
  });
}

function takeName(doc: ProjectDocument, block: ScriptBlock): string {
  const who =
    block.kind === "narration"
      ? "Narrator"
      : ((block.characterId ? doc.characters[block.characterId]?.name : undefined) ?? block.speaker);
  const text = block.text.trim().replace(/\s+/g, " ");
  const short = text.length > 48 ? `${text.slice(0, 47)}…` : text;
  return `${who} — ${short}`.slice(0, 120);
}

/**
 * Generates a line's speech, adds it to the library (folder "Voices") and puts it on the line's scene
 * timeline in one undo step. Throws the backend's error so batch generation can decide to stop.
 * `options` lets the assistant fold the take into its own undo step.
 */
export async function generateLine(
  blockId: ScriptBlockId,
  options: ExecuteOptions = {},
): Promise<AssetId | null> {
  const project = useSession.getState().project;
  if (!project) return null;
  const { editor, path } = project;
  const doc = editor.document;
  const block = doc.script.blocks.find((b) => b.id === blockId);
  if (!block) return null;
  const problem = cannotVoice(doc, block);
  if (problem) throw new BackendError("invalid_input", problem);
  const voice = voiceFor(doc, speakerOf(block));
  if (!voice) return null;
  const text = block.text.trim();
  const settings = { ...voice.settings };
  setBusy(blockId, true);
  try {
    const file = await backend.voiceGenerate(path, PROVIDER, {
      voiceId: voice.voiceId,
      text,
      ...settings,
      name: takeName(doc, block),
    });
    let duration: number | null = null;
    try {
      duration = (await decodeAudio(file.file)).duration;
    } catch {
      duration = null;
    }
    if (duration === null || duration <= 0) {
      throw new BackendError("provider", "The generated audio could not be read.");
    }
    // The project may have been closed while the line was generating.
    if (useSession.getState().project?.editor !== editor) return null;
    const result = editor.transaction(
      "Voice line",
      (tx) => {
        const added = tx.execute("asset.add", {
          assets: [
            {
              kind: "audio",
              name: takeName(editor.document, block),
              file: file.file,
              mime: file.mime,
              bytes: file.bytes,
              sha256: file.sha256,
              width: null,
              height: null,
              durationSec: duration,
              folder: "Voices",
              generated: {
                provider: PROVIDER,
                voiceId: voice.voiceId,
                voiceName: voice.voiceName,
                text,
                scriptBlockId: blockId,
                settings,
                createdAt: new Date().toISOString(),
              },
            },
          ],
        });
        const assetId = added.assets[0]?.assetId;
        if (!assetId) throw new Error("The take was not added.");
        tx.execute("voice.placeLine", { blockId, assetId });
        return assetId;
      },
      options,
    );
    if (!result.ok) throw new BackendError("internal", result.error.message);
    requestWaveform(file.file);
    void useAssetFiles.getState().check(path, editor.document);
    return result.value;
  } finally {
    setBusy(blockId, false);
  }
}

/** Generates one line, reporting the outcome. */
export async function voiceLine(blockId: ScriptBlockId): Promise<boolean> {
  if (useVoiceGeneration.getState().busy[blockId]) return false;
  try {
    const assetId = await generateLine(blockId);
    if (assetId) toast("success", "Line voiced", "The take is on the scene timeline.");
    return assetId !== null;
  } catch (error) {
    reportVoiceError("Could not voice the line", error);
    return false;
  }
}

/** Puts an earlier take back on the timeline. */
export function chooseTake(blockId: ScriptBlockId, assetId: AssetId): boolean {
  const editor = useSession.getState().project?.editor;
  if (!editor) return false;
  const result = editor.execute("voice.placeLine", { blockId, assetId });
  if (!result.ok) toast("error", "Could not use that take", result.error.message);
  return result.ok;
}

/** The lines "Voice all lines" would generate: voiceable and without a take on the timeline. */
export function unvoicedLines(doc: ProjectDocument): ScriptBlock[] {
  return doc.script.blocks.filter((b) => cannotVoice(doc, b) === null && currentTakeOf(doc, b) === null);
}

/** Generates every unvoiced line in order. Stops on a key or quota problem, or when cancelled. */
export async function voiceAllLines(): Promise<void> {
  const editor = useSession.getState().project?.editor;
  if (!editor || useVoiceGeneration.getState().batch) return;
  const lines = unvoicedLines(editor.document);
  if (lines.length === 0) {
    toast("info", "Every line that can be voiced already has a take");
    return;
  }
  useVoiceGeneration.setState({ batch: { done: 0, total: lines.length, failed: 0, cancelled: false } });
  let done = 0;
  let failed = 0;
  let firstError: string | null = null;
  try {
    for (const line of lines) {
      if (useVoiceGeneration.getState().batch?.cancelled) break;
      try {
        if (await generateLine(line.id)) done++;
        else failed++;
      } catch (error) {
        failed++;
        firstError ??= errorMessage(error);
        if (error instanceof BackendError && ["auth", "rate_limited", "network"].includes(error.code)) {
          reportVoiceError("Voicing stopped", error);
          firstError = null;
          break;
        }
      }
      useVoiceGeneration.setState((s) => (s.batch ? { batch: { ...s.batch, done, failed } } : s));
    }
  } finally {
    const cancelled = useVoiceGeneration.getState().batch?.cancelled ?? false;
    useVoiceGeneration.setState({ batch: null });
    if (done > 0)
      toast(
        "success",
        done === 1 ? "Voiced 1 line" : `Voiced ${String(done)} lines`,
        cancelled ? "Stopped before the rest." : undefined,
      );
    if (firstError)
      toast("error", `${String(failed)} ${failed === 1 ? "line" : "lines"} could not be voiced`, firstError);
  }
}

export function cancelVoiceAll(): void {
  useVoiceGeneration.setState((s) => (s.batch ? { batch: { ...s.batch, cancelled: true } } : s));
}
