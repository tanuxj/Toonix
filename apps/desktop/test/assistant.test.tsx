import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useDialogs } from "../src/app/dialogs";
import { createProject as newDocument, randomIds, type ProjectDocument } from "@toonix/core";
import { emit } from "@tauri-apps/api/event";
import { toolDefinitions } from "../src/features/assistant/assistantTools";
import { handleMcpCall, RUN_GAP_MS } from "../src/features/assistant/mcpBridge";
import { useAssistant, useAssistantPrefs } from "../src/features/assistant/assistantSession";
import { projectSummary, SUMMARY_LIMIT } from "../src/features/assistant/projectContext";
import { requireEditor } from "../src/stores/session";
import { createProject, editorDoc, useAppHarness } from "./harness";
import type { FakeReply } from "./fakeBackend";

const h = useAppHarness();

const KEY = "sk-ant-test-0123456789abcdef";

type Block = Record<string, unknown>;
type Message = { role: string; content: Block[] };

function lastUserBlocks(messages: unknown[]): Block[] {
  const last = messages.at(-1) as Message;
  expect(last.role).toBe("user");
  return last.content;
}

function toolUse(id: string, name: string, input: unknown): FakeReply {
  return { content: [{ type: "tool_use", id, name, input }], stop_reason: "tool_use" };
}

function say(text: string): FakeReply {
  return { content: [{ type: "text", text }], stop_reason: "end_turn" };
}

async function openPanel() {
  fireEvent.click(screen.getByRole("button", { name: "Assistant" }));
  return screen.findByRole("complementary", { name: "Assistant" });
}

async function send(panel: HTMLElement, text: string) {
  const input = await within(panel).findByRole("textbox", { name: /^Message / });
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
}

function sceneNamed(name: string) {
  return Object.values(editorDoc().scenes).find((s) => s.name === name);
}

