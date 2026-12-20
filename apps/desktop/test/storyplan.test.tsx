import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useAssistantPrefs } from "../src/features/assistant/assistantSession";
import { startBlankPlan, usePlan } from "../src/features/storyplan/planStore";
import { requireEditor } from "../src/stores/session";
import type { FakeReply } from "./fakeBackend";
import { createProject, editorDoc, useAppHarness } from "./harness";

const h = useAppHarness();

const KEY = "sk-ant-test-0123456789abcdef";

type Block = Record<string, unknown>;

const toolUse = (id: string, name: string, input: unknown): FakeReply => ({
  content: [{ type: "tool_use", id, name, input }],
  stop_reason: "tool_use",
});
const say = (text: string): FakeReply => ({ content: [{ type: "text", text }], stop_reason: "end_turn" });

const PLAN = {
  title: "The Message",
  logline: "A boy wakes up, checks his phone and runs out of his room.",
  structure: [{ beat: "Setup", summary: "Morning" }],
  cast: [{ key: "boy", name: "Leo", look: { top: "#e0653a" } }],
  scenes: [
    {
      key: "wake",
      title: "Wake up",
      summary: "Leo wakes.",
      durationSec: 5,
      setting: "room",
      cast: [{ who: "boy", x: 0.4, y: 0.85 }],
      actions: [{ who: "boy", kind: "wave", startSec: 1, durationSec: 1 }],
      dialogue: [{ who: "boy", text: "Five more minutes." }],
      audio: [{ kind: "ambient", description: "Birds outside" }],
    },
    {
      key: "run",
      title: "Run outside",
      durationSec: 4,
      setting: "street",
      cast: [{ who: "boy", x: 0.1, y: 0.85 }],
      actions: [{ who: "boy", kind: "run", startSec: 0.5, durationSec: 3, toX: 0.9 }],
    },
  ],
};

async function openPanel() {
  fireEvent.click(screen.getByRole("button", { name: "Assistant" }));
  return screen.findByRole("complementary", { name: "Assistant" });
}

async function send(panel: HTMLElement, text: string) {
  const input = await within(panel).findByRole("textbox", { name: /^Message / });
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
}

const sceneNames = () => editorDoc().sceneOrder.map((id) => editorDoc().scenes[id]?.name);

