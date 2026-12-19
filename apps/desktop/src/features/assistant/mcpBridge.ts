/**
 * "Let Claude apps use Toonix": the window's half of the MCP connection (see src-tauri/src/mcp.rs).
 *
 * When it is on, Claude Desktop or Claude Code can call the same tools as the in-app assistant, using
 * the user's Claude plan instead of an API key. Each call arrives as an `mcp-call` event and runs
 * through `runTool`: the same validation and confirmations, listed in the Assistant panel's activity,
 * and calls that come close together merge into one undo step, which "Undo AI changes" takes back.
 */
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { appWindow } from "../../platform/appWindow";
import { backend, errorMessage, isDesktop, type McpStatus } from "../../platform/backend";
import { useSession } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { toast, useOverlays } from "../../ui/overlays";
import { addItem, setLastRun, updateActivity, useAssistantPrefs } from "./assistantSession";
import { describeCall, runTool, toolDefinitions } from "./assistantTools";
import { projectSummary } from "./projectContext";

/** Calls further apart than this start a new undo step. */
export const RUN_GAP_MS = 2 * 60 * 1000;

export const MCP_INSTRUCTIONS = `Toonix is a desktop studio for 2D animation and storytelling, open on the user's computer. These tools edit the project open in Toonix.

- Call get_project_summary first, and again after big changes: it returns the project's IDs, scenes, characters, script and the scene on screen. Never invent IDs.
- Lengths are project pixels, angles degrees, colours #rrggbb; (0,0) is the top-left of the frame and y grows downward. Time is in frames at the project fps.
- Every tool is validated; a failed call changes nothing and says why, so fix the input and retry.
- Deleting things, replacing the script or a chosen voice, and generating voiceover ask the user to confirm in Toonix. If they decline, do not retry.
- Call show_scene after working on a scene that is not on screen. The user can undo your recent changes in one step.
- Toonix does not have lip-sync yet; do not claim it does.`;

const SUMMARY_TOOL = {
  name: "get_project_summary",
  description:
    "Returns a summary of the project open in Toonix: settings, what is on screen and selected, scenes, characters, assets, script blocks with their IDs, and usually the active scene in full. Read-only.",
  input_schema: { type: "object", properties: {}, additionalProperties: false },
};

/** The tools Claude apps see: the assistant's tools plus the project summary (sent inline in the panel). */
export function mcpTools() {
  return [SUMMARY_TOOL, ...toolDefinitions()];
}

interface McpCall {
  id: number;
  name: string;
  arguments: unknown;
}

interface McpResult {
  content: { type: "text"; text: string }[];
  isError: boolean;
}

const text = (value: string, isError = false): McpResult => ({
  content: [{ type: "text", text: value }],
  isError,
});

let run: { id: string; at: number } | null = null;
/** The panel chat running through Claude Code: its tool calls belong to that request. */
let chatRun: { id: string; label: string } | null = null;

export function setChatRun(next: { id: string; label: string } | null): void {
  chatRun = next;
}

function currentRunId(): { id: string; fresh: boolean } {
  if (chatRun) return { id: chatRun.id, fresh: false };
  const now = Date.now();
  if (run && now - run.at < RUN_GAP_MS) {
    run.at = now;
    return { id: run.id, fresh: false };
  }
  run = { id: `mcp:${now.toString(36)}:${Math.random().toString(36).slice(2, 8)}`, at: now };
  return { id: run.id, fresh: true };
}

/** Runs one tool call from a Claude app. Never throws. */
export async function handleMcpCall(call: Pick<McpCall, "name" | "arguments">): Promise<McpResult> {
  const project = useSession.getState().project;
  if (!project) return text("No project is open in Toonix. Ask the user to open or create one.", true);
  const editor = project.editor;

  if (call.name === "get_project_summary") {
    const s = useStudio.getState();
    return text(
      projectSummary(editor.document, {
        activeSceneId: s.activeSceneId,
        editingCharacterId: s.editingCharacterId,
        selectedNodeIds: s.selectedNodeIds,
        frame: s.frame,
      }),
    );
  }

  const { id, fresh } = currentRunId();
  if (fresh) {
    addItem({ kind: "notice", tone: "info", text: "Your Claude app is making changes." });
    toast(
      "info",
      "Claude is editing your project",
      "From your Claude app. Open the assistant (Ctrl+J) to follow along.",
    );
  }
  const row = addItem({ kind: "activity", label: describeCall(call.name), status: "running", detail: "" });
  // A confirmation may open: bring Toonix forward so the user sees it.
  const unsubscribe = useOverlays.subscribe((state, previous) => {
    if (state.ask && !previous.ask) void appWindow.focus().catch(() => undefined);
  });
  try {
    const outcome = await runTool(call.name, call.arguments ?? {}, {
      editor,
      runId: id,
      label: chatRun?.label ?? "Claude app changes",
    });
    updateActivity(row, {
      status: outcome.status,
      label: outcome.summary,
      detail: outcome.isError ? outcome.content : "",
    });
    if (editor.history.at(-1)?.coalesceKey === id) setLastRun(id);
    return text(outcome.content, outcome.isError);
  } finally {
    unsubscribe();
  }
}

// ---------------------------------------------------------------------------------------- Connection

interface McpState {
  status: McpStatus | null;
  error: string | null;
  busy: boolean;
}

export const useMcp = create<McpState>()(() => ({ status: null, error: null, busy: false }));

export async function refreshMcp(): Promise<void> {
  try {
    useMcp.setState({ status: await backend.mcpStatus(), error: null });
  } catch (error) {
    useMcp.setState({ status: null, error: errorMessage(error) });
  }
}

/** Turns the connection on or off, and remembers the choice for the next start. */
export async function setMcpEnabled(on: boolean): Promise<boolean> {
  useMcp.setState({ busy: true });
  try {
    const status = on ? await backend.mcpEnable(mcpTools(), MCP_INSTRUCTIONS) : await backend.mcpDisable();
    useMcp.setState({ status, error: null, busy: false });
    useAssistantPrefs.getState().setMcpEnabled(on);
    return true;
  } catch (error) {
    useMcp.setState({ error: errorMessage(error), busy: false });
    return false;
  }
}

/**
 * Listens for tool calls from Claude apps and, if the user left the connection on, turns it back on.
 * Called once by App; returns a cleanup function.
 */
export function startMcpBridge(): () => void {
  if (!isDesktop()) return () => undefined;
  let stopped = false;
  let unlisten: (() => void) | null = null;
  void listen<McpCall>("mcp-call", (event) => {
    const call = event.payload;
    void handleMcpCall(call).then((result) =>
      backend.mcpRespond(call.id, result).catch((error: unknown) => {
        console.warn("Could not answer a Claude app's call:", error);
      }),
    );
  }).then((fn) => {
    if (stopped) fn();
    else unlisten = fn;
  });
  if (useAssistantPrefs.getState().mcpEnabled) void setMcpEnabled(true);
  else void refreshMcp();
  return () => {
    stopped = true;
    unlisten?.();
  };
}
