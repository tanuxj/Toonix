/**
 * Character library actions: making a character from canvas objects, placing it in scenes, opening it
 * for editing, and managing the library. Also the vector conversions offered next to them (shapes to
 * paths, placed SVGs to editable shapes). Every change is one undo step.
 */
import {
  instancesOf,
  invert,
  isCharacterId,
  type CharacterId,
  type NodeId,
  type PathSegment,
  type Point,
  type SceneId,
} from "@toonix/core";
import { boundsIn, mapSegments, parentWorldOf, svgToPaths } from "@toonix/engine";
import { create } from "zustand";
import { projectFileUrl } from "../../platform/backend";
import { useLayout } from "../../stores/layout";
import { requireEditor, useSession } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { confirmAction, toast } from "../../ui/overlays";
import { context, resolveCurrent } from "./canvasActions";
import { useCanvasSession } from "./canvasState";

/** Which library card is being renamed (a freshly made character starts in rename mode). */
export const useCharacterLibrary = create<{ renaming: CharacterId | null }>()(() => ({ renaming: null }));

type Result = { ok: true } | { ok: false; error: { message: string } };

function report(result: Result, title?: string): boolean {
  if (!result.ok) {
    if (title) toast("error", title, result.error.message);
    else toast("error", result.error.message);
  }
  return result.ok;
}

/** Whether the selection can become a character: scene objects sharing a parent, none locked or placed characters. */
export function canMakeCharacter(): boolean {
  const ctx = context();
  if (!ctx || isCharacterId(ctx.sceneId) || ctx.selected.length === 0) return false;
  const parent = ctx.scene.nodes[ctx.selected[0] as NodeId]?.parentId ?? null;
  const resolved = resolveCurrent(ctx.scene);
  return ctx.selected.every((id) => {
    const node = ctx.scene.nodes[id];
    const item = resolved.byId.get(id);
    if (!node || !item || node.parentId !== parent || item.locked) return false;
    // Nothing inside may be a placed character.
    const stack = [id];
    while (stack.length > 0) {
      const next = ctx.scene.nodes[stack.pop() as NodeId];
      if (!next) continue;
      if (next.type === "character") return false;
      if (next.type === "group") stack.push(...next.children);
    }
    return true;
  });
}

/**
 * Turns the selected objects into a new library character, placed where they were. Its anchor is the
 * bottom centre of the selection (the feet, for a standing character).
 */
export function makeCharacterFromSelection(): void {
  const ctx = context();
  if (!ctx || isCharacterId(ctx.sceneId)) return;
  if (!canMakeCharacter()) {
    toast("info", "Select unlocked objects in the same group to make a character.");
    return;
  }
  const resolved = resolveCurrent(ctx.scene);
  const toParent = invert(parentWorldOf(resolved, ctx.selected[0] as NodeId));
  const boxes = ctx.selected.flatMap((id) => boundsIn(resolved, id, toParent) ?? []);
  const x0 = Math.min(...boxes.map((b) => b.x));
  const x1 = Math.max(...boxes.map((b) => b.x + b.width));
  const y1 = Math.max(...boxes.map((b) => b.y + b.height));
  const origin =
    boxes.length > 0
      ? { x: Math.round(((x0 + x1) / 2) * 100) / 100, y: Math.round(y1 * 100) / 100 }
      : { x: 0, y: 0 };
  const result = requireEditor().execute("character.fromNodes", {
    sceneId: ctx.sceneId,
    nodeIds: ctx.selected,
    origin,
  });
  if (!report(result, "Could not make a character") || !result.ok) return;
  useStudio.getState().select([result.value.instanceId]);
  useLayout.getState().setLeftTab("characters");
  useCharacterLibrary.setState({ renaming: result.value.characterId });
}

/** Opens the library character behind a placed copy for editing, optionally with one of its parts selected. */
export function editPlacedCharacter(instanceId: NodeId, partId: NodeId | null): void {
  const ctx = context();
  const node = ctx?.scene.nodes[instanceId];
  if (node?.type !== "character") return;
  openCharacter(node.characterId, partId);
}