describe("Story plan", () => {
  it("shows the assistant's plan for review, builds it only when applied, and undoes in one step", async () => {
    h.fake.assistantKey = KEY;
    await createProject("Plan");
    h.fake.assistantReplies = [
      toolUse("p1", "propose_story_plan", PLAN),
      say("The plan is open for you to review."),
    ];
    const panel = await openPanel();
    await send(panel, "Plan a cartoon about a boy who gets a message");

    const dialog = await screen.findByRole("dialog", { name: "Story plan" });
    // Nothing is built yet.
    expect(sceneNames()).toEqual(["Scene 1"]);
    expect(Object.keys(editorDoc().characters)).toHaveLength(0);
    expect(within(dialog).getByDisplayValue("The Message")).toBeTruthy();
    expect(within(dialog).getByText(/2 new/)).toBeTruthy();

    // The user edits a line of dialogue before applying.
    fireEvent.click(within(dialog).getByRole("button", { name: /Wake up/ }));
    const line = within(dialog).getByDisplayValue("Five more minutes.");
    fireEvent.change(line, { target: { value: "Just one more minute." } });

    fireEvent.click(within(dialog).getByRole("button", { name: "Apply plan" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Story plan" })).toBeNull();
    });

    const doc = editorDoc();
    expect(sceneNames()).toEqual(["Wake up", "Run outside"]);
    expect(Object.values(doc.characters).map((c) => c.name)).toEqual(["Leo"]);
    expect(doc.script.source).toContain("Leo: Just one more minute.");
    expect(doc.storyPlan?.scenes.map((s) => s.sceneId)).toEqual(doc.sceneOrder);
    // Real, editable objects: the first scene has its backdrop, the character and keyframes.
    const wake = doc.scenes[doc.sceneOrder[0] as never];
    expect(Object.values(wake?.nodes ?? {}).map((n) => n.name)).toEqual(
      expect.arrayContaining(["Backdrop", "Leo"]),
    );
    expect(Object.values(wake?.audioTracks ?? {}).map((t) => t.name)).toContain("Birds outside");
    expect(usePlan.getState().draft).toBeNull();

    // One undo takes the whole plan back.
    act(() => {
      requireEditor().undo();
    });
    expect(sceneNames()).toEqual(["Scene 1"]);
    expect(Object.keys(editorDoc().characters)).toHaveLength(0);
  });

  it("sends a plan the assistant got wrong back as an error and shows nothing", async () => {
    h.fake.assistantKey = KEY;
    await createProject("Bad plan");
    let result: Block | undefined;
    h.fake.assistantReplies = [
      toolUse("p1", "propose_story_plan", {
        ...PLAN,
        scenes: [{ ...PLAN.scenes[0], actions: [{ who: "ghost", kind: "walk", startSec: 1 }] }],
      }),
      (messages) => {
        const last = messages.at(-1) as { content: Block[] };
        result = last.content[0];
        return say("I will fix that.");
      },
    ];
    const panel = await openPanel();
    await send(panel, "Plan a story");
    await waitFor(() => {
      expect(result).toBeDefined();
    });
    expect(result?.is_error).toBe(true);
    expect(String(result?.content)).toContain("ghost");
    expect(screen.queryByRole("dialog", { name: "Story plan" })).toBeNull();
    expect(usePlan.getState().draft).toBeNull();
  });

  it("redoes one scene: the others are left exactly as they were", async () => {
    h.fake.assistantKey = KEY;
    await createProject("Redo");
    h.fake.assistantReplies = [toolUse("p1", "propose_story_plan", PLAN), say("Plan ready.")];
    const panel = await openPanel();
    await send(panel, "Plan a story");
    const first = await screen.findByRole("dialog", { name: "Story plan" });
    fireEvent.click(within(first).getByRole("button", { name: "Apply plan" }));
    await waitFor(() => {
      expect(sceneNames()).toEqual(["Wake up", "Run outside"]);
    });
    const runBefore = JSON.stringify(editorDoc().scenes[editorDoc().sceneOrder[1] as never]);
    const characters = Object.keys(editorDoc().characters);

    // The assistant rewrites only the first scene.
    const rewritten = {
      ...PLAN.scenes[0],
      summary: "Leo grumbles and stretches.",
      dialogue: [{ who: "boy", text: "Ugh, morning." }],
    };
    h.fake.assistantReplies = [
      toolUse("p2", "propose_scene_rewrite", { sceneKey: "wake", scene: rewritten }),
      say("New version of the first scene is ready."),
    ];
    await send(panel, "Make the first scene grumpier");
    const second = await screen.findByRole("dialog", { name: "Story plan" });
    const wakeCard = within(second)
      .getByRole("button", { name: /Wake up/ })
      .closest("li");
    const runCard = within(second)
      .getByRole("button", { name: /Run outside/ })
      .closest("li");
    expect(within(wakeCard as HTMLElement).getByText("Will be rebuilt")).toBeTruthy();
    expect(within(runCard as HTMLElement).getByText("Already built")).toBeTruthy();

    fireEvent.click(within(second).getByRole("button", { name: "Apply plan" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Story plan" })).toBeNull();
    });
    const doc = editorDoc();
    expect(sceneNames()).toEqual(["Wake up", "Run outside"]);
    expect(JSON.stringify(doc.scenes[doc.sceneOrder[1] as never])).toBe(runBefore);
    expect(doc.script.source).toContain("Ugh, morning.");
    expect(doc.script.source).not.toContain("Five more minutes.");
    expect(Object.keys(doc.characters)).toEqual(characters);
  });

  it("works without any assistant: a plan started by hand builds a scene", async () => {
    await createProject("By hand");
    act(() => {
      useAssistantPrefs.setState({ chatVia: "api" });
      startBlankPlan();
    });
    const dialog = await screen.findByRole("dialog", { name: "Story plan" });
    fireEvent.change(within(dialog).getByDisplayValue("My story"), { target: { value: "Beach day" } });
    fireEvent.change(within(dialog).getByLabelText("Scene title"), { target: { value: "Sandcastle" } });
    fireEvent.change(within(dialog).getByLabelText("Setting"), { target: { value: "outdoors_day" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply plan" }));
    await waitFor(() => {
      expect(sceneNames()).toEqual(["Sandcastle"]);
    });
    const scene = editorDoc().scenes[editorDoc().sceneOrder[0] as never];
    expect(Object.values(scene?.nodes ?? {}).some((n) => n.name === "Backdrop")).toBe(true);
    expect(editorDoc().storyPlan?.title).toBe("Beach day");
  });

  it("asks before replacing a scene you edited by hand", async () => {
    h.fake.assistantKey = KEY;
    await createProject("Edited");
    h.fake.assistantReplies = [toolUse("p1", "propose_story_plan", PLAN), say("Plan ready.")];
    const panel = await openPanel();
    await send(panel, "Plan a story");
    const first = await screen.findByRole("dialog", { name: "Story plan" });
    fireEvent.click(within(first).getByRole("button", { name: "Apply plan" }));
    await waitFor(() => {
      expect(sceneNames()).toEqual(["Wake up", "Run outside"]);
    });
    // The user draws something in the first scene.
    const sceneId = editorDoc().sceneOrder[0] as never;
    act(() => {
      requireEditor().execute("node.create", {
        sceneId,
        name: "My doodle",
        shape: { type: "ellipse", radiusX: 10, radiusY: 10 },
      });
    });
    h.fake.assistantReplies = [
      toolUse("p2", "propose_scene_rewrite", {
        sceneKey: "wake",
        scene: { ...PLAN.scenes[0], summary: "Different." },
      }),
      say("Ready."),
    ];
    await send(panel, "Change the first scene");
    const second = await screen.findByRole("dialog", { name: "Story plan" });
    expect(within(second).getByText("Edited by hand")).toBeTruthy();
    fireEvent.click(within(second).getByRole("button", { name: "Apply plan" }));
    // Declining keeps everything as it is.
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "Story plan" })).toBeTruthy();
    });
    expect(Object.values(editorDoc().scenes[sceneId]?.nodes ?? {}).some((n) => n.name === "My doodle")).toBe(
      true,
    );
  });
});
