/**
 * Keyboard shortcuts.
 *
 * `SHORTCUTS` is the catalogue: every shortcut the app has, with its keys and label, so menus, tooltips
 * and the shortcut sheet always agree. Screens attach behaviour with `useShortcut(id, handler)`; the
 * most recently mounted handler for an id wins, and a shortcut with no active handler does nothing.
 *
 * Key syntax: `Mod` = Ctrl on Windows/Linux, Cmd on macOS. Example: "Mod+Shift+Z".
 */
import { useEffect, useRef } from "react";

export const SHORTCUTS = {
  "file.new": { keys: ["Mod+N"], label: "New project", group: "File" },
  "file.open": { keys: ["Mod+O"], label: "Open project", group: "File" },
  "file.save": { keys: ["Mod+S"], label: "Save", group: "File" },
  "file.close": { keys: ["Mod+W"], label: "Close project", group: "File" },
  "file.settings": { keys: ["Mod+Shift+,"], label: "Project settings", group: "File" },
  "file.importAssets": { keys: ["Mod+I"], label: "Import assets", group: "File" },
  "file.history": { keys: ["Mod+Shift+H"], label: "Version history", group: "File" },
  "edit.undo": { keys: ["Mod+Z"], label: "Undo", group: "Edit" },
  "edit.redo": { keys: ["Mod+Shift+Z", "Mod+Y"], label: "Redo", group: "Edit" },
  "edit.delete": { keys: ["Delete", "Backspace"], label: "Delete selection", group: "Edit" },
  "edit.deselect": { keys: ["Escape"], label: "Clear selection", group: "Edit" },
  "edit.selectAll": { keys: ["Mod+A"], label: "Select all", group: "Edit" },
  "edit.duplicate": { keys: ["Mod+D"], label: "Duplicate", group: "Edit" },
  "edit.copy": { keys: ["Mod+C"], label: "Copy", group: "Edit" },
  "edit.cut": { keys: ["Mod+X"], label: "Cut", group: "Edit" },
  "edit.paste": { keys: ["Mod+V"], label: "Paste", group: "Edit" },
  "arrange.group": { keys: ["Mod+G"], label: "Group", group: "Arrange" },
  "arrange.ungroup": { keys: ["Mod+Shift+G"], label: "Ungroup", group: "Arrange" },
  "arrange.front": { keys: ["Mod+Shift+]"], label: "Bring to front", group: "Arrange" },
  "arrange.forward": { keys: ["Mod+]"], label: "Bring forward", group: "Arrange" },
  "arrange.backward": { keys: ["Mod+["], label: "Send backward", group: "Arrange" },
  "arrange.back": { keys: ["Mod+Shift+["], label: "Send to back", group: "Arrange" },
  "tool.select": { keys: ["V"], label: "Select tool", group: "Tools" },
  "tool.hand": { keys: ["H"], label: "Hand tool (hold Space)", group: "Tools" },
  "tool.zoom": { keys: ["Z"], label: "Zoom tool (Alt to zoom out)", group: "Tools" },
  "tool.pen": { keys: ["P"], label: "Pen (click for corners, drag for curves)", group: "Tools" },
  "tool.pencil": { keys: ["N"], label: "Pencil (freehand)", group: "Tools" },
  "tool.bone": { keys: ["B"], label: "Bone (in a character's Bones mode)", group: "Tools" },
  "tool.rect": { keys: ["R"], label: "Rectangle", group: "Tools" },
  "tool.ellipse": { keys: ["O"], label: "Ellipse (Shift for a circle)", group: "Tools" },
  "tool.line": { keys: ["L"], label: "Line", group: "Tools" },
  "tool.polygon": { keys: ["Y"], label: "Polygon", group: "Tools" },
  "tool.text": { keys: ["T"], label: "Text", group: "Tools" },
  "scene.new": { keys: ["Mod+Shift+N"], label: "New scene", group: "Scenes" },
  "scene.previous": { keys: ["PageUp"], label: "Previous scene", group: "Scenes" },
  "scene.next": { keys: ["PageDown"], label: "Next scene", group: "Scenes" },
  "timeline.prevFrame": { keys: [","], label: "Previous frame", group: "Timeline" },
  "timeline.nextFrame": { keys: ["."], label: "Next frame", group: "Timeline" },
  "timeline.start": { keys: ["Home"], label: "Go to first frame", group: "Timeline" },
  "timeline.end": { keys: ["End"], label: "Go to last frame", group: "Timeline" },
  "timeline.play": { keys: ["Shift+Space"], label: "Play or pause", group: "Timeline" },
  "timeline.prevKey": { keys: ["Shift+,"], label: "Previous keyframe", group: "Timeline" },
  "timeline.nextKey": { keys: ["Shift+."], label: "Next keyframe", group: "Timeline" },
  "timeline.addKey": { keys: ["K"], label: "Add keyframes for the selection", group: "Timeline" },
  "view.left": { keys: ["Mod+Shift+L"], label: "Show or hide scenes and layers", group: "View" },
  "view.right": { keys: ["Mod+Shift+P"], label: "Show or hide the inspector", group: "View" },
  "view.timeline": { keys: ["Mod+Shift+T"], label: "Show or hide the timeline", group: "View" },
  "view.focus": { keys: ["Mod+\\"], label: "Hide or show all panels", group: "View" },
  "view.zoomIn": { keys: ["Mod+=", "Mod+Shift+="], label: "Zoom in", group: "View" },
  "view.zoomOut": { keys: ["Mod+-"], label: "Zoom out", group: "View" },
  "view.zoomFit": { keys: ["Shift+1"], label: "Zoom to fit", group: "View" },
  "view.zoom100": { keys: ["Shift+0"], label: "Zoom to 100%", group: "View" },
  "view.zoomSelection": { keys: ["Shift+2"], label: "Zoom to selection", group: "View" },
  "view.grid": { keys: ["Mod+'"], label: "Show or hide the grid", group: "View" },
  "view.snap": { keys: ["Mod+Shift+'"], label: "Snap to objects on or off", group: "View" },
  "app.preferences": { keys: ["Mod+,"], label: "Settings", group: "Application" },
  "app.shortcuts": { keys: ["Mod+/"], label: "Keyboard shortcuts", group: "Application" },
  "app.assistant": { keys: ["Mod+J"], label: "Show or hide the assistant", group: "Application" },
} as const satisfies Record<string, { keys: readonly string[]; label: string; group: string }>;

