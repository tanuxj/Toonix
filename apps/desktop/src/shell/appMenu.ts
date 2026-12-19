/** The main menu behind the logo button. Every entry is a real action. */
import { importAssetsWithPicker } from "../app/assetActions";
import { useDialogs } from "../app/dialogs";
import {
  closeProject,
  importProjectWithPicker,
  openProjectWithPicker,
  redo,
  saveProject,
  undo,
} from "../app/projectActions";
import { SHORTCUTS } from "../app/shortcuts";
import { useLayout } from "../stores/layout";
import { useSession } from "../stores/session";
import type { MenuItem } from "../ui/overlays";

export function appMenuItems(): MenuItem[] {
  const { project } = useSession.getState();
  const dialogs = useDialogs.getState();
  const layout = useLayout.getState();
  const items: MenuItem[] = [
    {
      label: "New project…",
      shortcut: SHORTCUTS["file.new"].keys[0],
      onSelect: () => {
        dialogs.show("newProject");
      },
    },
    {
      label: "Open project…",
      shortcut: SHORTCUTS["file.open"].keys[0],
      onSelect: () => void openProjectWithPicker(),
    },
    { label: "Import project…", onSelect: () => void importProjectWithPicker() },
  ];
  if (project) {
    const editor = project.editor;
    items.push(
      { kind: "separator" },
      { label: "Save", shortcut: SHORTCUTS["file.save"].keys[0], onSelect: () => void saveProject() },
      {
        label: "Version history…",
        shortcut: SHORTCUTS["file.history"].keys[0],
        onSelect: () => {
          dialogs.show("history");
        },
      },
      {
        label: "Import assets…",
        shortcut: SHORTCUTS["file.importAssets"].keys[0],
        onSelect: () => void importAssetsWithPicker(),
      },
      {
        label: "Project settings…",
        shortcut: SHORTCUTS["file.settings"].keys[0],
        onSelect: () => {
          dialogs.show("projectSettings");
        },
      },
      {
        label: "Close project",
        shortcut: SHORTCUTS["file.close"].keys[0],
        onSelect: () => void closeProject(),
      },
      { kind: "separator" },
      {
        label: editor.undoLabel ? `Undo ${editor.undoLabel}` : "Undo",
        shortcut: SHORTCUTS["edit.undo"].keys[0],
        disabled: !editor.canUndo,
        onSelect: undo,
      },
      {
        label: editor.redoLabel ? `Redo ${editor.redoLabel}` : "Redo",
        shortcut: SHORTCUTS["edit.redo"].keys[0],
        disabled: !editor.canRedo,
        onSelect: redo,
      },
      { kind: "separator" },
      {
        label: layout.leftOpen ? "Hide scenes and layers" : "Show scenes and layers",
        shortcut: SHORTCUTS["view.left"].keys[0],
        onSelect: () => {
          layout.toggle("left");
        },
      },
      {
        label: layout.rightOpen ? "Hide inspector" : "Show inspector",
        shortcut: SHORTCUTS["view.right"].keys[0],
        onSelect: () => {
          layout.toggle("right");
        },
      },
      {
        label: layout.timelineOpen ? "Hide timeline" : "Show timeline",
        shortcut: SHORTCUTS["view.timeline"].keys[0],
        onSelect: () => {
          layout.toggle("timeline");
        },
      },
    );
  }
  items.push(
    { kind: "separator" },
    {
      label: "Settings…",
      shortcut: SHORTCUTS["app.preferences"].keys[0],
      onSelect: () => {
        dialogs.show("settings");
      },
    },
    {
      label: "Keyboard shortcuts",
      shortcut: SHORTCUTS["app.shortcuts"].keys[0],
      onSelect: () => {
        dialogs.show("shortcuts");
      },
    },
  );
  return items;
}
