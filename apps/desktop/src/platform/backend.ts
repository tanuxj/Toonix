/**
 * Typed bridge to the Rust backend. UI code never calls `invoke` directly: every backend command gets a
 * typed function here, and every failure becomes a BackendError with a stable code.
 */
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export interface AppInfo {
  name: string;
  version: string;
  tauriVersion: string;
  os: string;
  arch: string;
  debug: boolean;
  appDataDir: string;
  defaultProjectsDir: string;
}

export interface OpenedProject {
  /** Project folder path. */
  path: string;
  /** Raw project.json text; parse it with `parseProject` from @toonix/core. */
  document: string;
  /** Unsaved work from a session that ended without saving. */
  recovery: Recovery | null;
}

export interface Recovery {
  /** Unix millis when the autosave was written. */
  savedAt: number;
  document: string;
}

export interface HistoryEntry {
  id: string;
  kind: "version" | "backup";
  name: string | null;
  savedAt: number;
  bytes: number;
}

export interface CleanupReport {
  files: number;
  bytes: number;
}

export type StoredAssetKind = "image" | "svg" | "audio" | "font";

/** A file the backend copied into the project folder. */
export interface ImportedFile {
  kind: StoredAssetKind;
  name: string;
  file: string;
  mime: string;
  bytes: number;
  sha256: string;
  width: number | null;
  height: number | null;
  reused: boolean;
}

export type ImportOutcome =
  | { status: "imported"; source: string; asset: ImportedFile }
  | { status: "failed"; source: string; message: string };

export interface ProjectPreview {
  width: number;
  height: number;
  background: string;
  sceneCount: number;
}

export interface RecentProject {
  path: string;
  name: string;
  openedAt: string;
  preview: ProjectPreview;
}

export interface RecentEntry extends RecentProject {
  /** False when the folder was moved or deleted. */
  exists: boolean;
}

export type VoiceProvider = "elevenlabs";

/** Whether a key is saved. The key itself never comes back from the backend. */
export interface VoiceKeyStatus {
  configured: boolean;
  /** "…1234": the last characters, to tell keys apart. */
  hint: string | null;
}

export interface VoiceAccount {
  tier: string;
  charactersUsed: number;
  characterLimit: number;
  /** Unix seconds. */
  resetsAt: number | null;
}

export interface VoiceInfo {
  id: string;
  name: string;
  category: string;
  description: string;
  labels: Record<string, string>;
  previewUrl: string | null;
}

export interface SpeechRequest {
  voiceId: string;
  text: string;
  modelId: string;
  stability: number;
  similarity: number;
  style: number;
  speakerBoost: boolean;
  speed: number;
  /** Name for the stored file. */
  name: string;
}

/** What `assistant_test` reports for a working key. */
export interface AssistantConnection {
  model: string;
  displayName: string;
}

export type AssistantEffort = "low" | "medium" | "high";

/** One request to Claude. Messages and tools use the Anthropic API's JSON shapes. */
export interface AssistantRequest {
  system: string;
  tools: { name: string; description: string; input_schema: Record<string, unknown> }[];
  messages: unknown[];
  effort: AssistantEffort;
}

/** Claude's reply, as the API's message object (only the fields the window reads are typed). */
export interface AssistantReply {
  id: string;
  role: "assistant";
  content: Record<string, unknown>[];
  stop_reason: string | null;
  usage?: Record<string, unknown>;
}

/** What `llm_test` found at another provider. */
export interface LlmConnection {
  models: number;
  modelFound: boolean;
}

/** The local MCP connection for Claude apps, and the program they start to reach it. */
export interface McpStatus {
  enabled: boolean;
  command: string;
  args: string[];
}

/** Whether the user's own Claude Code can be used for the chat. */
export interface ClaudeCodeStatus {
  installed: boolean;
  version: string | null;
}

export interface ClaudeCodeReply {
  sessionId: string;
  result: string;
  isError: boolean;
  stopped: boolean;
}

export class BackendError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "BackendError";
    this.code = code;
  }
}

/** True inside the Tauri window; false in a plain browser tab (`pnpm dev:web`). */
export function isDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "Something went wrong.";
}

function toBackendError(error: unknown): BackendError {
  if (error instanceof BackendError) return error;
  if (typeof error === "object" && error !== null && "code" in error && "message" in error) {
    const { code, message } = error;
    return new BackendError(String(code), String(message));
  }
  if (typeof error === "string") return new BackendError("backend", error);
  return new BackendError(
    "backend",
    error instanceof Error ? error.message : "The desktop backend did not respond.",
  );
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isDesktop()) {
    throw new BackendError("not_desktop", "Not running inside the Toonix desktop window.");
  }
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw toBackendError(error);
  }
}