/** Opens a library character on the canvas. `partId` (any part) selects its top-level part. */
export function openCharacter(characterId: CharacterId, partId: NodeId | null = null): void {
  const character = useSession.getState().project?.editor.document.characters[characterId];
  if (!character) return;
  let top = partId;
  while (top !== null && character.nodes[top]?.parentId) top = character.nodes[top]?.parentId ?? null;
  useCanvasSession.setState({ scope: null, pointEdit: null, textEdit: null });
  useStudio.getState().editCharacter(characterId, top && character.nodes[top] ? [top] : []);
}

export function detachSelectedCharacter(): void {
  const ctx = context();
  const id = ctx?.selected.length === 1 ? ctx.selected[0] : undefined;
  if (!ctx || !id || isCharacterId(ctx.sceneId)) return;
  const result = requireEditor().execute("character.detach", { sceneId: ctx.sceneId, nodeId: id });
  if (report(result) && result.ok) useStudio.getState().select([result.value.groupId]);
}

/** Converts the selected rectangles, ellipses, lines and polygons into editable paths. */
export function convertToPaths(): void {
  const ctx = context();
  if (!ctx) return;
  const ids = ctx.selected.filter((id) => {
    const t = ctx.scene.nodes[id]?.type;
    return t === "rect" || t === "ellipse" || t === "polygon";
  });
  if (ids.length === 0) return;
  report(
    requireEditor().transaction("Convert to path", (tx) => {
      for (const nodeId of ids) tx.execute("node.toPath", { sceneId: ctx.sceneId, nodeId });
    }),
  );
}

/**
 * Replaces a placed SVG with a group of editable vector paths drawn from the SVG file, in the same
 * place and stacking position.
 */
export async function convertSvgToShapes(nodeId: NodeId): Promise<void> {
  const ctx = context();
  const editor = requireEditor();
  const node = ctx?.scene.nodes[nodeId];
  if (!ctx || node?.type !== "svg") return;
  const asset = editor.document.assets[node.assetId];
  if (!asset) return;
  const url = projectFileUrl(asset.file);
  if (!url) return;
  let text: string;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
    text = await response.text();
  } catch (error) {
    toast("error", "Could not read the drawing", error instanceof Error ? error.message : String(error));
    return;
  }
  const parsed = new DOMParser().parseFromString(text, "image/svg+xml");
  const root = parsed.documentElement;
  if (parsed.getElementsByTagName("parsererror").length > 0 || root.tagName.toLowerCase() !== "svg") {
    toast("error", "Could not read the drawing", "The SVG file is not well-formed.");
    return;
  }
  const result = svgToPaths(root);
  if (result.paths.length === 0) {
    toast("info", "Nothing to convert", "The drawing has no shapes that can be edited.");
    return;
  }
  // The latest document (the file was read asynchronously).
  const live = context();
  const current = live?.sceneId === ctx.sceneId ? live.scene.nodes[nodeId] : undefined;
  if (!live || current?.type !== "svg") return;
  const sx = current.width / result.width;
  const sy = current.height / result.height;
  const scale = (p: Point) => ({ x: Math.round(p.x * sx * 100) / 100, y: Math.round(p.y * sy * 100) / 100 });
  const strokeScale = Math.sqrt(Math.abs(sx * sy));
  const parent = current.parentId ? live.scene.nodes[current.parentId] : undefined;
  const siblings = parent?.type === "group" ? parent.children : live.scene.rootIds;
  const index = siblings.indexOf(nodeId);
  const sceneId = live.sceneId;
  const done = editor.transaction("Convert to editable shapes", (tx) => {
    const { nodeId: groupId } = tx.execute("node.create", {
      sceneId,
      ...(current.parentId ? { parentId: current.parentId } : {}),
      name: current.name,
      transform: { ...current.transform },
      shape: { type: "group" },
    });
    if (current.opacity < 1)
      tx.execute("node.update", { sceneId, nodeId: groupId, opacity: current.opacity });
    tx.execute("node.move", { sceneId, nodeIds: [groupId], parentId: current.parentId, index });
    for (const path of result.paths) {
      const segments: PathSegment[] = mapSegments(path.segments, scale);
      const { nodeId: pathId } = tx.execute("node.create", {
        sceneId,
        parentId: groupId,
        name: path.name,
        shape: {
          type: "path",
          segments,
          fillRule: path.fillRule,
          fill: path.fill,
          stroke: path.stroke
            ? { ...path.stroke, width: Math.round(path.stroke.width * strokeScale * 100) / 100 }
            : { color: null, width: 0 },
        },
      });
      if (path.opacity < 1) tx.execute("node.update", { sceneId, nodeId: pathId, opacity: path.opacity });
    }
    tx.execute("node.delete", { sceneId, nodeIds: [nodeId] });
    return groupId;
  });
  if (!report(done, "Could not convert the drawing") || !done.ok) return;
  useStudio.getState().select([done.value]);
  if (result.skipped > 0) {
    toast(
      "info",
      `Converted ${String(result.paths.length)} shapes`,
      `${String(result.skipped)} parts (text, embedded images or gradients) were left out or drawn as flat colour.`,
    );
  }
}

