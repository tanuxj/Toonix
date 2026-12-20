import { usePlan } from "../src/features/storyplan/planStore";
/** Shared setup for full-app tests: fake backend, store resets, and common UI steps. */
import { clearMocks } from "@tauri-apps/api/mocks";
import { useVoiceDialog } from "../src/features/voice/VoiceDialog";
import {
  setSamplePlayer,
  stopSample,
  useVoiceGeneration,
  useVoiceKey,
  useVoiceLibrary,
} from "../src/features/voice/voiceActions";
import {
  useAssistant,
  useAssistantKey,
  useAssistantPrefs,
  useLlmKeys,
} from "../src/features/assistant/assistantSession";
import { useClaudeCode } from "../src/features/assistant/claudeCodeChat";
import { useMcp } from "../src/features/assistant/mcpBridge";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect } from "vitest";
import { App } from "../src/App";
import { useDialogs } from "../src/app/dialogs";
import { detach } from "../src/app/projectActions";
import { useRecent } from "../src/app/recent";
import { useWorkspace } from "../src/app/workspaces";
import { pauseStory, useStoryView } from "../src/features/story/storyState";
import { useAssetFiles } from "../src/stores/assets";
import { useCanvasSession, useTool, useViewSettings } from "../src/features/canvas/canvasState";
import { useLayout } from "../src/stores/layout";
import { useSession } from "../src/stores/session";
import { useOverlays } from "../src/ui/overlays";
import { installFakeBackend, type FakeBackend } from "./fakeBackend";

export const SAMPLE_DIR = "C:\\Users\\me\\Documents\\Toonix";
const initialLayout = useLayout.getState();
const initialView = useViewSettings.getState();

/** Installs a fresh fake backend before each test and resets every store after. */
export function useAppHarness(): { readonly fake: FakeBackend } {
  const holder = { fake: undefined as unknown as FakeBackend };
  beforeEach(() => {
    holder.fake = installFakeBackend();
  });
  afterEach(() => {
    pauseStory();
    // Close the project first so its autosave timer and editor listeners stop.
    detach();
    cleanup(); // unmount while the IPC mocks still exist, so listeners can unregister
    clearMocks();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    useDialogs.setState({ open: null });
    useRecent.setState({ entries: [], loaded: false });
    useOverlays.setState({ toasts: [], menu: null, ask: null });
    useAssetFiles.setState({ missing: new Set() });
    useLayout.setState(initialLayout, true);
    useTool.setState({ tool: "select" });
    useCanvasSession.setState({ zoom: 1, scope: null, textEdit: null, rendererError: null });
    useViewSettings.setState(initialView, true);
    useWorkspace.setState({ current: "animation" });
    useStoryView.setState({ playing: false, playFrame: 0, selectedLine: null });
    stopSample();
    setSamplePlayer(null);
    useVoiceKey.setState({ status: null, error: null });
    useVoiceLibrary.setState({ voices: null, status: "idle", error: null });
    useVoiceGeneration.setState({ busy: {}, batch: null });
    useVoiceDialog.setState({ target: null });
    useAssistant.setState({
      open: false,
      items: [],
      phase: "idle",
      stopping: false,
      lastRunId: null,
      claudeSession: null,
    });
    useAssistantKey.setState({ status: null, error: null });
    useLlmKeys.setState({ status: {}, error: null });
    usePlan.setState({ draft: null, open: false, regenerate: [], from: "blank", focusKey: null });
    useAssistantPrefs.setState({
      effort: "medium",
      mcpEnabled: false,
      chatVia: "api",
      provider: "anthropic",
      models: {},
      customUrl: "",
    });
    useMcp.setState({ status: null, error: null, busy: false });
    useClaudeCode.setState({ status: null, checking: false });
  });
  return holder;
}

export function press(
  key: string,
  mods: { ctrl?: boolean; shift?: boolean; alt?: boolean; code?: string } = {},
) {
  fireEvent.keyDown(document.activeElement ?? window, {
    key,
    ctrlKey: mods.ctrl ?? false,
    shiftKey: mods.shift ?? false,
    altKey: mods.alt ?? false,
    ...(mods.code ? { code: mods.code } : {}),
  });
}

export async function createProject(name: string) {
  render(<App />);
  await screen.findByRole("heading", { name: "Welcome to Toonix" });
  fireEvent.click(screen.getByRole("button", { name: "New project" }));
  const dialog = await screen.findByRole("dialog", { name: "New project" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: name } });
  fireEvent.click(within(dialog).getByRole("radio", { name: /Portrait/ }));
  await waitFor(() => {
    expect(within(dialog).getByText(SAMPLE_DIR)).toBeTruthy();
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create project" }));
  await screen.findByRole("listbox", { name: "Scenes" });
}

export function editorDoc() {
  const project = useSession.getState().project;
  if (!project) throw new Error("No project open");
  return project.editor.document;
}
