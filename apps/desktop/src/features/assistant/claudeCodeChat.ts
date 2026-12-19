/**
 * The panel chat, whichever way it reaches Claude: the Anthropic API with the user's key
 * (assistantSession.sendMessage) or the user's own Claude Code on their Claude plan (here).
 *
 * Through Claude Code, the backend starts a locked-down `claude -p` whose only tools are Toonix's, over
 * the MCP connection (claude_code.rs). Its tool calls arrive like any Claude app's and run through
 * `runTool`; this module marks them as belonging to the request (one undo step, no "Claude app" notice),
 * shows Claude's text as it streams, and continues the same Claude Code session on follow-ups.
 */
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { backend, errorMessage, isDesktop, type ClaudeCodeStatus } from "../../platform/backend";
import { useSession } from "../../stores/session";
import {
  addItem,
  bindEditor,
  makeRunId,
  projectBlock,
  sendMessage,
  setLastRun,
  shortLabel,
  stopAssistant,
  SYSTEM_PROMPT,
  useAssistant,
  useAssistantPrefs,
} from "./assistantSession";
import { setChatRun, setMcpEnabled, useMcp } from "./mcpBridge";

const CLAUDE_CODE_PROMPT = `${SYSTEM_PROMPT}

You are running through the user's Claude Code, inside Toonix's assistant panel. Your only tools are Toonix's (named mcp__toonix__…); you have no files, shell or web access, and do not need them.`;

interface ClaudeCodeInfo {
  status: ClaudeCodeStatus | null;
  checking: boolean;
}

export const useClaudeCode = create<ClaudeCodeInfo>()(() => ({ status: null, checking: false }));

/** Looks for the user's Claude Code (version check). */
export async function refreshClaudeCode(): Promise<void> {
  if (useClaudeCode.getState().checking) return;
  useClaudeCode.setState({ checking: true });
  try {
    useClaudeCode.setState({ status: await backend.claudeCodeStatus(), checking: false });
  } catch {
    useClaudeCode.setState({ status: { installed: false, version: null }, checking: false });
  }
}

let current: string | null = null;

async function sendViaClaudeCode(request: string): Promise<void> {
  const project = useSession.getState().project;
  if (!project) return;
  const editor = project.editor;
  bindEditor(editor);
  const runId = makeRunId().replace("ai:", "cc:");
  addItem({ kind: "user", text: request });
  useAssistant.setState({ phase: "thinking", stopping: false });
  current = runId;
  setChatRun({ id: runId, label: shortLabel(request) });

  // Claude's text, as it streams.
  const unlisten = isDesktop()
    ? await listen<{ runId: string; text: string }>("claude-code-text", (event) => {
        if (event.payload.runId === runId) addItem({ kind: "assistant", text: event.payload.text });
      })
    : null;
  try {
    if (useMcp.getState().status?.enabled !== true && !(await setMcpEnabled(true))) {
      addItem({
        kind: "notice",
        tone: "error",
        text: useMcp.getState().error ?? "Could not turn on the connection for Claude Code.",
      });
      return;
    }
    const reply = await backend.claudeCodeSend({
      runId,
      message: `${projectBlock(editor.document)}\n\n${request}`,
      sessionId: useAssistant.getState().claudeSession,
      systemPrompt: CLAUDE_CODE_PROMPT,
    });
    if (reply.sessionId) useAssistant.setState({ claudeSession: reply.sessionId });
    if (reply.isError && !reply.stopped) {
      addItem({
        kind: "notice",
        tone: "error",
        text: reply.result || "Claude Code could not finish this request.",
      });
    }
  } catch (error) {
    addItem({ kind: "notice", tone: "error", text: errorMessage(error) });
  } finally {
    unlisten?.();
    setChatRun(null);
    current = null;
    if (useAssistant.getState().stopping) addItem({ kind: "notice", tone: "info", text: "Stopped." });
    if (editor.history.at(-1)?.coalesceKey === runId) setLastRun(runId);
    useAssistant.setState({ phase: "idle", stopping: false });
  }
}

/** Sends the panel's message the way the user chose in Settings → Assistant. */
export function sendChat(text: string): Promise<void> {
  const request = text.trim();
  if (!request || useAssistant.getState().phase !== "idle") return Promise.resolve();
  return useAssistantPrefs.getState().chatVia === "claudeCode"
    ? sendViaClaudeCode(request)
    : sendMessage(request);
}

/** The panel's Stop button. */
export function stopChat(): void {
  stopAssistant();
  if (current) void backend.claudeCodeStop(current).catch(() => undefined);
}