// ------------------------------------------------------------------------------------ Library

/** Creates an empty character and opens it, ready to draw its parts. */
export function createEmptyCharacter(): void {
  const result = requireEditor().execute("character.create", {});
  if (!report(result) || !result.ok) return;
  useCharacterLibrary.setState({ renaming: result.value.characterId });
  openCharacter(result.value.characterId);
}

/** Places a library character in the active scene, centred on `at` (default: the page centre). */
export function insertCharacter(characterId: CharacterId, at?: Point): void {
  const state = useStudio.getState();
  const editor = requireEditor();
  const doc = editor.document;
  if (state.editingCharacterId) {
    toast("info", "Finish editing the character first", "Characters cannot be placed inside a character.");
    return;
  }
  const sceneId: SceneId | null = state.activeSceneId;
  const character = doc.characters[characterId];
  if (!sceneId || !character) return;
  // The anchor (origin) goes at the drop point; with no point, the character stands on the page's
  // lower third, centred.
  const point = at ?? { x: doc.settings.width / 2, y: (doc.settings.height * 2) / 3 };
  const result = editor.execute("node.create", {
    sceneId,
    transform: { x: Math.round(point.x * 100) / 100, y: Math.round(point.y * 100) / 100 },
    shape: { type: "character", characterId },
  });
  if (report(result) && result.ok) {
    useCanvasSession.setState({ scope: null });
    state.select([result.value.nodeId]);
  }
}

export function renameCharacter(characterId: CharacterId, name: string): boolean {
  const trimmed = name.trim();
  const character = requireEditor().document.characters[characterId];
  if (!character || trimmed === "" || trimmed === character.name) return trimmed !== "";
  return report(requireEditor().execute("character.update", { characterId, name: trimmed }));
}

export function updateCharacterDetails(
  characterId: CharacterId,
  change: { description?: string; tags?: string[] },
): void {
  report(requireEditor().execute("character.update", { characterId, ...change }));
}

export function duplicateLibraryCharacter(characterId: CharacterId): void {
  const result = requireEditor().execute("character.duplicate", { characterId });
  if (report(result) && result.ok) useCharacterLibrary.setState({ renaming: result.value.characterId });
}

export async function deleteLibraryCharacter(characterId: CharacterId): Promise<void> {
  const editor = requireEditor();
  const character = editor.document.characters[characterId];
  if (!character) return;
  const uses = instancesOf(editor.document, characterId).length;
  const ok = await confirmAction({
    title: `Delete ${character.name}?`,
    message:
      uses === 0
        ? "The character is removed from the library."
        : `It is placed ${String(uses)} ${uses === 1 ? "time" : "times"} in your scenes. Those copies are removed too.`,
    confirmLabel: "Delete character",
    danger: true,
  });
  if (!ok) return;
  report(editor.execute("character.delete", { characterId }));
}