describe("Assistant", () => {
  it("asks for a key first, saves it in the credential store and tests the connection", async () => {
    await createProject("Keys");
    const panel = await openPanel();
    fireEvent.click(await within(panel).findByRole("button", { name: "Add API key" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(within(dialog).getByRole("tab", { name: "Assistant" }).getAttribute("aria-selected")).toBe("true");

    const input = await within(dialog).findByLabelText<HTMLInputElement>("Anthropic API key");
    expect(input.type).toBe("password");
    fireEvent.change(input, { target: { value: KEY } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save key" }));
    const connected = await within(dialog).findByRole("status", { name: "Anthropic connection" });
    expect(connected.textContent).toContain("Claude Opus 5.5");
    expect(h.fake.assistantKey).toBe(KEY);
    expect(input.value).toBe("");
    expect(JSON.stringify(editorDoc())).not.toContain(KEY);
    const stored = Object.keys(localStorage)
      .map((k) => localStorage.getItem(k))
      .join("\n");
    expect(stored).not.toContain(KEY);

    fireEvent.change(within(dialog).getByLabelText("Thinking"), { target: { value: "high" } });
    expect(useAssistantPrefs.getState().effort).toBe("high");

    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove key" }));
    await waitFor(() => {
      expect(h.fake.assistantKey).toBeNull();
    });
    act(() => {
      useAssistantPrefs.setState({ effort: "medium" });
    });
  });

  it("runs Claude's tool calls through commands, reports each one and undoes the whole request at once", async () => {
    h.fake.assistantKey = KEY;
    await createProject("Story");
    let toolResult: Block | undefined;
    h.fake.assistantReplies = [
      {
        content: [
          { type: "thinking", thinking: "", signature: "sig" },
          { type: "text", text: "Adding two scenes." },
          { type: "tool_use", id: "t1", name: "scene_create", input: { name: "Bedroom" } },
          {
            type: "tool_use",
            id: "t2",
            name: "scene_create",
            input: { name: "Kitchen", durationFrames: 48 },
          },
        ],
        stop_reason: "tool_use",
      },
      (messages) => {
        toolResult = lastUserBlocks(messages)[0];
        return say("Added Bedroom and Kitchen.");
      },
    ];
    const panel = await openPanel();
    await send(panel, "Add a bedroom and a kitchen scene");
    await within(panel).findByText("Added Bedroom and Kitchen.");

    expect(sceneNamed("Bedroom")).toBeTruthy();
    expect(sceneNamed("Kitchen")?.durationFrames).toBe(48);
    expect(within(panel).getAllByText("Create scene")).toHaveLength(2);

    // What Claude was sent: the command tools (minus file-path ones), the project summary, the request.
    const first = h.fake.assistantRequests[0];
    if (!first) throw new Error("nothing sent");
    const names = first.tools.map((t) => t.name);
    expect(names).toContain("scene_create");
    expect(names).toContain("get_scene_details");
    expect(names).not.toContain("asset_add");
    expect(names).not.toContain("asset_relink");
    expect(first.effort).toBe("medium");
    const [summary, request] = lastUserBlocks(first.messages);
    expect(String(summary?.text)).toContain("<project>");
    expect(String(summary?.text)).toContain('"name":"Story"');
    expect(request?.text).toBe("Add a bedroom and a kitchen scene");

    // Results went back with the call IDs, and the thinking block was returned unchanged.
    expect(toolResult).toMatchObject({ type: "tool_result", tool_use_id: "t1" });
    const second = h.fake.assistantRequests[1];
    const replay = (second?.messages[1] as Message).content[0];
    expect(replay).toEqual({ type: "thinking", thinking: "", signature: "sig" });
    expect(lastUserBlocks(second?.messages ?? []).map((b) => b.tool_use_id)).toEqual(["t1", "t2"]);

    // Both scenes are one undo step from the assistant.
    const top = requireEditor().history.at(-1);
    expect(top?.source).toBe("ai");
    fireEvent.click(within(panel).getByRole("button", { name: "Undo AI changes" }));
    expect(sceneNamed("Bedroom")).toBeUndefined();
    expect(sceneNamed("Kitchen")).toBeUndefined();
  });

  it("returns invalid calls as errors so Claude can fix them, and sends an unchanged project only once", async () => {
    h.fake.assistantKey = KEY;
    await createProject("Errors");
    const sceneId = editorDoc().sceneOrder[0];
    let error: Block | undefined;
    h.fake.assistantReplies = [
      toolUse("bad", "scene_update", { sceneId, durationFrames: -5 }),
      (messages) => {
        error = lastUserBlocks(messages)[0];
        return toolUse("good", "scene_rename", { sceneId, name: "Opening" });
      },
      say("Renamed it."),
      say("Nothing else to do."),
    ];
    const panel = await openPanel();
    await send(panel, "Rename the scene to Opening");
    await within(panel).findByText("Renamed it.");
    expect(error).toMatchObject({ type: "tool_result", tool_use_id: "bad", is_error: true });
    expect(String(error?.content)).toMatch(/Invalid input/);
    expect(editorDoc().scenes[sceneId as keyof ProjectDocument["scenes"]]?.name).toBe("Opening");

    // The project changed, so the next message carries a new summary; then an unchanged one is skipped.
    await send(panel, "Anything else?");
    await within(panel).findByText("Nothing else to do.");
    const fourth = h.fake.assistantRequests[3];
    expect(String(lastUserBlocks(fourth?.messages ?? [])[0]?.text)).toContain("Opening");
  });

  it("asks before destructive changes and tells Claude when the user declines", async () => {
    h.fake.assistantKey = KEY;
    await createProject("Careful");
    const editor = requireEditor();
    editor.execute("scene.create", { name: "Extra" });
    const extra = sceneNamed("Extra");
    let declined: Block | undefined;
    h.fake.assistantReplies = [
      toolUse("del", "scene_delete", { sceneId: extra?.id }),
      (messages) => {
        declined = lastUserBlocks(messages)[0];
        return say("Okay, I left it.");
      },
    ];
    const panel = await openPanel();
    await send(panel, "Delete the extra scene");
    const ask = await screen.findByRole("dialog", { name: "Delete scene" });
    expect(ask.textContent).toContain("the scene “Extra”");
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    await within(panel).findByText("Okay, I left it.");
    expect(declined).toMatchObject({ is_error: true });
    expect(String(declined?.content)).toContain("declined");
    expect(sceneNamed("Extra")).toBeTruthy();
    expect(within(panel).getByText("You declined")).toBeTruthy();
  });

  it("shows API errors and keeps the conversation usable", async () => {
    h.fake.assistantKey = KEY;
    await createProject("Busy");
    h.fake.assistantFailNext = {
      code: "rate_limited",
      message: "Claude is busy or the rate limit was reached.",
    };
    const panel = await openPanel();
    await send(panel, "Hello");
    expect((await within(panel).findByRole("alert")).textContent).toContain("rate limit");

    h.fake.assistantReplies = [say("Hi! What should we make?")];
    await send(panel, "Hello again");
    await within(panel).findByText("Hi! What should we make?");
    // The failed turn and the new one were merged into one user message, as the API expects.
    const retry = h.fake.assistantRequests[1];
    expect(retry?.messages).toHaveLength(1);
    expect(
      lastUserBlocks(retry?.messages ?? []).filter((b) => b.text === "Hello" || b.text === "Hello again"),
    ).toHaveLength(2);
  });
});

describe("Claude apps and Claude Code", () => {
  const SESSION = "4ada118a-edbb-4c55-941a-aad7910a3947";

  it("chats through the user's Claude Code without an API key, as one undoable request", async () => {
    h.fake.assistantKey = null;
    act(() => {
      useAssistantPrefs.setState({ chatVia: "claudeCode" });
    });
    await createProject("Plan");
    h.fake.claudeCodeRun = async (request) => {
      // What the backend does: stream Claude's text, and run its tool calls over MCP.
      await emit("claude-code-text", { runId: request.runId, text: "Adding a garden." });
      const result = await handleMcpCall({ name: "scene_create", arguments: { name: "Garden" } });
      expect(result.isError).toBe(false);
      await handleMcpCall({ name: "scene_create", arguments: { name: "Gate" } });
      return { sessionId: SESSION, result: "Added Garden and Gate.", isError: false, stopped: false };
    };
    const panel = await openPanel();
    await send(panel, "Add a garden and a gate");
    await within(panel).findByText("Adding a garden.");
    await waitFor(() => {
      expect(useAssistant.getState().phase).toBe("idle");
    });
    expect(sceneNamed("Garden")).toBeTruthy();
    expect(sceneNamed("Gate")).toBeTruthy();
    expect(within(panel).getAllByText("Create scene")).toHaveLength(2);
    expect(within(panel).queryByText("Your Claude app is making changes.")).toBeNull();
    // The connection was turned on for it, and the message carried the project summary.
    expect(h.fake.mcp.enabled).toBe(true);
    const first = h.fake.claudeCodeRequests[0];
    expect(String(first?.message)).toContain("<project>");
    expect(String(first?.message)).toContain("Add a garden and a gate");
    expect(first?.sessionId).toBeNull();
    expect(String(first?.systemPrompt)).toContain("mcp__toonix");

    fireEvent.click(within(panel).getByRole("button", { name: "Undo AI changes" }));
    expect(sceneNamed("Garden")).toBeUndefined();
    expect(sceneNamed("Gate")).toBeUndefined();

    // A follow-up continues the same Claude Code session.
    h.fake.claudeCodeRun = () =>
      Promise.resolve({ sessionId: SESSION, result: "Nothing else.", isError: false, stopped: false });
    await send(panel, "Thanks");
    await waitFor(() => {
      expect(h.fake.claudeCodeRequests[1]?.sessionId).toBe(SESSION);
    });
  });

  it("chats with another provider: key, model, the same tools and one undo", async () => {
    await createProject("Other");
    act(() => {
      useDialogs.getState().show("assistantSettings");
    });
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    fireEvent.change(await within(dialog).findByLabelText("Service"), { target: { value: "deepseek" } });
    // The provider's own section: a model suggestion, then the key goes to the credential store.
    expect(await within(dialog).findByDisplayValue("deepseek-chat")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("API key"), {
      target: { value: "sk-deepseek-0123456789" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save key" }));
    await within(dialog).findByText(/Connected · 12 models/);
    expect(h.fake.llmKeys["deepseek"]).toBe("sk-deepseek-0123456789");
    expect(h.fake.assistantKey).toBeNull();
    expect(document.body.textContent).not.toContain("sk-deepseek-0123456789");
    fireEvent.change(within(dialog).getByLabelText("Model"), { target: { value: "deepseek-reasoner" } });
    fireEvent.keyDown(dialog, { key: "Escape" });

    h.fake.assistantReplies = [toolUse("c1", "scene_create", { name: "Harbor" }), say("Added Harbor.")];
    const panel = await openPanel();
    await send(panel, "Add a harbor");
    await within(panel).findByText("Added Harbor.");
    expect(sceneNamed("Harbor")).toBeTruthy();
    expect(h.fake.assistantRequests).toHaveLength(0); // nothing went to Anthropic
    expect(h.fake.llmRequests[0]).toMatchObject({
      provider: "deepseek",
      baseUrl: null,
      model: "deepseek-reasoner",
    });
    expect(within(panel).getByText(/with DeepSeek\./)).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Undo AI changes" }));
    expect(sceneNamed("Harbor")).toBeUndefined();
  });

  it("asks to finish setting up a provider that has no key, and a local one only needs an address", async () => {
    await createProject("Setup");
    act(() => {
      useAssistantPrefs.setState({ provider: "openai" });
    });
    const panel = await openPanel();
    await within(panel).findByText("Connect an AI model");
    expect(within(panel).queryByRole("textbox")).toBeNull();
    act(() => {
      useAssistantPrefs.setState({ provider: "custom", customUrl: "http://localhost:11434/v1" });
    });
    h.fake.assistantReplies = [say("Hello from the local model.")];
    await send(panel, "Hi");
    await within(panel).findByText("Hello from the local model.");
    expect(h.fake.llmRequests[0]).toMatchObject({
      provider: "custom",
      baseUrl: "http://localhost:11434/v1",
      model: "llama3.1:8b",
    });
  });

  it("says when Claude Code is not installed", async () => {
    h.fake.claudeCode = { installed: false, version: null };
    act(() => {
      useAssistantPrefs.setState({ chatVia: "claudeCode" });
    });
    await createProject("Missing");
    const panel = await openPanel();
    await within(panel).findByText("Claude Code not found");
    expect(within(panel).queryByRole("textbox", { name: "Message Claude" })).toBeNull();
  });

  it("turns on the connection for Claude apps and shows how to set them up", async () => {
    await createProject("Apps");
    act(() => {
      useDialogs.getState().show("assistantSettings");
    });
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    fireEvent.click(await within(dialog).findByLabelText("Let Claude apps on this computer use Toonix"));
    await within(dialog).findByText("Ready for Claude apps");
    expect(h.fake.mcp.tools.map((t) => t.name)).toContain("get_project_summary");
    expect(h.fake.mcp.tools.map((t) => t.name)).toContain("scene_create");
    expect(h.fake.mcp.instructions).toContain("get_project_summary");
    const config = within(dialog).getByLabelText("Claude Desktop configuration").textContent;
    expect(JSON.parse(config)).toEqual({
      mcpServers: { toonix: { command: "C:\\Toonix\\toonix.exe", args: ["--mcp-stdio"] } },
    });
    expect(within(dialog).getByLabelText("Claude Code command").textContent).toBe(
      "claude mcp add toonix -- C:\\Toonix\\toonix.exe --mcp-stdio",
    );
    expect(useAssistantPrefs.getState().mcpEnabled).toBe(true);

    // With no key, the panel offers to chat here through Claude Code instead.
    fireEvent.keyDown(dialog, { key: "Escape" });
    h.fake.assistantKey = null;
    const panel = await openPanel();
    await within(panel).findByText("Connected to your Claude apps");
    fireEvent.click(within(panel).getByRole("button", { name: "Chat here with my Claude Code" }));
    await within(panel).findByRole("textbox", { name: /^Message / });
    expect(useAssistantPrefs.getState().chatVia).toBe("claudeCode");
  });

  it("runs a Claude app's calls with a notice, reads the project, and groups close calls into one undo", async () => {
    await createProject("External");
    const summary = await handleMcpCall({ name: "get_project_summary", arguments: {} });
    expect(summary.content[0]?.text).toContain('"name":"External"');

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await handleMcpCall({ name: "scene_create", arguments: { name: "One" } });
      await handleMcpCall({ name: "scene_create", arguments: { name: "Two" } });
      vi.setSystemTime(Date.now() + RUN_GAP_MS + 1000);
      await handleMcpCall({ name: "scene_create", arguments: { name: "Three" } });
    } finally {
      vi.useRealTimers();
    }
    const bad = await handleMcpCall({ name: "scene_update", arguments: { sceneId: "nope" } });
    expect(bad.isError).toBe(true);
    const items = useAssistant.getState().items;
    expect(items.filter((i) => i.kind === "notice")).toHaveLength(2);
    // "Three" is its own step; undoing it leaves One and Two, which go together.
    act(() => {
      requireEditor().undo();
    });
    expect(sceneNamed("Three")).toBeUndefined();
    expect(sceneNamed("Two")).toBeTruthy();
    act(() => {
      requireEditor().undo();
    });
    expect(sceneNamed("One")).toBeUndefined();
  });

  it("tells a Claude app when no project is open", async () => {
    const result = await handleMcpCall({ name: "scene_create", arguments: {} });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("No project is open");
  });
});

describe("Assistant context", () => {
  it("summarizes the project with IDs and stays under its size limit", () => {
    const doc = newDocument({
      name: "Big",
      now: "2026-12-19T00:00:00.000Z",
      ids: randomIds,
      appVersion: "test",
    });
    const sceneId = doc.sceneOrder[0] ?? "";
    const view = { activeSceneId: sceneId, editingCharacterId: null, selectedNodeIds: [], frame: 0 };
    const text = projectSummary(doc, view);
    expect(text).toContain(sceneId);
    expect(text).toContain("Active scene in full");

    const blocks = Array.from({ length: 3000 }, (_, i) => ({
      id: `scriptBlock_${String(i).padStart(8, "0")}`,
      kind: "action" as const,
      text: "A long line of action that keeps going. ".repeat(5),
      speaker: "",
      characterId: null,
      sceneId: null,
      direction: "",
      seconds: null,
    }));
    const big = { ...doc, script: { source: "x".repeat(10_000), blocks } } as unknown as ProjectDocument;
    const capped = projectSummary(big, view);
    expect(capped.length).toBeLessThan(SUMMARY_LIMIT + 1000);
    expect(capped).toContain("too long to include");
  });

  it("offers every tool with a valid name and an object schema", () => {
    for (const tool of toolDefinitions()) {
      expect(tool.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
      expect(tool.input_schema.type).toBe("object");
    }
  });
});
