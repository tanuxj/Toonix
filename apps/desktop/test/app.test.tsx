import { parseProject } from "@toonix/core";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "../src/App";
import { useSession } from "../src/stores/session";
import { SAMPLE_DIR, createProject, press, useAppHarness } from "./harness";

const harness = useAppHarness();

describe("Toonix app shell", () => {
  it("shows the welcome screen when there are no recent projects", async () => {
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Welcome to Toonix" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open…" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Import…" })).toBeTruthy();
  });

  it("creates a project on disk and opens it in the Animation workspace", async () => {
    await createProject("Wake Up");
    const create = harness.fake.calls.find((c) => c.cmd === "project_create");
    expect(create?.args).toMatchObject({ parentDir: SAMPLE_DIR, name: "Wake Up" });
    const saved = parseProject(String(create?.args.document));
    expect(saved.ok && saved.doc.settings).toMatchObject({ width: 1080, height: 1920, fps: 24 });

    expect(screen.getByRole("button", { name: "Wake Up" })).toBeTruthy();
    expect(screen.getByText("Saved")).toBeTruthy();
    const tabs = screen.getByRole("navigation", { name: "Workspaces" });
    expect(within(tabs).getByRole("button", { name: "Animation" }).getAttribute("aria-current")).toBe("page");
    expect(within(tabs).getByRole("button", { name: "Story" }).getAttribute("aria-current")).toBeNull();
    expect(within(screen.getByRole("listbox", { name: "Scenes" })).getByText("Scene 1")).toBeTruthy();
    expect(harness.fake.recent[0]?.name).toBe("Wake Up");
  });

  it("edits through commands, tracks unsaved changes, saves with Ctrl+S and undoes with Ctrl+Z", async () => {
    await createProject("Story");
    fireEvent.click(screen.getByRole("button", { name: "New scene" }));
    const scenes = screen.getByRole("listbox", { name: "Scenes" });
    expect(within(scenes).getByText("Scene 2")).toBeTruthy();
    expect(await screen.findByText("Unsaved changes")).toBeTruthy();

    press("s", { ctrl: true });
    await screen.findByText("Saved");
    const path = [...harness.fake.files.keys()][0]!;
    const onDisk = parseProject(harness.fake.files.get(path)!);
    expect(onDisk.ok && onDisk.doc.sceneOrder.length).toBe(2);

    press("z", { ctrl: true });
    await waitFor(() => {
      expect(within(scenes).queryByText("Scene 2")).toBeNull();
    });
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    press("Z", { ctrl: true, shift: true });
    expect(await within(scenes).findByText("Scene 2")).toBeTruthy();
  });

  it("renames a scene from the inspector and changes its length", async () => {
    await createProject("Inspector");
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    const name = within(inspector).getByLabelText("Name");
    fireEvent.focus(name);
    fireEvent.change(name, { target: { value: "Bedroom" } });
    fireEvent.blur(name);
    expect(within(screen.getByRole("listbox", { name: "Scenes" })).getByText("Bedroom")).toBeTruthy();

    const frames = within(inspector).getByLabelText("Frames");
    fireEvent.focus(frames);
    fireEvent.change(frames, { target: { value: "48" } });
    fireEvent.blur(frames);
    const editor = useSession.getState().project!.editor;
    const scene = editor.document.scenes[editor.document.sceneOrder[0]!]!;
    expect(scene).toMatchObject({ name: "Bedroom", durationFrames: 48 });
    expect(screen.getByText(/^48 frames · 2s$/)).toBeTruthy();
  });

  it("asks before discarding unsaved work when closing the project", async () => {
    await createProject("Careful");
    fireEvent.click(screen.getByRole("button", { name: "New scene" }));
    act(() => {
      press("w", { ctrl: true });
    });
    const dialog = await screen.findByRole("dialog", { name: "Save changes?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("listbox", { name: "Scenes" })).toBeTruthy();

    act(() => {
      press("w", { ctrl: true });
    });
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "Save changes?" })).getByRole("button", {
        name: "Don’t save",
      }),
    );
    expect(await screen.findByRole("heading", { name: "Projects" })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Recent projects" }).textContent).toContain("Careful");
  });

  it("reopens a recent project and explains a corrupted one", async () => {
    await createProject("Reopen");
    act(() => {
      press("w", { ctrl: true });
    });
    const list = await screen.findByRole("list", { name: "Recent projects" });
    const card = within(list).getByRole("button", { name: /Reopen/ });
    const path = [...harness.fake.files.keys()][0]!;
    harness.fake.files.set(path, "{ broken json");
    fireEvent.click(card);
    const dialog = await screen.findByRole("dialog", { name: "This project cannot be opened" });
    expect(dialog.textContent).toContain("not valid JSON");
  });

  it("marks recent projects whose folder is gone", async () => {
    harness.fake.recent = [
      {
        path: "D:\\gone",
        name: "Old story",
        openedAt: new Date().toISOString(),
        preview: { width: 1920, height: 1080, background: "#ffffff", sceneCount: 3 },
      },
    ];
    render(<App />);
    expect(await screen.findByText("Folder not found")).toBeTruthy();
  });

  it("collapses and restores panels", async () => {
    await createProject("Panels");
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    fireEvent.click(within(inspector).getByRole("button", { name: "Hide inspector" }));
    expect(screen.queryByRole("complementary", { name: "Inspector" })).toBeNull();
    press("p", { ctrl: true, shift: true });
    expect(await screen.findByRole("complementary", { name: "Inspector" })).toBeTruthy();
    press("\\", { ctrl: true });
    expect(screen.queryByRole("complementary", { name: "Scenes and layers" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Timeline" })).toBeNull();
  });

  it("reports a failed save and keeps the work marked unsaved", async () => {
    await createProject("Disk full");
    fireEvent.click(screen.getByRole("button", { name: "New scene" }));
    harness.fake.failNextSave = "Could not write project.json: There is not enough space on the disk.";
    press("s", { ctrl: true });
    expect(await screen.findByText("Save failed")).toBeTruthy();
    expect(await screen.findByText(/not enough space/)).toBeTruthy();
  });
});
