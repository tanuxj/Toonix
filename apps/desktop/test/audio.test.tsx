import type { AssetId, AudioClip, SceneId } from "@toonix/core";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setAudioDecoder, useAudioPlayback, summarize } from "../src/features/audio/audioEngine";
import { useAudioSelection } from "../src/features/audio/audioActions";
import { toggleStoryPlayback } from "../src/features/story/storyState";
import { useTimelineView } from "../src/features/timeline/timelineState";
import { requireEditor } from "../src/stores/session";
import { useStudio } from "../src/stores/studio";
import { createProject, editorDoc, press, useAppHarness } from "./harness";

useAppHarness();

const PPF = 10;

/** A decoded "file": `seconds` long at 1 kHz, loud in its first half and quiet after. */
function fakeAudio(seconds: number) {
  const rate = 1000;
  const data = new Float32Array(seconds * rate);
  for (let i = 0; i < data.length; i++) data[i] = (i < data.length / 2 ? 0.9 : 0.1) * Math.sin(i / 3);
  return { duration: seconds, sampleRate: rate, numberOfChannels: 1, getChannelData: () => data };
}

beforeEach(() => {
  setAudioDecoder((file) => Promise.resolve(fakeAudio(file.includes("music") ? 8 : 2)));
  useTimelineView.getState().set({ pxPerFrame: PPF });
});
afterEach(() => {
  setAudioDecoder(null);
  useTimelineView.getState().set({ pxPerFrame: null });
  useAudioSelection.getState().clear();
});

function addAudioAsset(name: string, seconds: number): AssetId {
  const sha = name
    .replace(/\W/g, "")
    .padEnd(64, "a")
    .slice(0, 64)
    .replace(/[^a-f0-9]/g, "a");
  const result = requireEditor().execute("asset.add", {
    assets: [
      {
        kind: "audio",
        name,
        file: `assets/audio/${name.includes("music") ? "music" : "sfx"}${sha.slice(0, 16)}.wav`,
        mime: "audio/wav",
        bytes: 100,
        sha256: sha,
        width: null,
        height: null,
        durationSec: seconds,
      },
    ],
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value.assets[0]!.assetId;
}

function scene() {
  const doc = editorDoc();
  return doc.scenes[doc.sceneOrder[0]!]!;
}

function clips(): AudioClip[] {
  return Object.values(scene().audioTracks).flatMap((t) => Object.values(t.clips));
}

function mouse(el: Element, type: string, clientX: number, init: MouseEventInit = {}) {
  act(() => {
    el.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY: 10, ...init }),
    );
  });
}

async function addFromAssets(name: string) {
  fireEvent.click(screen.getByRole("tab", { name: "Assets" }));
  const tile = await screen.findByRole("option", { name: new RegExp(name) });
  fireEvent.contextMenu(tile);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Add to timeline at playhead" }));
}

function clipButton(name: string) {
  return within(screen.getByRole("region", { name: "Tracks" })).getByRole("button", {
    name: new RegExp(`^${name}:`),
  });
}

