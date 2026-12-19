/**
 * Copy, cut and paste of canvas objects. The clipboard lives in the app (not the system clipboard):
 * it holds plain copies of the copied trees with their top objects' transforms in world space, so a
 * paste lands where the originals were even inside another group, scene or character.
 */
import {
  IDENTITY,
  invert,
  isCharacterId,
  multiply,
  matrixOf,
  transformFromMatrix,
  type NodeId,
  type Point,
  type Rect,
  type SceneNode,
  type SpaceId,
} from "@toonix/core";
import { parentWorldOf, selectionWorldBounds } from "@toonix/engine";
import { create } from "zustand";
import { requireEditor } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { toast } from "../../ui/overlays";
import { context, resolveCurrent } from "./canvasActions";
import { useCanvasSession } from "./canvasState";

interface Clip {
  nodes: SceneNode[];
  rootIds: NodeId[];
  source: SpaceId;
  /** World bounds of the copied objects when they were copied. */
  bounds: Rect | null;
  /** How many times it was pasted back into its own space (each paste steps further). */
  pastes: number;
}

export const useClipboard = create<{ clip: Clip | null }>()(() => ({ clip: null }));

const PASTE_STEP = 20;

export function canPaste(): boolean {
  return useClipboard.getState().clip !== null;
}

/** Copies the selected objects (with everything inside groups). Returns false when nothing is selected. */
export function copySelection(): boolean {
  const ctx = context();
  if (!ctx || ctx.selected.length === 0) return false;
  const { scene: space } = ctx;
  const chosen = new Set(ctx.selected);
  const tops = ctx.selected.filter((id) => {
    let parent = space.nodes[id]?.parentId ?? null;
    while (parent !== null) {
      if (chosen.has(parent)) return false;
      parent = space.nodes[parent]?.parentId ?? null;
    }
    return true;
  });
  const resolved = resolveCurrent(space);
  const nodes: SceneNode[] = [];
  const visit = (id: NodeId, top: boolean) => {
    const node = space.nodes[id];
    if (!node) return;
    const copy = JSON.parse(JSON.stringify(node)) as SceneNode;
    if (top) {
      const world = multiply(parentWorldOf(resolved, id), matrixOf(node.transform));
      copy.transform = transformFromMatrix(world, node.transform.pivotX, node.transform.pivotY);
      copy.parentId = null;
    }
    nodes.push(copy);
    if (node.type === "group") for (const child of node.children) visit(child, false);
  };
  for (const id of tops) visit(id, true);
  useClipboard.setState({
    clip: {
      nodes,
      rootIds: tops,
      source: ctx.sceneId,
      bounds: selectionWorldBounds(resolved, tops),
      pastes: 0,
    },
  });
  return true;
}

export function cutSelection(): void {
  const ctx = context();
  if (!ctx || !copySelection()) return;
  const result = requireEditor().transaction("Cut", (tx) => {
    tx.execute("node.delete", { sceneId: ctx.sceneId, nodeIds: ctx.selected });
  });
  if (!result.ok) {
    toast("error", result.error.message);
    return;
  }
  useStudio.getState().select([]);
}

/**
 * Pastes into the space on the canvas, inside the entered group. With `at`, the copies are centred on
 * that world point. Otherwise a paste into the same space steps down-right each time, scene-to-scene
 * pastes keep their position, and pastes into or out of a character are centred on its origin or the
 * page.
 */
export function pasteClipboard(at?: Point): void {
  const clip = useClipboard.getState().clip;
  const ctx = context();
  if (!clip || !ctx) return;
  const editor = requireEditor();
  const doc = editor.document;
  const resolved = resolveCurrent(ctx.scene);
  const scope = useCanvasSession.getState().scope;
  const scopeItem = scope ? resolved.byId.get(scope) : undefined;
  const parentId = scopeItem?.node.type === "group" && !scopeItem.locked ? scope : null;
  const parentWorld = parentId && scopeItem ? scopeItem.world : IDENTITY;

  const centre = clip.bounds
    ? { x: clip.bounds.x + clip.bounds.width / 2, y: clip.bounds.y + clip.bounds.height / 2 }
    : { x: 0, y: 0 };
  let dx = 0;
  let dy = 0;
  let pastes = clip.pastes;
  if (at) {
    dx = at.x - centre.x;
    dy = at.y - centre.y;
  } else if (clip.source === ctx.sceneId) {
    pastes += 1;
    dx = dy = PASTE_STEP * pastes;
  } else if (isCharacterId(ctx.sceneId)) {
    dx = -centre.x;
    dy = -centre.y;
  } else if (isCharacterId(clip.source)) {
    dx = doc.settings.width / 2 - centre.x;
    dy = doc.settings.height / 2 - centre.y;
  }
  const toParent = invert(parentWorld);
  const roots = new Set(clip.rootIds);
  const nodes = clip.nodes.map((node) => {
    if (!roots.has(node.id)) return node;
    const world = multiply([1, 0, 0, 1, dx, dy], matrixOf(node.transform));
    const local = multiply(toParent, world);
    return { ...node, transform: transformFromMatrix(local, node.transform.pivotX, node.transform.pivotY) };
  });
  const result = editor.execute("node.paste", {
    sceneId: ctx.sceneId,
    ...(parentId ? { parentId } : {}),
    nodes,
    rootIds: clip.rootIds,
  });
  if (!result.ok) {
    toast("error", "Could not paste", result.error.message);
    return;
  }
  useClipboard.setState({ clip: { ...clip, pastes } });
  useStudio.getState().select(result.value.nodeIds);
}
