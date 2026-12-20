/**
 * The assistant conversation: the saved-key status, the chat shown in the panel, and the loop that
 * sends a request, runs the tool calls in Claude's reply, and sends the results back until Claude is
 * done.
 *
 * The window holds the conversation in the API's own message format and sends it whole each time; the
 * backend adds the key and makes the call. Every change Claude makes in one request merges into one
 * undo step (source "ai"), so "Undo AI changes" or Ctrl+Z takes the whole request back.
 */
import type { ProjectDocument, ProjectEditor } from "@toonix/core";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  backend,
  errorMessage,
  type AssistantEffort,
  type AssistantReply,
  type VoiceKeyStatus,
} from "../../platform/backend";
import { useSession } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { toast } from "../../ui/overlays";
import { describeCall, runTool, toolDefinitions } from "./assistantTools";
import { projectSummary } from "./projectContext";
import { providerInfo, shortName, type ProviderId } from "./providers";

/** Most request/response rounds in one request before the loop stops and asks the user to continue. */
export const MAX_ROUNDS = 25;

export const SYSTEM_PROMPT = `You are the creative assistant inside Toonix, a desktop studio for 2D animation and storytelling. You help one user build their animated story: writing and restructuring the script, creating scenes, drawing simple shapes and props, placing and animating characters with keyframes, casting voices, and arranging audio.

How the project works:
- Lengths are project pixels, angles degrees, colours #rrggbb. (0,0) is the top-left of the frame and y grows downward; the frame is project width x height. Time is in frames at the project fps.
- A scene has objects (shapes, paths, text, images, groups, placed characters), keyframe tracks (x, y, rotation, scaleX, scaleY, opacity), audio tracks and a camera. Library characters have parts, bones and animation clips that scenes place.
- The script is plain text that Toonix reads into blocks: scene headings, action, dialogue (Name (direction): line), narration, notes. script_createScenes makes a scene per heading.

How to work:
- Each user message starts with a <project> summary of the current project (IDs, scenes, characters, the script, what is on screen, and usually the active scene in full). Use the IDs from it; never invent IDs. Call get_scene_details or get_character_details when you need more.
- Change the project only through the tools. Every tool is validated: if a call fails, read the error, fix the input and try again, or explain the problem.
- Keep changes focused on what the user asked. When the request is ambiguous or would replace a lot of their work, ask first instead of guessing.
- Deleting things, replacing the script or a chosen voice, and generating voiceover need the user's confirmation, which Toonix asks for when you call the tool. If the user declines, accept it and do not retry.
- After working on a scene that is not on screen, call show_scene so the user can see the result.
- Everything you change in one request can be undone in one step, so make the changes rather than describing how the user could make them.
- Toonix does not have lip-sync yet; do not claim it does or try to fake it.

Making a whole story or cartoon:
- When the user describes a whole animation (a story, a short cartoon, "make a 30 second video about..."), do NOT build it scene by scene with the editing tools. Call propose_story_plan once with the full plan. It changes nothing: the user reviews and edits the plan in a window and presses Apply, and Toonix then builds editable scenes, characters, keyframes and script lines from it. After calling it, tell the user in one or two sentences that the plan is open for review. Never claim anything has been built.
- Plan content: a title and one-line logline; "structure" beats (setup, turn, ending); a "cast" of at most 6 (kind person or animal, with colours in "look"); and scenes. About 5 to 10 seconds per scene is typical, so a 30 second story is 3 to 6 scenes. Keys are short lowercase ids ("boy", "bedroom"), unique, and the same key is used wherever that cast member, prop or scene is mentioned.
- Positions are fractions of the frame: x 0 = left edge, 1 = right edge; y 0 = top, 1 = bottom. For characters y is where their feet are: the ground is about 0.8 to 0.9. A person at scale 1 is about a third of the frame tall. Props are centred on x, y, with width and height as fractions of the frame.
- Each scene picks a "setting" (plain, room, outdoors_day, outdoors_night, street) which draws a backdrop; add props (rect, ellipse, polygon, text) for the things the story needs (a phone, a door, a sign) and place cast members with "cast". "actions" animate cast members and props at startSec for durationSec: walk and run (with toX/toY), move (props too), jump, wave, point, sit, surprised, idle, talk, appear, disappear, scale, rotate. Every action's startSec must be inside the scene. "dialogue" lines name the speaker's key ("narrator" for narration); give startSec when timing matters. "camera" is a fixed framing (zoom and where it looks), not a move. "audio" lists the sound a scene needs (music, sfx, ambient); the user supplies the sound files.
- When the user wants one scene or action redone, call propose_scene_rewrite with that scene's key and the whole new scene. When they want to change the story itself, call propose_story_plan again with the whole plan, keeping the keys of scenes that stay the same. Use get_story_plan to see the saved plan and the one under review.
- If the user only wants a small edit to what already exists, use the editing tools as usual.
- When you finish, reply with a short plain summary of what you changed (no markdown tables, no headings). Keep replies brief; the user can see the activity list.`;

