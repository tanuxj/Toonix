import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDialogs } from "../src/app/dialogs";
import { setAudioDecoder } from "../src/features/audio/audioEngine";
import { setSamplePlayer, useSample } from "../src/features/voice/voiceActions";
import { requireEditor } from "../src/stores/session";
import { useOverlays } from "../src/ui/overlays";
import { createProject, editorDoc, useAppHarness } from "./harness";

const h = useAppHarness();

const KEY = "sk_test_0123456789abcdef";

const SCRIPT = `Scene 1 — Bedroom
Boy: "I wonder if anyone replied."
Narrator: Nobody had.
Boy (surprised): Wait, what?
Girl: Hello?`;

const played: string[] = [];

beforeEach(() => {
  played.length = 0;
  setAudioDecoder(() =>
    Promise.resolve({
      duration: 1.5,
      sampleRate: 1000,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(1500),
    }),
  );
  // jsdom's Blob cannot become a Node object URL.
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:sample");
  vi.spyOn(URL, "revokeObjectURL").mockReturnValue(undefined);
  setSamplePlayer((url) => {
    played.push(url);
    return () => undefined;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  setAudioDecoder(null);
});

async function openStoryWithScript() {
  await createProject("Voices");
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Workspaces" })).getByRole("button", { name: "Story" }),
  );
  const area = await screen.findByRole("textbox", { name: "Script text" });
  fireEvent.focus(area);
  fireEvent.change(area, { target: { value: SCRIPT } });
  fireEvent.blur(area);
  fireEvent.click(screen.getByRole("button", { name: /^Make \d+ scenes?$/ }));
  fireEvent.click(screen.getByRole("button", { name: "New character “Boy”" }));
}

function boyId() {
  const boy = Object.values(editorDoc().characters).find((c) => c.name === "Boy");
  if (!boy) throw new Error("no Boy");
  return boy.id;
}

function selectLine(name: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name }));
  return screen.getByRole("group", { name: "Edit line" });
}

