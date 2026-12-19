import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useWorkspace } from "../src/app/workspaces";
import { requireEditor } from "../src/stores/session";
import { useStudio } from "../src/stores/studio";
import { FakeSceneView } from "./fakeSceneView";
import { createProject, editorDoc, press, useAppHarness } from "./harness";

useAppHarness();

const SCRIPT = `Scene 1 — Bedroom
A boy sits on his bed.
Boy: "I wonder if anyone replied."
Boy (surprised): Wait, what? [2s]

Scene 2 — Park
Narrator: The next morning.
Girl: Over here!`;

async function openStory() {
  await createProject("Wake Up");
  const tabs = screen.getByRole("navigation", { name: "Workspaces" });
  fireEvent.click(within(tabs).getByRole("button", { name: "Story" }));
  await screen.findByRole("textbox", { name: "Script text" });
}

function writeScript(text: string) {
  const area = screen.getByRole("textbox", { name: "Script text" });
  fireEvent.focus(area);
  fireEvent.change(area, { target: { value: text } });
  fireEvent.blur(area);
}

function cards() {
  return within(screen.getByRole("listbox", { name: "Story scenes" }))
    .getAllByRole("option")
    .map((el) => el.getAttribute("aria-label"));
}

describe("Story workspace", () => {
  it("reads the script, makes its scenes, casts speakers and jumps to a line's scene", async () => {
    await openStory();
    writeScript(SCRIPT);

    const doc = editorDoc();
    expect(doc.script.source).toBe(SCRIPT);
    expect(doc.script.blocks.map((b) => b.kind)).toEqual([
      "heading",
      "action",
      "dialogue",
      "dialogue",
      "heading",
      "narration",
      "dialogue",
    ]);
    expect(doc.script.blocks[3]).toMatchObject({ speaker: "Boy", direction: "surprised", seconds: 2 });
    expect(screen.getByRole("button", { name: "Dialogue by Boy: I wonder if anyone replied." })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Make 2 scenes" }));
    expect(cards()).toEqual(["Scene 1: Scene 1", "Scene 2: Bedroom", "Scene 3: Park"]);
    const after = editorDoc();
    const bedroom = after.sceneOrder[1]!;
    expect(after.script.blocks.slice(0, 4).every((b) => b.sceneId === bedroom)).toBe(true);
    expect(screen.getByRole("button", { name: "Scenes made" })).toHaveProperty("disabled", true);

    // Cast: make a character for the boy; both of his lines are now his.
    fireEvent.click(screen.getByRole("button", { name: "New character “Boy”" }));
    const boy = Object.values(editorDoc().characters).find((c) => c.name === "Boy");
    expect(boy).toBeTruthy();
    const boyLines = editorDoc().script.blocks.filter((b) => b.speaker === "Boy");
    expect(boyLines.map((b) => b.characterId)).toEqual([boy!.id, boy!.id]);
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Character playing Boy" }).value).toBe(
      boy!.id,
    );

    // Editing the text keeps the line's identity and its character.
    const id = boyLines[0]!.id;
    writeScript(SCRIPT.replace("I wonder if anyone replied.", "Anyone there?"));
    const edited = editorDoc().script.blocks.find((b) => b.id === id);
    expect(edited).toMatchObject({ text: "Anyone there?", characterId: boy!.id, sceneId: bedroom });

    // The script line opens its scene in the Animation workspace.
    fireEvent.click(screen.getByRole("button", { name: "Dialogue by Boy: Anyone there?" }));
    const editor = screen.getByRole("group", { name: "Edit line" });
    fireEvent.click(within(editor).getByRole("button", { name: "Open its scene" }));
    expect(useWorkspace.getState().current).toBe("animation");
    expect(useStudio.getState().activeSceneId).toBe(bedroom);
  });

  it("edits a line from the breakdown, which rewrites its script line", async () => {
    await openStory();
    writeScript(SCRIPT);
    fireEvent.click(screen.getByRole("button", { name: "Dialogue by Girl: Over here!" }));
    const editor = screen.getByRole("group", { name: "Edit line" });
    fireEvent.change(within(editor).getByRole("combobox", { name: "Line kind" }), {
      target: { value: "narration" },
    });
    expect(editorDoc().script.source.split("\n").at(-1)).toBe("Narrator: Over here!");
    expect(editorDoc().script.blocks.at(-1)).toMatchObject({ kind: "narration", text: "Over here!" });
    // Undo restores the text in the editor too.
    press("z", { ctrl: true });
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Script text" }).value).toBe(SCRIPT);
  });

  it("orders, duplicates and sets up scenes", async () => {
    await openStory();
    fireEvent.click(screen.getByRole("button", { name: "New scene" }));
    expect(cards()).toEqual(["Scene 1: Scene 1", "Scene 2: Scene 2"]);

    // Alt+Up moves the selected card earlier.
    const second = screen.getByRole("option", { name: "Scene 2: Scene 2" });
    fireEvent.keyDown(second, { key: "ArrowUp", altKey: true });
    expect(cards()).toEqual(["Scene 1: Scene 2", "Scene 2: Scene 1"]);

    fireEvent.click(screen.getByRole("button", { name: "Duplicate Scene 2" }));
    expect(cards()).toEqual(["Scene 1: Scene 2", "Scene 2: Scene 2 copy", "Scene 3: Scene 1"]);
    const copy = editorDoc().sceneOrder[1]!;
    expect(useStudio.getState().activeSceneId).toBe(copy);

    // The selected scene's settings: transition, camera and notes.
    const details = screen.getByRole("complementary", { name: "Scenes" });
    fireEvent.change(within(details).getByRole("combobox", { name: "Transition style" }), {
      target: { value: "dissolve" },
    });
    expect(editorDoc().scenes[copy]!.transitionIn).toEqual({ kind: "dissolve", durationFrames: 12 });
    expect(screen.getByRole("option", { name: "Scene 2: Scene 2 copy" }).textContent).toContain("dissolve");

    const zoom = within(details).getByLabelText("Zoom");
    fireEvent.change(zoom, { target: { value: "200" } });
    fireEvent.blur(zoom);
    expect(editorDoc().scenes[copy]!.camera.zoom).toBe(2);
    fireEvent.click(within(details).getByRole("button", { name: "Frame the whole page" }));
    expect(editorDoc().scenes[copy]!.camera.zoom).toBe(1);

    const notes = within(details).getByRole("textbox", { name: "Scene notes" });
    fireEvent.focus(notes);
    fireEvent.change(notes, { target: { value: "Rainy, quiet." } });
    fireEvent.blur(notes);
    expect(editorDoc().scenes[copy]!.notes).toBe("Rainy, quiet.");
  });

  it("plays the story through the preview and the story strip", async () => {
    await openStory();
    fireEvent.click(screen.getByRole("button", { name: "New scene" }));
    const [first, second] = editorDoc().sceneOrder;
    const view = await waitFor(() => {
      const v = FakeSceneView.current;
      if (!v?.scene) throw new Error("Preview not drawn yet");
      return v;
    });
    const page = editorDoc().settings;
    // The preview frames the whole page.
    expect(view.camera?.zoom).toBeCloseTo(Math.min(800 / page.width, 500 / page.height));

    // The story strip moves through scenes: End goes to the last frame of the last scene.
    const strip = screen.getByRole("slider", { name: "Story playhead" });
    const total = Number(strip.getAttribute("aria-valuemax")) + 1;
    expect(total).toBe(
      editorDoc().scenes[first!]!.durationFrames + editorDoc().scenes[second!]!.durationFrames,
    );
    act(() => {
      fireEvent.keyDown(strip, { key: "Home" });
    });
    expect(useStudio.getState().activeSceneId).toBe(first);
    act(() => {
      fireEvent.keyDown(strip, { key: "End" });
    });
    expect(useStudio.getState().activeSceneId).toBe(second);
    expect(useStudio.getState().frame).toBe(editorDoc().scenes[second!]!.durationFrames - 1);
    expect(strip.getAttribute("aria-valuenow")).toBe(String(total - 1));

    // A coloured background shows in the preview of the scene at the playhead.
    act(() => {
      const result = requireEditor().execute("scene.update", {
        sceneId: second!,
        backgroundColor: "#336699",
      });
      expect(result.ok).toBe(true);
    });
    expect(view.scene?.page?.background).toBe("#336699");
  });
});