// ---------------------------------------------------------------------------------------------- Key

interface KeyState {
  status: VoiceKeyStatus | null;
  error: string | null;
}

export const useAssistantKey = create<KeyState>()(() => ({ status: null, error: null }));

export async function refreshAssistantKey(): Promise<VoiceKeyStatus | null> {
  try {
    const status = await backend.assistantKeyStatus();
    useAssistantKey.setState({ status, error: null });
    return status;
  } catch (error) {
    useAssistantKey.setState({ status: null, error: errorMessage(error) });
    return null;
  }
}

export async function saveAssistantKey(key: string): Promise<boolean> {
  try {
    const status = await backend.assistantKeySet(key);
    useAssistantKey.setState({ status, error: null });
    return true;
  } catch (error) {
    toast("error", "Could not save the key", errorMessage(error));
    return false;
  }
}

export async function clearAssistantKey(): Promise<boolean> {
  try {
    await backend.assistantKeyClear();
    useAssistantKey.setState({ status: { configured: false, hint: null }, error: null });
    return true;
  } catch (error) {
    toast("error", "Could not remove the key", errorMessage(error));
    return false;
  }
}

// ---------------------------------------------------------------------------- Other providers' keys

interface LlmKeyState {
  /** Saved-key status per provider id (absent until looked up). */
  status: Partial<Record<ProviderId, VoiceKeyStatus>>;
  error: string | null;
}

export const useLlmKeys = create<LlmKeyState>()(() => ({ status: {}, error: null }));

export async function refreshLlmKey(provider: ProviderId): Promise<void> {
  try {
    const status = await backend.llmKeyStatus(provider);
    useLlmKeys.setState((s) => ({ status: { ...s.status, [provider]: status }, error: null }));
  } catch (error) {
    useLlmKeys.setState({ error: errorMessage(error) });
  }
}

export async function saveLlmKey(provider: ProviderId, key: string): Promise<boolean> {
  try {
    const status = await backend.llmKeySet(provider, key);
    useLlmKeys.setState((s) => ({ status: { ...s.status, [provider]: status }, error: null }));
    return true;
  } catch (error) {
    toast("error", "Could not save the key", errorMessage(error));
    return false;
  }
}

export async function clearLlmKey(provider: ProviderId): Promise<boolean> {
  try {
    await backend.llmKeyClear(provider);
    useLlmKeys.setState((s) => ({
      status: { ...s.status, [provider]: { configured: false, hint: null } },
      error: null,
    }));
    return true;
  } catch (error) {
    toast("error", "Could not remove the key", errorMessage(error));
    return false;
  }
}

// -------------------------------------------------------------------------------------- Preferences

