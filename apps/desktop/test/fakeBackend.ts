/**
 * In-memory stand-in for the Rust commands, installed with Tauri's `mockIPC`. It mirrors the real
 * commands' contracts (paths, errors) closely enough to drive whole UI flows in tests; the real
 * implementations are covered by `cargo test`.
 */
/* eslint-disable @typescript-eslint/only-throw-error -- Tauri rejects invokes with the serialized AppError object, not an Error. */
import { mockConvertFileSrc, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type {
  HistoryEntry,
  ImportedFile,
  ImportOutcome,
  RecentEntry,
  RecentProject,
  VoiceInfo,
} from "../src/platform/backend";
import { SAMPLE_INFO } from "./fixtures";

/** A file on the fake disk that the asset importer can "copy". */
export type FakeSource = Omit<ImportedFile, "file" | "reused"> | { error: string };

export interface FakeBackend {
  /** project folder -> project.json text */
  files: Map<string, string>;
  recent: RecentProject[];
  calls: { cmd: string; args: Record<string, unknown> }[];
  /** Next result of pick_folder (null = cancelled). */
  nextPickedFolder: string | null;
  /** Next result of pick_asset_files. */
  nextPickedFiles: string[];
  failNextSave: string | null;
  /** Source path -> what importing it yields. */
  sources: Map<string, FakeSource>;
  /** Stored asset files (project-relative). */
  stored: Set<string>;
  /** project folder -> autosave text, as the Rust side keeps it. */
  autosaves: Map<string, { savedAt: number; document: string }>;
  history: Map<string, (HistoryEntry & { document: string })[]>;
  /** The ElevenLabs key "in the credential store" (null = none saved). */
  voiceKey: string | null;
  voices: VoiceInfo[];
  /** Makes the next voice request (account, list, generate) fail with this error. */
  voiceFailNext: { code: string; message: string } | null;
  /** Speech requests the backend received (without the key, as the real one never echoes it). */
  speech: Record<string, unknown>[];
  /** The Anthropic key "in the credential store". */
  assistantKey: string | null;
  /** Claude's next replies, in order. A function gets the request's messages. */
  assistantReplies: (FakeReply | ((messages: unknown[]) => FakeReply))[];
  /** Requests sent to Claude (deep copies, as sent). */
  assistantRequests: { system: string; tools: { name: string }[]; messages: unknown[]; effort: string }[];
  /** Makes the next assistant request fail with this error. */
  assistantFailNext: { code: string; message: string } | null;
  /** Keys saved for other providers (by provider id) and what was sent to them. */
  llmKeys: Record<string, string>;
  llmRequests: { provider: string; baseUrl: string | null; model: string; request: unknown }[];
  /** The local connection for Claude apps (MCP). */
  mcp: { enabled: boolean; tools: { name: string }[]; instructions: string };
  /** The user's Claude Code, and what a message sent through it does. */
  claudeCode: { installed: boolean; version: string | null };
  claudeCodeRun: ((request: Record<string, unknown>) => Promise<Record<string, unknown>>) | null;
  claudeCodeRequests: Record<string, unknown>[];
}

/** A reply from Claude: its content blocks and stop reason. */
export interface FakeReply {
  content: Record<string, unknown>[];
  stop_reason: string;
}

export const FAKE_VOICES: VoiceInfo[] = [
  {
    id: "adam01",
    name: "Adam",
    category: "premade",
    description: "Deep narration",
    labels: { gender: "male", age: "middle aged", accent: "american" },
    previewUrl: "https://storage.googleapis.com/samples/adam.mp3",
  },
  {
    id: "bella02",
    name: "Bella",
    category: "premade",
    description: "Soft and warm",
    labels: { gender: "female", age: "young", accent: "british" },
    previewUrl: "https://storage.googleapis.com/samples/bella.mp3",
  },
];

export function installFakeBackend(): FakeBackend {
  const fake: FakeBackend = {
    files: new Map(),
    recent: [],
    calls: [],
    nextPickedFolder: null,
    nextPickedFiles: [],
    failNextSave: null,
    sources: new Map(),
    stored: new Set(),
    autosaves: new Map(),
    history: new Map(),
    voiceKey: null,
    voices: FAKE_VOICES,
    voiceFailNext: null,
    assistantKey: null,
    assistantReplies: [],
    assistantRequests: [],
    assistantFailNext: null,
    llmKeys: {},
    llmRequests: [],
    mcp: { enabled: false, tools: [], instructions: "" },
    claudeCode: { installed: true, version: "2.1.293 (Claude Code)" },
    claudeCodeRun: null,
    claudeCodeRequests: [],
    speech: [],
  };
  let takes = 0;
  const voiceGate = () => {
    if (fake.voiceKey === null)
      throw { code: "auth", message: "Add your ElevenLabs API key in Settings → Voices first." };
    if (fake.voiceFailNext) {
      const error = fake.voiceFailNext;
      fake.voiceFailNext = null;
      throw error;
    }
  };
  let stamp = 1_700_000_000_000;
  const historyOf = (path: string) => {
    const list = fake.history.get(path) ?? [];
    fake.history.set(path, list);
    return list;
  };
  mockWindows("main");
  mockConvertFileSrc("windows");
  mockIPC(
    (cmd, payload) => {
      const args = (payload ?? {}) as Record<string, unknown>;
      fake.calls.push({ cmd, args });
      const rawPath = args.path ?? args.project;
      const path = typeof rawPath === "string" ? rawPath : "";
      switch (cmd) {
        case "app_info":
          return SAMPLE_INFO;
        case "pick_folder":
          return fake.nextPickedFolder;
        case "pick_asset_files":
          return fake.nextPickedFiles;
        case "project_create": {
          const base = `${String(args.parentDir)}\\${String(args.name)}`;
          let dir = base;
          for (let n = 2; fake.files.has(dir); n += 1) dir = `${base} (${n})`;
          fake.files.set(dir, String(args.document));
          return { path: dir, document: args.document, recovery: null };
        }
        case "project_open": {
          const document = fake.files.get(path);
          if (document === undefined)
            throw { code: "not_found", message: `The folder ${path} no longer exists.` };
          return { path, document, recovery: fake.autosaves.get(path) ?? null };
        }
        case "project_save": {
          if (fake.failNextSave) {
            const message = fake.failNextSave;
            fake.failNextSave = null;
            throw { code: "io", message };
          }
          const previous = fake.files.get(path);
          if (previous !== undefined) {
            stamp += 1000;
            historyOf(path).unshift({
              id: `project-${stamp}.json`,
              kind: "backup",
              name: null,
              savedAt: stamp,
              bytes: previous.length,
              document: previous,
            });
          }
          fake.files.set(path, String(args.document));
          fake.autosaves.delete(path);
          return null;
        }
        case "project_close":
          return null;
        case "project_autosave":
          stamp += 1000;
          fake.autosaves.set(path, { savedAt: stamp, document: String(args.document) });
          return stamp;
        case "project_discard_autosaves":
          fake.autosaves.delete(path);
          return null;
        case "history_list":
          return historyOf(path).map(({ document: _d, ...entry }) => entry);
        case "history_read": {
          const entry = historyOf(path).find((e) => e.id === args.id);
          if (!entry)
            throw { code: "not_found", message: "That version is no longer in the project folder." };
          return entry.document;
        }
        case "version_create": {
          stamp += 1000;
          const entry = {
            id: `version-${stamp}.json`,
            kind: "version" as const,
            name: String(args.name),
            savedAt: stamp,
            bytes: String(args.document).length,
            document: String(args.document),
          };
          historyOf(path).unshift(entry);
          const { document: _d, ...listed } = entry;
          return listed;
        }
        case "version_delete":
          fake.history.set(
            path,
            historyOf(path).filter((e) => e.id !== args.id),
          );
          return null;
        case "asset_import":
          return (args.sources as string[]).map((source): ImportOutcome => {
            const found = fake.sources.get(source);
            if (!found) return { status: "failed", source, message: "Could not read the file" };
            if ("error" in found) return { status: "failed", source, message: found.error };
            const folder = { image: "images", svg: "svg", audio: "audio", font: "fonts" }[found.kind];
            const file = `assets/${folder}/${found.sha256.slice(0, 24)}.${found.mime.split("/")[1] ?? "bin"}`;
            const reused = fake.stored.has(file);
            fake.stored.add(file);
            return { status: "imported", source, asset: { ...found, file, reused } };
          });
        case "assets_missing":
          return (args.files as string[]).filter((f) => !fake.stored.has(f));
        case "assets_cleanup":
          return { files: 0, bytes: 0 };
        case "recent_list":
          return fake.recent.map((p): RecentEntry => ({ ...p, exists: fake.files.has(p.path) }));
        case "recent_touch": {
          const entry = args.entry as RecentProject;
          fake.recent = [entry, ...fake.recent.filter((p) => p.path !== entry.path)];
          return null;
        }
        case "recent_remove":
          fake.recent = fake.recent.filter((p) => p.path !== args.path);
          return null;
        case "voice_key_status":
          return {
            configured: fake.voiceKey !== null,
            hint: fake.voiceKey ? `…${fake.voiceKey.slice(-4)}` : null,
          };
        case "voice_key_set": {
          const key = String(args.key).trim();
          if (key.length < 10)
            throw { code: "invalid_input", message: "That does not look like an API key." };
          fake.voiceKey = key;
          return { configured: true, hint: `…${key.slice(-4)}` };
        }
        case "voice_key_clear":
          fake.voiceKey = null;
          return null;
        case "voice_account":
          voiceGate();
          return { tier: "creator", charactersUsed: 1200, characterLimit: 100000, resetsAt: 1767225600 };
        case "voice_list":
          voiceGate();
          return fake.voices;
        case "voice_preview":
          return new Uint8Array([73, 68, 51, 3]).buffer;
        case "voice_generate": {
          voiceGate();
          const request = args.request as Record<string, unknown>;
          fake.speech.push(request);
          takes += 1;
          const sha = String(takes).padStart(4, "0").repeat(16);
          const file = `assets/audio/${sha.slice(0, 24)}.mp3`;
          fake.stored.add(file);
          return {
            kind: "audio",
            name: String(request.name),
            file,
            mime: "audio/mpeg",
            bytes: 4096,
            sha256: sha,
            width: null,
            height: null,
            reused: false,
          } satisfies ImportedFile;
        }
        case "assistant_key_status":
          return {
            configured: fake.assistantKey !== null,
            hint: fake.assistantKey ? `…${fake.assistantKey.slice(-4)}` : null,
          };
        case "assistant_key_set": {
          const key = String(args.key).trim();
          if (key.length < 10)
            throw { code: "invalid_input", message: "That does not look like an API key." };
          fake.assistantKey = key;
          return { configured: true, hint: `…${key.slice(-4)}` };
        }
        case "assistant_key_clear":
          fake.assistantKey = null;
          return null;
        case "assistant_test":
          if (fake.assistantKey === null)
            throw { code: "auth", message: "Add your Anthropic API key first." };
          return { model: "claude-opus-5-5", displayName: "Claude Opus 5.5" };
        case "assistant_send": {
          if (fake.assistantKey === null)
            throw { code: "auth", message: "Add your Anthropic API key first." };
          const request = structuredClone(args.request) as FakeBackend["assistantRequests"][number];
          fake.assistantRequests.push(request);
          if (fake.assistantFailNext) {
            const error = fake.assistantFailNext;
            fake.assistantFailNext = null;
            throw error;
          }
          const next = fake.assistantReplies.shift();
          if (!next) throw { code: "provider", message: "No fake reply queued." };
          const reply = typeof next === "function" ? next(request.messages) : next;
          return { id: `msg_${String(fake.assistantRequests.length)}`, role: "assistant", ...reply };
        }
        case "llm_key_status": {
          const key = fake.llmKeys[String(args.provider)];
          return { configured: key !== undefined, hint: key ? `…${key.slice(-4)}` : null };
        }
        case "llm_key_set":
          fake.llmKeys[String(args.provider)] = String(args.key);
          return { configured: true, hint: `…${String(args.key).slice(-4)}` };
        case "llm_key_clear":
          delete fake.llmKeys[String(args.provider)];
          return null;
        case "llm_test":
          if (fake.llmKeys[String(args.provider)] === undefined && args.provider !== "custom")
            throw { code: "auth", message: "Add your API key first." };
          return { models: 12, modelFound: true };
        case "llm_send": {
          if (fake.llmKeys[String(args.provider)] === undefined && args.provider !== "custom")
            throw { code: "auth", message: "Add your API key first." };
          const request = structuredClone(args.request) as FakeBackend["assistantRequests"][number];
          fake.llmRequests.push({
            provider: String(args.provider),
            baseUrl: (args.baseUrl as string | null) ?? null,
            model: String(args.model),
            request,
          });
          const next = fake.assistantReplies.shift();
          if (!next) throw { code: "provider", message: "No fake reply queued." };
          const reply = typeof next === "function" ? next(request.messages) : next;
          return { id: `chat_${String(fake.llmRequests.length)}`, role: "assistant", ...reply };
        }
        case "mcp_status":
          return { enabled: fake.mcp.enabled, command: "C:\\Toonix\\toonix.exe", args: ["--mcp-stdio"] };
        case "mcp_enable":
          fake.mcp = {
            enabled: true,
            tools: args.tools as { name: string }[],
            instructions: String(args.instructions),
          };
          return { enabled: true, command: "C:\\Toonix\\toonix.exe", args: ["--mcp-stdio"] };
        case "mcp_disable":
          fake.mcp = { ...fake.mcp, enabled: false };
          return { enabled: false, command: "C:\\Toonix\\toonix.exe", args: ["--mcp-stdio"] };
        case "mcp_respond":
          return null;
        case "claude_code_status":
          return fake.claudeCode;
        case "claude_code_send": {
          const request = args.request as Record<string, unknown>;
          fake.claudeCodeRequests.push(request);
          if (!fake.claudeCodeRun) throw { code: "provider", message: "No fake Claude Code run." };
          return fake.claudeCodeRun(request);
        }
        case "claude_code_stop":
          return null;
        default:
          // Window and event plugin calls (title, listeners) succeed silently.
          return cmd.startsWith("plugin:") ? 1 : undefined;
      }
    },
    { shouldMockEvents: true },
  );
  return fake;
}

export function imageSource(name: string, sha: string, width = 400, height = 300): FakeSource {
  return {
    kind: "image",
    name,
    mime: "image/png",
    bytes: 2048,
    sha256: sha.repeat(64).slice(0, 64),
    width,
    height,
  };
}