async function chooseVoice(trigger: string, voice: string) {
  fireEvent.click(screen.getByRole("button", { name: trigger }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(await within(dialog).findByRole("button", { name: `Use ${voice}` }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
}

describe("Voices", () => {
  it("saves the ElevenLabs key in the credential store, tests it and removes it after confirming", async () => {
    await createProject("Keys");
    act(() => {
      useDialogs.getState().show("voiceSettings");
    });
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(within(dialog).getByRole("tab", { name: "Voices" }).getAttribute("aria-selected")).toBe("true");
    const input = await within(dialog).findByLabelText<HTMLInputElement>("ElevenLabs API key");
    expect(input.type).toBe("password");

    fireEvent.change(input, { target: { value: "short" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save key" }));
    await waitFor(() => {
      expect(useOverlays.getState().toasts.some((t) => t.title === "Could not save the key")).toBe(true);
    });
    expect(h.fake.voiceKey).toBeNull();

    fireEvent.change(input, { target: { value: `  ${KEY}  ` } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save key" }));
    await within(dialog).findByText("Saved key ending in");
    expect(h.fake.voiceKey).toBe(KEY);
    expect(within(dialog).getByText("cdef")).toBeTruthy();
    // Saving tests the key straight away and shows the plan's usage.
    const account = await within(dialog).findByRole("status", { name: "ElevenLabs account" });
    expect(account.textContent).toContain("1,200 of 100,000 characters used");
    // The key went to the backend only: not into the project, the window's storage or the field.
    expect(input.value).toBe("");
    expect(JSON.stringify(editorDoc())).not.toContain(KEY);
    expect(
      Object.keys(localStorage)
        .map((k) => localStorage.getItem(k))
        .join("\n"),
    ).not.toContain(KEY);
    const saveCall = h.fake.calls.filter((c) => c.cmd === "voice_key_set").at(-1);
    expect(saveCall?.args).toEqual({ provider: "elevenlabs", key: `  ${KEY}  ` });

    h.fake.voiceFailNext = { code: "auth", message: "Invalid API key" };
    fireEvent.click(within(dialog).getByRole("button", { name: "Test connection" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe("Invalid API key");

    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove key" }));
    await waitFor(() => {
      expect(h.fake.voiceKey).toBeNull();
    });
    expect(within(dialog).queryByText("Saved key ending in")).toBeNull();
  });

  it("chooses voices from the account with samples and search, and edits how they speak", async () => {
    h.fake.voiceKey = KEY;
    await openStoryWithScript();
    const boy = boyId();
    fireEvent.click(screen.getByRole("button", { name: "Choose a voice for Boy" }));
    const dialog = await screen.findByRole("dialog", { name: "Voice for Boy" });
    await within(dialog).findByRole("list", { name: "Voices" });
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(2);

    fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search voices" }), {
      target: { value: "brit" },
    });
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(1);

    fireEvent.click(within(dialog).getByRole("button", { name: "Play Bella sample" }));
    await waitFor(() => {
      expect(useSample.getState().playing).toBe("voice:bella02");
    });
    expect(h.fake.calls.find((c) => c.cmd === "voice_preview")?.args).toEqual({
      url: "https://storage.googleapis.com/samples/bella.mp3",
    });
    await waitFor(() => {
      expect(played).toEqual(["blob:sample"]);
    });

    fireEvent.click(within(dialog).getByRole("button", { name: "Use Bella" }));
    expect(editorDoc().characters[boy]!.voice).toMatchObject({ voiceId: "bella02", voiceName: "Bella" });
    expect(within(dialog).getByText("In use")).toBeTruthy();

    const stability = within(dialog).getByRole("textbox", { name: "Stability" });
    fireEvent.focus(stability);
    fireEvent.change(stability, { target: { value: "0.3" } });
    fireEvent.blur(stability);
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Speech model" }), {
      target: { value: "eleven_turbo_v2_5" },
    });
    expect(editorDoc().characters[boy]!.voice?.settings).toMatchObject({
      stability: 0.3,
      modelId: "eleven_turbo_v2_5",
    });
    act(() => {
      requireEditor().undo();
    });
    expect(editorDoc().characters[boy]!.voice?.settings.modelId).toBe("eleven_multilingual_v2");

    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(screen.getByRole("button", { name: "Voice for Boy: Bella" })).toBeTruthy();
  });

  it("voices a line onto its scene timeline, keeps every take and switches between them", async () => {
    h.fake.voiceKey = KEY;
    await openStoryWithScript();
    const boy = boyId();
    await chooseVoice("Choose a voice for Boy", "Adam");

    const editor = selectLine("Dialogue by Boy: Wait, what?");
    const voice = within(editor).getByRole("region", { name: "Voice" });
    fireEvent.click(within(voice).getByRole("button", { name: "Generate voice" }));
    await within(voice).findByRole("list", { name: "Takes" });

    expect(h.fake.speech[0]).toMatchObject({
      voiceId: "adam01",
      text: "Wait, what?",
      modelId: "eleven_multilingual_v2",
      stability: 0.5,
      similarity: 0.75,
      speed: 1,
    });
    const doc = editorDoc();
    const line = doc.script.blocks.find((b) => b.text === "Wait, what?")!;
    const first = Object.values(doc.assets).find((a) => a.generated?.scriptBlockId === line.id)!;
    expect(first).toMatchObject({ kind: "audio", folder: "Voices", durationSec: 1.5 });
    expect(first.generated).toMatchObject({ voiceId: "adam01", voiceName: "Adam", text: "Wait, what?" });
    const scene = doc.scenes[line.sceneId!]!;
    const track = Object.values(scene.audioTracks).find((t) => t.name === "Boy")!;
    expect(track.role).toBe("dialogue");
    const clip = Object.values(track.clips)[0]!;
    expect(clip).toMatchObject({ assetId: first.id, scriptBlockId: line.id, startFrame: 0 });
    expect(doc.characters[boy]!.voice?.voiceName).toBe("Adam");

    // Regenerate: a second take replaces the first on the timeline; both stay in the library.
    fireEvent.click(within(voice).getByRole("button", { name: "Regenerate" }));
    await waitFor(() => {
      expect(within(voice).getAllByRole("listitem")).toHaveLength(2);
    });
    const clipNow = () =>
      Object.values(editorDoc().scenes[line.sceneId!]!.audioTracks)
        .flatMap((t) => Object.values(t.clips))
        .filter((c) => c.scriptBlockId === line.id);
    expect(clipNow()).toHaveLength(1);
    expect(clipNow()[0]!.assetId).not.toBe(first.id);
    expect(within(voice).getByText("On timeline").closest("li")?.textContent).toContain("Take 2");

    fireEvent.click(within(voice).getByRole("button", { name: "Use take 1" }));
    expect(clipNow()[0]!.assetId).toBe(first.id);

    fireEvent.click(within(voice).getByRole("button", { name: "Play take 1" }));
    expect(useSample.getState().playing).toBe(`asset:${first.id}`);

    // One undo takes back one step: here, using take 1.
    act(() => {
      requireEditor().undo();
    });
    expect(clipNow()[0]!.assetId).not.toBe(first.id);
  });

  it("explains what a line needs before it can be voiced", async () => {
    await openStoryWithScript();
    let editor = selectLine("Dialogue by Girl: Hello?");
    let voice = within(editor).getByRole("region", { name: "Voice" });
    await within(voice).findByRole("button", { name: "Add key" });
    expect(within(voice).getByRole("button", { name: "Generate voice" })).toHaveProperty("disabled", true);

    h.fake.voiceKey = KEY;
    act(() => {
      useDialogs.getState().show("voiceSettings");
    });
    await screen.findByText("Saved key ending in");
    act(() => {
      useDialogs.getState().close();
    });
    editor = selectLine("Dialogue by Girl: Hello?");
    voice = within(editor).getByRole("region", { name: "Voice" });
    expect(within(voice).getByText(/Cast a character as Girl first/)).toBeTruthy();
    expect(within(voice).getByRole("button", { name: "Generate voice" })).toHaveProperty("disabled", true);

    editor = selectLine(/^Narration.*: Nobody had\.$/);
    voice = within(editor).getByRole("region", { name: "Voice" });
    expect(within(voice).getByText(/Choose a voice for the narrator first/)).toBeTruthy();
  });

  it("voices all lines in order, and stops when the provider refuses the key", async () => {
    h.fake.voiceKey = KEY;
    await openStoryWithScript();
    await chooseVoice("Choose a voice for Boy", "Adam");
    await chooseVoice("Choose a voice for the narrator", "Bella");

    // Girl has no character, so three of the four spoken lines can be voiced.
    expect(screen.getByText("3 lines are ready to voice.")).toBeTruthy();
    h.fake.voiceFailNext = null;
    fireEvent.click(screen.getByRole("button", { name: "Voice all lines" }));
    await waitFor(() => {
      expect(h.fake.speech).toHaveLength(3);
    });
    await waitFor(() => {
      expect(screen.queryByRole("status", { name: "Voicing lines" })).toBeNull();
    });
    expect(h.fake.speech.map((r) => r.text)).toEqual([
      "I wonder if anyone replied.",
      "Nobody had.",
      "Wait, what?",
    ]);
    const doc = editorDoc();
    const scene = doc.scenes[doc.script.blocks[1]!.sceneId!]!;
    const byTrack = Object.fromEntries(
      Object.values(scene.audioTracks).map((t) => [
        t.name,
        Object.values(t.clips)
          .map((c) => c.startFrame)
          .sort((a, b) => a - b),
      ]),
    );
    // 1.5 s lines at 24 fps are 36 frames, with a 6-frame gap between lines, in script order.
    expect(byTrack).toEqual({ Boy: [0, 84], Narrator: [42] });
    expect(screen.queryByText(/ready to voice/)).toBeNull();
    expect(useOverlays.getState().toasts.some((t) => t.title === "Voiced 3 lines")).toBe(true);

    // A refused key stops the run at once instead of failing every line.
    act(() => {
      requireEditor().undo();
      requireEditor().undo();
    });
    expect(await screen.findByText("2 lines are ready to voice.")).toBeTruthy();
    h.fake.voiceFailNext = { code: "auth", message: "Invalid API key" };
    fireEvent.click(screen.getByRole("button", { name: "Voice all lines" }));
    await waitFor(() => {
      expect(useOverlays.getState().toasts.some((t) => t.title === "Voicing stopped")).toBe(true);
    });
    expect(h.fake.speech).toHaveLength(3);
    expect(screen.getByText("2 lines are ready to voice.")).toBeTruthy();
  });
});