interface AssistantPrefs {
  effort: AssistantEffort;
  /** "Let Claude apps use Toonix" (MCP): turned back on at startup when it was on. */
  mcpEnabled: boolean;
  /** Where the in-app chat goes: the Anthropic API (key) or the user's own Claude Code (Claude plan). */
  chatVia: "api" | "claudeCode";
  /** Which service answers when the chat goes through an API key. */
  provider: ProviderId;
  /** The model chosen per provider (empty = the suggested one). */
  models: Partial<Record<ProviderId, string>>;
  /** Address of a local or custom provider. */
  customUrl: string;
  setProvider: (provider: ProviderId) => void;
  setModel: (provider: ProviderId, model: string) => void;
  setCustomUrl: (url: string) => void;
  setEffort: (effort: AssistantEffort) => void;
  setMcpEnabled: (on: boolean) => void;
  setChatVia: (via: "api" | "claudeCode") => void;
}

export const useAssistantPrefs = create<AssistantPrefs>()(
  persist(
    (set) => ({
      effort: "medium",
      mcpEnabled: false,
      chatVia: "api",
      provider: "anthropic",
      models: {},
      customUrl: "",
      setProvider: (provider) => {
        set({ provider });
      },
      setModel: (provider, model) => {
        set((s) => ({ models: { ...s.models, [provider]: model } }));
      },
      setCustomUrl: (customUrl) => {
        set({ customUrl });
      },
      setEffort: (effort) => {
        set({ effort });
      },
      setMcpEnabled: (mcpEnabled) => {
        set({ mcpEnabled });
      },
      setChatVia: (chatVia) => {
        set({ chatVia });
      },
    }),
    {
      name: "toonix.assistant.v1",
      partialize: ({ effort, mcpEnabled, chatVia, provider, models, customUrl }) => ({
        effort,
        mcpEnabled,
        chatVia,
        provider,
        models,
        customUrl,
      }),
    },
  ),
);

/** The model to use for a provider: the user's choice, or the suggested one. */
export function modelFor(provider: ProviderId, models: Partial<Record<ProviderId, string>>): string {
  return models[provider]?.trim() || providerInfo(provider).model;
}

/** What the assistant is called in messages: "Claude", or the chosen provider's name. */
export function assistantName(): string {
  const { chatVia, provider } = useAssistantPrefs.getState();
  if (chatVia === "claudeCode" || provider === "anthropic") return "Claude";
  return provider === "custom" ? "The model" : shortName(providerInfo(provider));
}

/**
 * Whether the API route can send now: Claude needs its key; other providers need theirs (a local or
 * custom one only needs an address and a model).
 */
export function useApiReady(): boolean {
  const provider = useAssistantPrefs((s) => s.provider);
  const customUrl = useAssistantPrefs((s) => s.customUrl);
  const anthropic = useAssistantKey((s) => s.status);
  const anthropicError = useAssistantKey((s) => s.error);
  const others = useLlmKeys((s) => s.status);
  if (provider === "anthropic") return anthropic?.configured === true && !anthropicError;
  if (provider === "custom") return customUrl.trim() !== "";
  return others[provider]?.configured === true;
}

/** One request to whichever provider the chat is set to. */
async function askProvider(request: Parameters<typeof backend.assistantSend>[0]): Promise<AssistantReply> {
  const { provider, models, customUrl } = useAssistantPrefs.getState();
  if (provider === "anthropic") return backend.assistantSend(request);
  return backend.llmSend(
    provider,
    provider === "custom" ? customUrl : null,
    modelFor(provider, models),
    request,
  );
}

// ------------------------------------------------------------------------------------- Conversation

export type ChatItem =
  | { id: number; kind: "user"; text: string }
  | { id: number; kind: "assistant"; text: string }
  | {
      id: number;
      kind: "activity";
      label: string;
      status: "running" | "done" | "error" | "declined";
      detail: string;
    }
  | { id: number; kind: "notice"; tone: "info" | "error"; text: string };

type ApiBlock = Record<string, unknown>;
interface ApiMessage {
  role: "user" | "assistant";
  content: ApiBlock[];
}

interface ConversationState {
  open: boolean;
  items: ChatItem[];
  /** "thinking" while waiting for Claude, "working" while running its tool calls. */
  phase: "idle" | "thinking" | "working";
  stopping: boolean;
  /** Undo key of the latest request that changed something. */
  lastRunId: string | null;
  /** The Claude Code session the chat continues (when the chat goes through Claude Code). */
  claudeSession: string | null;
}