describe("audio on the timeline", () => {
  it("adds a sound from Assets onto a track of its kind, with its waveform", async () => {
    await createProject("Sound");
    addAudioAsset("Door slam", 2);
    addAudioAsset("Happy music", 8);
    await addFromAssets("Door slam");
    expect(clips()).toHaveLength(1);
    expect(clips()[0]).toMatchObject({ startFrame: 0, inSec: 0, outSec: 2 });
    const tracks = scene().audioTrackOrder.map((id) => scene().audioTracks[id]!);
    expect(tracks.map((t) => [t.name, t.role])).toEqual([["Sound effects", "sfx"]]);

    const slam = clipButton("Door slam");
    expect(slam.style.width).toBe(`${String(48 * PPF)}px`);
    await waitFor(() => {
      expect(slam.querySelector("canvas")?.getAttribute("data-wave")).toBe("ready");
    });
    // The new clip is selected and the inspector shows it.
    expect(screen.getByRole("heading", { name: "Audio clip" })).toBeTruthy();

    // Music guesses its own track.
    act(() => {
      useStudio.getState().setFrame(24);
    });
    await addFromAssets("Happy music");
    expect(scene().audioTrackOrder.map((id) => scene().audioTracks[id]!.role)).toEqual(["sfx", "music"]);
    expect(clips().find((c) => c.outSec === 8)?.startFrame).toBe(24);
  });

  it("moves, trims and fades clips by dragging, as one undo step each", async () => {
    await createProject("Sound");
    addAudioAsset("Door slam", 2);
    await addFromAssets("Door slam");
    const slam = clipButton("Door slam");

    // Move 5 frames right.
    mouse(slam, "pointerdown", 100);
    mouse(slam, "pointermove", 100 + 5 * PPF);
    mouse(slam, "pointerup", 100 + 5 * PPF);
    expect(clips()[0]!.startFrame).toBe(5);

    // Trim 12 frames off the end.
    const end = slam.querySelector('[data-handle="end"]')!;
    mouse(end, "pointerdown", 500);
    mouse(end, "pointermove", 500 - 12 * PPF);
    mouse(end, "pointerup", 500 - 12 * PPF);
    expect(clips()[0]!.outSec).toBeCloseTo(1.5);

    // Trim 6 frames off the start: the clip starts later and plays from further in.
    const start = slam.querySelector('[data-handle="start"]')!;
    mouse(start, "pointerdown", 100);
    mouse(start, "pointermove", 100 + 6 * PPF);
    mouse(start, "pointerup", 100 + 6 * PPF);
    expect(clips()[0]).toMatchObject({ startFrame: 11 });
    expect(clips()[0]!.inSec).toBeCloseTo(0.25);

    // Fade in by dragging the corner handle 12 frames (half a second).
    const fade = slam.querySelector('[data-handle="fadeIn"]')!;
    mouse(fade, "pointerdown", 0);
    mouse(fade, "pointermove", 12 * PPF);
    mouse(fade, "pointerup", 12 * PPF);
    expect(clips()[0]!.fadeInSec).toBeCloseTo(0.5);

    press("z", { ctrl: true });
    expect(clips()[0]!.fadeInSec).toBe(0);
    expect(clips()[0]!.inSec).toBeCloseTo(0.25);
  });

  it("splits, duplicates and deletes from the keyboard; the inspector edits volume and fades", async () => {
    await createProject("Sound");
    addAudioAsset("Door slam", 2);
    await addFromAssets("Door slam");
    act(() => {
      useStudio.getState().setFrame(24);
    });
    const slam = clipButton("Door slam");
    slam.focus();
    fireEvent.keyDown(slam, { key: "s" });
    expect(
      clips()
        .map((c) => [c.startFrame, c.inSec, c.outSec])
        .sort(),
    ).toEqual([
      [0, 0, 1],
      [24, 1, 2],
    ]);
    // The right half is selected; Ctrl+D copies it after itself.
    const right = clips().find((c) => c.startFrame === 24)!;
    expect(useAudioSelection.getState().clipIds).toEqual([right.id]);
    const rightButton = screen
      .getAllByRole("button", { name: /^Door slam:/ })
      .find((b) => b.getAttribute("aria-pressed") === "true")!;
    fireEvent.keyDown(rightButton, { key: "d", ctrlKey: true });
    expect(
      clips()
        .map((c) => c.startFrame)
        .sort((a, b) => a - b),
    ).toEqual([0, 24, 48]);

    // Inspector: volume and fade-out of the selected copy.
    const volume = screen.getByLabelText("Volume");
    fireEvent.change(volume, { target: { value: "50" } });
    fireEvent.blur(volume);
    const copy = clips().find((c) => c.startFrame === 48)!;
    expect(copy.gain).toBe(0.5);
    const fadeOut = screen.getByLabelText("Fade out");
    fireEvent.change(fadeOut, { target: { value: "0.4" } });
    fireEvent.blur(fadeOut);
    expect(clips().find((c) => c.id === copy.id)!.fadeOutSec).toBeCloseTo(0.4);

    const copyButton = screen
      .getAllByRole("button", { name: /^Door slam:/ })
      .find((b) => b.getAttribute("aria-pressed") === "true")!;
    fireEvent.keyDown(copyButton, { key: "Delete" });
    expect(clips()).toHaveLength(2);
  });

  it("plays the scene's audio in step with the playhead, honouring mute and solo", async () => {
    await createProject("Sound");
    addAudioAsset("Door slam", 2);
    addAudioAsset("Happy music", 8);
    await addFromAssets("Door slam");
    await addFromAssets("Happy music");
    act(() => {
      useStudio.getState().setFrame(12);
    });

    // Play from frame 12: both sounds start now, half a second in.
    press(" ", { shift: true });
    let cues = useAudioPlayback.getState().cues;
    expect(cues.map((c) => [c.when, c.offset])).toEqual([
      [0, 0.5],
      [0, 0.5],
    ]);
    press(" ", { shift: true });
    expect(useAudioPlayback.getState().cues).toEqual([]);

    // Solo the music: only it plays. Mute it too: nothing plays.
    fireEvent.click(screen.getByRole("button", { name: "Solo Music" }));
    press(" ", { shift: true });
    cues = useAudioPlayback.getState().cues;
    expect(cues.map((c) => c.file)).toEqual([editorDoc().assets[cues[0]!.assetId]!.file]);
    expect(editorDoc().assets[cues[0]!.assetId]!.name).toBe("Happy music");
    // Muting while playing is heard straight away.
    fireEvent.click(screen.getByRole("button", { name: "Mute Music" }));
    expect(useAudioPlayback.getState().cues).toEqual([]);
    press(" ", { shift: true });
  });

  it("plays every scene's audio back to back during story playback", async () => {
    await createProject("Sound");
    const slam = addAudioAsset("Door slam", 2);
    const doc = editorDoc();
    const first = doc.sceneOrder[0]!;
    const fps = doc.settings.fps;
    const second = (requireEditor().execute("scene.create", {}) as { ok: true; value: { sceneId: SceneId } })
      .value.sceneId;
    requireEditor().execute("audio.addClip", { sceneId: second, assetId: slam, startFrame: 0 });
    act(() => {
      useStudio.getState().setActiveScene(first);
      toggleStoryPlayback();
    });
    const cues = useAudioPlayback.getState().cues;
    expect(cues).toHaveLength(1);
    expect(cues[0]!.when).toBeCloseTo(scene().durationFrames / fps);
    act(() => {
      toggleStoryPlayback();
    });
    expect(useAudioPlayback.getState().cues).toEqual([]);
  });

  it("summarizes decoded audio into peaks", () => {
    const wave = summarize(fakeAudio(2), 10);
    expect(wave.peaks).toHaveLength(20);
    expect(wave.peaks[0]).toBeGreaterThan(0.8);
    expect(wave.peaks[19]).toBeLessThan(0.15);
  });
});