export type ShortcutId = keyof typeof SHORTCUTS;

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** Shortcuts that still work while typing in a text field. */
const WORKS_IN_INPUTS = new Set<ShortcutId>([
  "file.new",
  "file.open",
  "file.save",
  "file.close",
  "file.settings",
  "app.preferences",
  "app.shortcuts",
  "app.assistant",
]);

/**
 * Physical keys whose character changes with Shift (Shift+1 types "!", Shift+] types "}"). They are
 * named by their unshifted character so "Shift+1" and "Mod+Shift+]" work on any layout's shift state.
 */
const CODE_KEYS: Record<string, string> = {
  Digit0: "0",
  Digit1: "1",
  Digit2: "2",
  Digit3: "3",
  Digit4: "4",
  Digit5: "5",
  Digit6: "6",
  Digit7: "7",
  Digit8: "8",
  Digit9: "9",
  BracketLeft: "[",
  BracketRight: "]",
  Quote: "'",
  Equal: "=",
  Minus: "-",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
};

/** Normalises a keyboard event to the catalogue syntax, e.g. "Mod+Shift+Z". */
export function eventToKeys(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey"> & { code?: string },
): string {
  const parts: string[] = [];
  if (IS_MAC ? event.metaKey : event.ctrlKey) parts.push("Mod");
  if (event.altKey) parts.push("Alt");
  let key = event.key;
  const physical = event.code === undefined ? undefined : CODE_KEYS[event.code];
  if (physical !== undefined && key.length === 1 && key.toLowerCase() === key.toUpperCase()) {
    if (event.shiftKey) parts.push("Shift");
    parts.push(physical);
    return parts.join("+");
  }
  if (key.length === 1) {
    // Shift+, reports "<" on US layouts; the catalogue writes it as "Shift+,".
    if (key === "<") key = ",";
    const lower = key.toLowerCase();
    const isLetter = lower !== key.toUpperCase();
    // Shift is only meaningful for letters, digits and ","; for "?" the shifted character already says it.
    if (event.shiftKey && (isLetter || /\d/.test(key) || key === "," || key === " ")) parts.push("Shift");
    key = isLetter ? lower.toUpperCase() : key;
  } else if (event.shiftKey) {
    parts.push("Shift");
  }
  parts.push(key === " " ? "Space" : key);
  return parts.join("+");
}

export function formatShortcut(keys: string): string {
  const names: Record<string, string> = IS_MAC
    ? { Mod: "⌘", Shift: "⇧", Alt: "⌥", Delete: "⌫", Escape: "Esc" }
    : { Mod: "Ctrl", Delete: "Del", Escape: "Esc", PageUp: "PgUp", PageDown: "PgDn" };
  return keys
    .split("+")
    .map((part) => names[part] ?? part)
    .join(IS_MAC ? "" : "+");
}

export function shortcutLabel(id: ShortcutId): string {
  return formatShortcut(SHORTCUTS[id].keys[0]);
}

type Handler = () => void;
const handlers = new Map<ShortcutId, Handler[]>();
const lookup = new Map<string, ShortcutId>();
for (const [id, def] of Object.entries(SHORTCUTS) as [ShortcutId, (typeof SHORTCUTS)[ShortcutId]][]) {
  for (const keys of def.keys) lookup.set(keys, id);
}

function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return (
    target instanceof HTMLInputElement &&
    !["checkbox", "radio", "button", "range", "color"].includes(target.type)
  );
}

/** Handles a keydown; returns true when a shortcut ran. Exported for tests. */
export function dispatchShortcut(event: KeyboardEvent): boolean {
  const id = lookup.get(eventToKeys(event));
  if (!id) return false;
  if (isTextInput(event.target) && !WORKS_IN_INPUTS.has(id)) return false;
  // A modal dialog owns the keyboard, except for its own Esc handling.
  if (document.querySelector("[data-modal-open]") && id !== "edit.deselect") return false;
  const handler = handlers.get(id)?.at(-1);
  if (!handler) return false;
  event.preventDefault();
  handler();
  return true;
}

let installed = false;

/** Installs the single global listener. Called once by App. */
export function installShortcutListener(): () => void {
  if (installed) return () => undefined;
  installed = true;
  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.defaultPrevented) dispatchShortcut(event);
  };
  window.addEventListener("keydown", onKeyDown);
  return () => {
    installed = false;
    window.removeEventListener("keydown", onKeyDown);
  };
}

/** Attaches behaviour to a catalogued shortcut while the component is mounted. */
export function useShortcut(id: ShortcutId, handler: Handler | null): void {
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  const enabled = handler !== null;
  useEffect(() => {
    if (!enabled) return undefined;
    const run: Handler = () => {
      latest.current?.();
    };
    const list = handlers.get(id) ?? [];
    handlers.set(id, [...list, run]);
    return () => {
      handlers.set(
        id,
        (handlers.get(id) ?? []).filter((h) => h !== run),
      );
    };
  }, [id, enabled]);
}