export const useAssistant = create<ConversationState>()(() => ({
  open: false,
  items: [],
  phase: "idle",
  stopping: false,
  lastRunId: null,
  claudeSession: null,
}));

/** Not React state: the raw conversation and bookkeeping for the next request. */
const convo = {
  editor: null as ProjectEditor | null,
  messages: [] as ApiMessage[],
  /** The document the last summary described, to skip resending an unchanged one. */
  summarized: null as ProjectDocument | null,
};

let nextItemId = 1;

/** A chat item before it has an id (distributes over the union, so each kind keeps its own fields). */
export type NewItem = ChatItem extends infer T ? (T extends ChatItem ? Omit<T, "id"> : never) : never;

export function addItem(item: NewItem): number {
  const id = nextItemId++;
  useAssistant.setState((s) => ({ items: [...s.items, { ...item, id }] }));
  return id;
}

export function updateActivity(id: number, patch: Partial<Extract<ChatItem, { kind: "activity" }>>) {
  useAssistant.setState((s) => ({
    items: s.items.map((item) => (item.id === id && item.kind === "activity" ? { ...item, ...patch } : item)),
  }));
}

export function toggleAssistant(open?: boolean): void {
  useAssistant.setState((s) => ({ open: open ?? !s.open }));
}

/** Starts a new conversation. */
export function newChat(): void {
  if (useAssistant.getState().phase !== "idle") return;
  convo.messages = [];
  convo.summarized = null;
  useAssistant.setState({ items: [], lastRunId: null, claudeSession: null });
}

/** Forgets the conversation when another project is opened (it was about the old one). */
export function bindEditor(editor: ProjectEditor) {
  if (convo.editor === editor) return;
  convo.editor = editor;
  convo.messages = [];
  convo.summarized = null;
  useAssistant.setState({ items: [], lastRunId: null, claudeSession: null });
}

/**
 * Adds user content, merging into the last message when it is also from the user (the previous request
 * ended on tool results or an error), since the API expects user and assistant turns to alternate.
 */
function pushUser(content: ApiBlock[]) {
  const last = convo.messages.at(-1);
  if (last?.role === "user") last.content = [...last.content, ...content];
  else convo.messages.push({ role: "user", content });
}

export function viewState() {
  const s = useStudio.getState();
  return {
    activeSceneId: s.activeSceneId,
    editingCharacterId: s.editingCharacterId,
    selectedNodeIds: s.selectedNodeIds,
    frame: s.frame,
  };
}

function textOf(reply: AssistantReply): string {
  return reply.content
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("\n\n")
    .trim();
}

/**
 * The `<project>` summary for the next message, or a note that nothing changed since the last one (the
 * earlier summary is still in the conversation).
 */
export function projectBlock(doc: ProjectDocument): string {
  const text =
    doc === convo.summarized
      ? "<project>Unchanged since the last summary.</project>"
      : `<project>\n${projectSummary(doc, viewState())}\n</project>`;
  convo.summarized = doc;
  return text;
}

/** Asks the running request to stop after the current step. */
export function stopAssistant(): void {
  if (useAssistant.getState().phase !== "idle") useAssistant.setState({ stopping: true });
}

