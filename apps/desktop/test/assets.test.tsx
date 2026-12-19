import { ProjectEditor, createProject as makeDoc, randomIds, serializeProject } from "@toonix/core";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { startAutosave } from "../src/app/autosave";
import { useAssetFiles } from "../src/stores/assets";
import { useLayout } from "../src/stores/layout";
import { useSession } from "../src/stores/session";
import { imageSource } from "./fakeBackend";
import { FakeSceneView } from "./fakeSceneView";
import { createProject, editorDoc, press, useAppHarness } from "./harness";

const harness = useAppHarness();

afterEach(() => {
  vi.useRealTimers();
});

async function importTree() {
  harness.fake.sources.set("D:\\art\\tree.png", imageSource("tree", "a"));
  harness.fake.nextPickedFiles = ["D:\\art\\tree.png"];
  press("i", { ctrl: true });
  await screen.findByText("Imported 1 file");
  act(() => {
    useLayout.getState().setLeftTab("assets");
  });
  return screen.findByRole("option", { name: "tree" });
}

function projectPath() {
  return useSession.getState().project!.path;
}

describe("asset library", () => {
  it("imports picked files into the library as one undoable step, without duplicates", async () => {
    await createProject("Assets");
    const tile = await importTree();
    expect(tile.textContent).toContain("400 × 300");
    const assets = Object.values(editorDoc().assets);
    expect(assets).toHaveLength(1);
    expect(assets[0]).toMatchObject({ name: "tree", kind: "image", width: 400 });

    // The same file again is recognised, not added twice.
    harness.fake.sources.set("D:\\copy\\tree (1).png", imageSource("tree (1)", "a"));
    harness.fake.nextPickedFiles = ["D:\\copy\\tree (1).png"];
    press("i", { ctrl: true });
    expect(await screen.findByText("1 was already in the project.")).toBeTruthy();
    expect(Object.keys(editorDoc().assets)).toHaveLength(1);

    press("z", { ctrl: true });
    await waitFor(() => {
      expect(Object.keys(editorDoc().assets)).toHaveLength(0);
    });
  });

  it("explains files that cannot be imported", async () => {
    await createProject("Bad files");
    harness.fake.sources.set("D:\\evil.svg", { error: "This SVG contains scripts." });
    harness.fake.nextPickedFiles = ["D:\\evil.svg"];
    press("i", { ctrl: true });
    expect(await screen.findByText("Could not import evil.svg")).toBeTruthy();
    expect(screen.getByText("This SVG contains scripts.")).toBeTruthy();
  });

  it("drags an image from the library onto the canvas where it is dropped", async () => {
    await createProject("Drag");
    const tile = await importTree();
    // jsdom has no layout: give the canvas a position on screen.
    const canvas = screen.getByTestId("canvas");
    canvas.getBoundingClientRect = () => new DOMRect(100, 50, 800, 500);
    await waitFor(() => {
      expect(FakeSceneView.current?.camera).toBeTruthy();
    });
    const cam = FakeSceneView.current!.camera!;
    // Drop where the middle of the (1080 x 1920) page is on screen.
    const dropX = 100 + cam.x + 540 * cam.zoom;
    const dropY = 50 + cam.y + 960 * cam.zoom;

    fireEvent.pointerDown(tile, { button: 0, clientX: 10, clientY: 10 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: dropX, clientY: dropY }));
    const ghost = await screen.findByText("tree", { selector: ".asset-drag-ghost" });
    expect(ghost.className).toContain("is-over");
    window.dispatchEvent(new MouseEvent("pointerup", { clientX: dropX, clientY: dropY }));

    const scene = editorDoc().scenes[editorDoc().sceneOrder[0]!]!;
    const node = Object.values(scene.nodes)[0]!;
    expect(node).toMatchObject({ type: "image", name: "tree" });
    expect(node.transform.x).toBeCloseTo(540, 5);
    expect(node.transform.y).toBeCloseTo(960, 5);
    // Scaled to fit 80% of the 1080 px wide page? 400 px fits, so it keeps its size.
    expect(node).toMatchObject({ width: 400, height: 300 });
    // The renderer is asked to draw it from the project folder.
    const drawn = FakeSceneView.current!.scene!;
    expect(drawn.resolved.byId.get(node.id)?.node).toBe(node);
    expect(node.type === "image" && drawn.assetUrl(node.assetId)).toMatch(/^http:\/\/toonix\.localhost\//);
  });

  it("adds an asset to the scene from its context menu, and refuses to remove it while used", async () => {
    await createProject("Menu");
    const tile = await importTree();
    fireEvent.contextMenu(tile, { clientX: 5, clientY: 5 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Add to scene" }));
    expect(Object.values(editorDoc().scenes[editorDoc().sceneOrder[0]!]!.nodes)).toHaveLength(1);

    fireEvent.contextMenu(tile, { clientX: 5, clientY: 5 });
    const inUse = await screen.findByRole("menuitem", { name: /In use in Scene 1/ });
    expect(inUse.getAttribute("aria-disabled") ?? (inUse as HTMLButtonElement).disabled.toString()).toMatch(
      /true/,
    );
  });

  it("renames with F2 and removes unused assets after confirming", async () => {
    await createProject("Tidy");
    const tile = await importTree();
    tile.focus();
    fireEvent.keyDown(tile, { key: "F2" });
    const input = await screen.findByLabelText("Rename tree");
    fireEvent.change(input, { target: { value: "Oak" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(Object.values(editorDoc().assets)[0]?.name).toBe("Oak");

    fireEvent.click(screen.getByRole("button", { name: "More asset actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove unused assets…" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove 1 unused asset?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove unused" }));
    await waitFor(() => {
      expect(Object.keys(editorDoc().assets)).toHaveLength(0);
    });
  });

  it("flags assets whose files went missing", async () => {
    await createProject("Missing");
    await importTree();
    harness.fake.stored.clear();
    await act(async () => {
      await useAssetFiles.getState().check(projectPath(), editorDoc());
    });
    expect(await screen.findByText(/1 file is missing/)).toBeTruthy();
    expect(screen.getByRole("option", { name: "tree" }).textContent).toContain("Missing");
  });
});

describe("autosave and recovery", () => {
  it("autosaves shortly after edits pause, and only while there are unsaved changes", async () => {
    vi.useFakeTimers();
    const ids = randomIds;
    const doc = makeDoc({ name: "Auto", now: new Date().toISOString(), ids, appVersion: "test" });
    const editor = new ProjectEditor(doc);
    const stop = startAutosave("C:\\p\\Auto", editor);
    editor.execute("scene.create", {});
    await vi.advanceTimersByTimeAsync(1000);
    editor.execute("scene.create", {});
    await vi.advanceTimersByTimeAsync(1500);
    expect(harness.fake.autosaves.size).toBe(0); // still typing: the 2 s pause restarted
    await vi.advanceTimersByTimeAsync(600);
    expect(harness.fake.autosaves.get("C:\\p\\Auto")?.document).toContain("Scene 3");

    // Undo back to the saved state: the autosave is dropped.
    editor.undo();
    editor.undo();
    await vi.advanceTimersByTimeAsync(2100);
    expect(harness.fake.autosaves.size).toBe(0);
    stop();
  });

  function seedProject(withAutosave: boolean) {
    const ids = randomIds;
    const doc = makeDoc({ name: "Story", now: new Date().toISOString(), ids, appVersion: "test" });
    const path = "C:\\Users\\me\\Documents\\Toonix\\Story";
    harness.fake.files.set(path, serializeProject(doc));
    harness.fake.recent = [
      {
        path,
        name: "Story",
        openedAt: new Date().toISOString(),
        preview: { width: 1920, height: 1080, background: "#ffffff", sceneCount: 1 },
      },
    ];
    if (withAutosave) {
      const editor = new ProjectEditor(doc);
      editor.execute("scene.create", { name: "Lost scene" });
      harness.fake.autosaves.set(path, { savedAt: Date.now(), document: serializeProject(editor.document) });
    }
    return path;
  }

  it("offers to recover unsaved work from a session that ended without saving", async () => {
    seedProject(true);
    render(<App />);
    const list = await screen.findByRole("list", { name: "Recent projects" });
    fireEvent.click(within(list).getByRole("button", { name: /Story/ }));
    const dialog = await screen.findByRole("dialog", { name: "Recover unsaved changes?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Recover" }));
    expect(await screen.findByText("Lost scene")).toBeTruthy();
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
  });

  it("discarding the recovery removes the automatic copy", async () => {
    const path = seedProject(true);
    render(<App />);
    const list = await screen.findByRole("list", { name: "Recent projects" });
    fireEvent.click(within(list).getByRole("button", { name: /Story/ }));
    const dialog = await screen.findByRole("dialog", { name: "Recover unsaved changes?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard changes" }));
    await screen.findByRole("listbox", { name: "Scenes" });
    expect(screen.queryByText("Lost scene")).toBeNull();
    expect(harness.fake.autosaves.has(path)).toBe(false);
    expect(screen.getByText("Saved")).toBeTruthy();
  });

  it("Don't save on close drops the autosave so it is not offered again", async () => {
    const path = seedProject(false);
    render(<App />);
    const list = await screen.findByRole("list", { name: "Recent projects" });
    fireEvent.click(within(list).getByRole("button", { name: /Story/ }));
    await screen.findByRole("listbox", { name: "Scenes" });
    harness.fake.autosaves.set(path, { savedAt: 1, document: "{}" });
    fireEvent.click(screen.getByRole("button", { name: "New scene" }));
    press("w", { ctrl: true });
    const dialog = await screen.findByRole("dialog", { name: "Save changes?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Don’t save" }));
    await screen.findByRole("list", { name: "Recent projects" });
    await waitFor(() => {
      expect(harness.fake.autosaves.has(path)).toBe(false);
    });
  });
});

describe("version history", () => {
  it("saves named versions and restores a backup as an unsaved change", async () => {
    await createProject("History");
    fireEvent.click(screen.getByRole("button", { name: "New scene" }));
    press("s", { ctrl: true });
    await screen.findByText("Saved");
    expect(editorDoc().sceneOrder).toHaveLength(2);

    press("H", { ctrl: true, shift: true });
    const dialog = await screen.findByRole("dialog", { name: "Version history" });
    expect(await within(dialog).findByText("Automatic backup")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Save the current state as a version"), {
      target: { value: "Two scenes" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save version" }));
    expect(await within(dialog).findByText("Two scenes")).toBeTruthy();

    const backupRow = within(dialog).getByText("Automatic backup").closest("li")!;
    fireEvent.click(within(backupRow as HTMLElement).getByRole("button", { name: "Restore" }));
    const confirm = await screen.findByRole("dialog", { name: "Restore “Automatic backup”?" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Restore" }));
    await waitFor(() => {
      expect(editorDoc().sceneOrder).toHaveLength(1);
    });
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    const names = harness.fake.history.get(projectPath())!.map((e) => e.name);
    expect(names).toContain("Before restoring Automatic backup");
  });
});