export const backend = {
  appInfo: () => call<AppInfo>("app_info"),

  /** Opens the OS folder picker. Resolves to null when the user cancels. */
  pickFolder: (title: string, startDir?: string) =>
    call<string | null>("pick_folder", { title, startDir: startDir ?? null }),

  createProject: (parentDir: string, name: string, document: string) =>
    call<OpenedProject>("project_create", { parentDir, name, document }),
  openProject: (path: string) => call<OpenedProject>("project_open", { path }),
  saveProject: (path: string, document: string) => call<null>("project_save", { path, document }),
  importProject: (source: string, destinationParent: string) =>
    call<OpenedProject>("project_import", { source, destinationParent }),

  closeProject: () => call<null>("project_close"),
  autosave: (path: string, document: string) => call<number>("project_autosave", { path, document }),
  discardAutosaves: (path: string) => call<null>("project_discard_autosaves", { path }),

  historyList: (path: string) => call<HistoryEntry[]>("history_list", { path }),
  historyRead: (path: string, id: string) => call<string>("history_read", { path, id }),
  versionCreate: (path: string, name: string, document: string) =>
    call<HistoryEntry>("version_create", { path, name, document }),
  versionDelete: (path: string, id: string) => call<null>("version_delete", { path, id }),

  /** Opens the OS file picker for importable files. Resolves to [] when cancelled. */
  pickAssetFiles: (title: string) => call<string[]>("pick_asset_files", { title }),
  importAssets: (project: string, sources: string[]) =>
    call<ImportOutcome[]>("asset_import", { project, sources }),
  assetsMissing: (project: string, files: string[]) => call<string[]>("assets_missing", { project, files }),
  assetsCleanup: (path: string, referenced: string[], apply: boolean) =>
    call<CleanupReport>("assets_cleanup", { path, referenced, apply }),

  recentList: () => call<RecentEntry[]>("recent_list"),
  recentTouch: (entry: RecentProject) => call<null>("recent_touch", { entry }),
  recentRemove: (path: string) => call<null>("recent_remove", { path }),

  voiceKeyStatus: (provider: VoiceProvider) => call<VoiceKeyStatus>("voice_key_status", { provider }),
  /** The key goes straight to the OS credential store; it is not kept in the window. */
  voiceKeySet: (provider: VoiceProvider, key: string) =>
    call<VoiceKeyStatus>("voice_key_set", { provider, key }),
  voiceKeyClear: (provider: VoiceProvider) => call<null>("voice_key_clear", { provider }),
  voiceAccount: (provider: VoiceProvider) => call<VoiceAccount>("voice_account", { provider }),
  voiceList: (provider: VoiceProvider) => call<VoiceInfo[]>("voice_list", { provider }),
  /** A voice's public sample, as raw audio bytes. */
  voicePreview: (url: string) => call<ArrayBuffer>("voice_preview", { url }),
  /** Generates speech and stores it in the project's audio folder. */
  voiceGenerate: (project: string, provider: VoiceProvider, request: SpeechRequest) =>
    call<ImportedFile>("voice_generate", { project, provider, request }),

  assistantKeyStatus: () => call<VoiceKeyStatus>("assistant_key_status"),
  /** The key goes straight to the OS credential store; it is not kept in the window. */
  assistantKeySet: (key: string) => call<VoiceKeyStatus>("assistant_key_set", { key }),
  assistantKeyClear: () => call<null>("assistant_key_clear"),
  assistantTest: () => call<AssistantConnection>("assistant_test"),
  /** Sends the conversation to Claude and resolves to its reply. */
  assistantSend: (request: AssistantRequest) => call<AssistantReply>("assistant_send", { request }),

  /** Other providers (OpenAI-style chat APIs): keys are kept per provider id, requests run in Rust. */
  llmKeyStatus: (provider: string) => call<VoiceKeyStatus>("llm_key_status", { provider }),
  llmKeySet: (provider: string, key: string) => call<VoiceKeyStatus>("llm_key_set", { provider, key }),
  llmKeyClear: (provider: string) => call<null>("llm_key_clear", { provider }),
  llmTest: (provider: string, baseUrl: string | null, model: string) =>
    call<LlmConnection>("llm_test", { provider, baseUrl, model }),
  /** Same request and reply shapes as `assistantSend`; Rust translates to and from the provider's API. */
  llmSend: (provider: string, baseUrl: string | null, model: string, request: AssistantRequest) =>
    call<AssistantReply>("llm_send", { provider, baseUrl, model, request }),

  claudeCodeStatus: () => call<ClaudeCodeStatus>("claude_code_status"),
  /** Sends a chat message through the user's Claude Code; its text streams as `claude-code-text` events. */
  claudeCodeSend: (request: {
    runId: string;
    message: string;
    sessionId: string | null;
    systemPrompt: string;
  }) => call<ClaudeCodeReply>("claude_code_send", { request }),
  claudeCodeStop: (runId: string) => call<null>("claude_code_stop", { runId }),

  mcpStatus: () => call<McpStatus>("mcp_status"),
  /** Starts listening for Claude apps on this computer (local only) with these tools. */
  mcpEnable: (tools: AssistantRequest["tools"], instructions: string) =>
    call<McpStatus>("mcp_enable", { tools, instructions }),
  mcpDisable: () => call<McpStatus>("mcp_disable"),
  /** Answers a tool call that arrived as an `mcp-call` event. */
  mcpRespond: (id: number, result: { content: { type: "text"; text: string }[]; isError: boolean }) =>
    call<null>("mcp_respond", { id, result }),
};

/**
 * URL the window can load a project file from (`assets/...`, `previews/...`). Served by the backend's
 * `toonix:` protocol, which only serves the project that is open. Null outside the desktop window.
 */
export function projectFileUrl(file: string): string | null {
  return isDesktop() ? convertFileSrc(file, "toonix") : null;
}