export function makeRunId(): string {
  return `ai:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;
}

export function shortLabel(text: string): string {
  const flat = text.trim().replace(/\s+/g, " ");
  return `Assistant: ${flat.length > 40 ? `${flat.slice(0, 39)}…` : flat}`;
}

/** Sends a message and runs Claude's tool calls until it is done, stopped, or out of rounds. */
export async function sendMessage(text: string): Promise<void> {
  const request = text.trim();
  const project = useSession.getState().project;
  if (!request || !project || useAssistant.getState().phase !== "idle") return;
  const editor = project.editor;
  bindEditor(editor);

  const runId = makeRunId();
  const ctx = { editor, runId, label: shortLabel(request) };
  const content: ApiBlock[] = [];
  content.push({ type: "text", text: projectBlock(editor.document) });
  content.push({ type: "text", text: request });
  pushUser(content);
  addItem({ kind: "user", text: request });
  useAssistant.setState({ phase: "thinking", stopping: false });

  try {
    for (let round = 0; ; round++) {
      if (useAssistant.getState().stopping) break;
      if (round >= MAX_ROUNDS) {
        addItem({
          kind: "notice",
          tone: "info",
          text: `Paused after ${String(MAX_ROUNDS)} steps. Send “continue” to let ${assistantName()} carry on.`,
        });
        break;
      }
      useAssistant.setState({ phase: "thinking" });
      let reply: AssistantReply;
      try {
        reply = await askProvider({
          system: SYSTEM_PROMPT,
          tools: toolDefinitions(),
          messages: convo.messages,
          effort: useAssistantPrefs.getState().effort,
        });
      } catch (error) {
        addItem({ kind: "notice", tone: "error", text: errorMessage(error) });
        break;
      }
      // The project was closed or replaced while Claude was answering.
      if (useSession.getState().project?.editor !== editor) break;

      convo.messages.push({ role: "assistant", content: reply.content });
      const said = textOf(reply);
      if (said) addItem({ kind: "assistant", text: said });
      const calls = reply.content.filter((b) => b.type === "tool_use");

      if (reply.stop_reason === "refusal") {
        addItem({ kind: "notice", tone: "info", text: `${assistantName()} declined this request.` });
        break;
      }
      if (reply.stop_reason === "pause_turn") continue;
      if (calls.length === 0) {
        if (reply.stop_reason === "max_tokens") {
          addItem({
            kind: "notice",
            tone: "info",
            text: `${assistantName()}'s reply was cut off. Send “continue” to resume.`,
          });
        }
        break;
      }

      useAssistant.setState({ phase: "working" });
      const results: ApiBlock[] = [];
      for (const call of calls) {
        const id = String(call.id);
        if (useAssistant.getState().stopping || useSession.getState().project?.editor !== editor) {
          results.push({
            type: "tool_result",
            tool_use_id: id,
            content: "The user stopped the request before this ran.",
            is_error: true,
          });
          continue;
        }
        const name = String(call.name);
        const row = addItem({ kind: "activity", label: describeCall(name), status: "running", detail: "" });
        const outcome = await runTool(name, call.input, ctx);
        updateActivity(row, {
          status: outcome.status,
          label: outcome.summary,
          detail: outcome.isError ? outcome.content : "",
        });
        results.push({
          type: "tool_result",
          tool_use_id: id,
          content: outcome.content,
          ...(outcome.isError ? { is_error: true } : {}),
        });
      }
      convo.messages.push({ role: "user", content: results });
    }
  } finally {
    if (useAssistant.getState().stopping) addItem({ kind: "notice", tone: "info", text: "Stopped." });
    const changed = editor.history.at(-1)?.coalesceKey === runId;
    useAssistant.setState((s) => ({
      phase: "idle",
      stopping: false,
      lastRunId: changed ? runId : s.lastRunId,
    }));
  }
}

/** True when the newest undo step is the assistant's latest request. */
export function canUndoAssistant(editor: ProjectEditor | undefined): boolean {
  const runId = useAssistant.getState().lastRunId;
  const top = editor?.history.at(-1);
  return runId !== null && top?.source === "ai" && top.coalesceKey === runId;
}

/** Marks a run (from the panel or a Claude app) as the one "Undo AI changes" takes back. */
export function setLastRun(runId: string): void {
  useAssistant.setState({ lastRunId: runId });
}

/** Takes back everything the latest request changed. */
export function undoAssistant(): void {
  const editor = useSession.getState().project?.editor;
  if (!editor || !canUndoAssistant(editor)) return;
  editor.undo();
  toast("info", "Undid the assistant's changes", "Redo (Ctrl+Shift+Z) puts them back.");
}
