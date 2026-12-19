/**
 * Object operations on the current selection, used by shortcuts, menus, the inspector and the
 * layers panel. Every change is a command (one undo step per action).
 */
import {
  invert,
  isCharacterId,
  spaceOf,
  type NodeId,
  type NodeSpace,
  type PayloadOf,
  type Rect,
  type SpaceId,
} from "@toonix/core";
import {
  boundsIn,
  evaluateScene,
  keepOriginAfterResize,
  movedPosition,
  parentWorldOf,
  selectableInScope,
  selectionWorldBounds,
  type ResolvedScene,
} from "@toonix/engine";
import { requireEditor, useSession } from "../../stores/session";
import { spaceIdOf, useStudio } from "../../stores/studio";
import { toast } from "../../ui/overlays";
import { useCanvasSession } from "./canvasState";
import { nodeAtPlayhead, writeNodeChange } from "../timeline/animate";
import { measureText } from "./measure";

type Result = { ok: true } | { ok: false; error: { message: string } };

function report(result: Result): boolean {
  if (!result.ok) toast("error", result.error.message);
  return result.ok;
}

interface Context {
  /** The scene, or the character being edited. */
  sceneId: SpaceId;
  scene: NodeSpace;
  selected: NodeId[];
}

/** The space on the canvas and the selection in it. */
export function context(): Context | null {
  const project = useSession.getState().project;
  const state = useStudio.getState();
  const spaceId = spaceIdOf(state);
  if (!project || !spaceId) return null;
  const scene = spaceOf(project.editor.document, spaceId);
  if (!scene) return null;
  return { sceneId: spaceId, scene, selected: state.selectedNodeIds.filter((id) => scene.nodes[id]) };
}

export function resolveCurrent(scene: NodeSpace): ResolvedScene {
  const characters = useSession.getState().project?.editor.document.characters;
  return evaluateScene(scene, {
    measureText,
    frame: useStudio.getState().frame,
    ...(characters ? { characters } : {}),
  });
}

/** Selects nodes and, when they are inside a group, works inside that group. */
export function selectNodes(scene: NodeSpace, ids: NodeId[]): void {
  const first = ids[0] === undefined ? undefined : scene.nodes[ids[0]];
  useCanvasSession.setState({ scope: first?.parentId ?? null });
  useStudio.getState().select(ids);
}

export function selectAll(): void {
  const ctx = context();
  if (!ctx) return;
  const resolved = resolveCurrent(ctx.scene);
  useStudio.getState().select(selectableInScope(resolved, useCanvasSession.getState().scope));
}

/**
 * Clears the selection; with nothing selected, leaves the entered group, and at the top of a
 * character being edited, returns to the scene with the placed character selected.
 */
export function deselectOrLeaveGroup(): void {
  const ctx = context();
  const { scope } = useCanvasSession.getState();
  if (ctx && ctx.selected.length > 0) {
    useStudio.getState().select([]);
  } else if (ctx && scope !== null) {
    const parent = ctx.scene.nodes[scope]?.parentId ?? null;
    useCanvasSession.setState({ scope: parent });
    useStudio.getState().select([scope]);
  } else if (ctx && isCharacterId(ctx.sceneId)) {
    finishCharacterEditing();
  }
}

/** Leaves character editing; the placed copy that was double-clicked (if any) is selected again. */
export function finishCharacterEditing(): void {
  const state = useStudio.getState();
  const characterId = state.editingCharacterId;
  if (!characterId) return;
  const scene = state.activeSceneId
    ? useSession.getState().project?.editor.document.scenes[state.activeSceneId]
    : undefined;
  const placed = Object.values(scene?.nodes ?? {}).find(
    (n) => n.type === "character" && n.characterId === characterId,
  );
  useCanvasSession.setState({ scope: null, pointEdit: null });
  state.editCharacter(null, placed ? [placed.id] : []);
}

export function duplicateSelection(): void {
  const ctx = context();
  if (!ctx || ctx.selected.length === 0) return;
  const result = requireEditor().execute("node.duplicate", { sceneId: ctx.sceneId, nodeIds: ctx.selected });
  if (report(result) && result.ok) useStudio.getState().select(result.value.nodeIds);
}

/** Whether the selection can be grouped (everything shares one parent). */
export function canGroup(scene: NodeSpace, ids: readonly NodeId[]): boolean {
  if (ids.length === 0) return false;
  const parent = scene.nodes[ids[0] as NodeId]?.parentId ?? null;
  return ids.every((id) => scene.nodes[id] !== undefined && scene.nodes[id].parentId === parent);
}

export function groupSelection(): void {
  const ctx = context();
  if (!ctx || ctx.selected.length === 0) return;
  if (!canGroup(ctx.scene, ctx.selected)) {
    toast("info", "Only objects in the same group can be grouped together.");
    return;
  }
  const resolved = resolveCurrent(ctx.scene);
  const toParent = invert(parentWorldOf(resolved, ctx.selected[0] as NodeId));
  const boxes = ctx.selected.flatMap((id) => boundsIn(resolved, id, toParent) ?? []);
  const box = unite(boxes);
  const pivot = box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : { x: 0, y: 0 };
  const result = requireEditor().execute("node.group", {
    sceneId: ctx.sceneId,
    nodeIds: ctx.selected,
    pivot,
  });
  if (report(result) && result.ok) useStudio.getState().select([result.value.groupId]);
}

function unite(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null;
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.width));
  const y1 = Math.max(...rects.map((r) => r.y + r.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function ungroupSelection(): void {
  const ctx = context();
  if (!ctx) return;
  const groups = ctx.selected.filter((id) => ctx.scene.nodes[id]?.type === "group");
  if (groups.length === 0) return;
  const editor = requireEditor();
  const result = editor.transaction("Ungroup", (tx) =>
    groups.flatMap((groupId) => tx.execute("node.ungroup", { sceneId: ctx.sceneId, groupId }).nodeIds),
  );
  if (report(result) && result.ok) useStudio.getState().select(result.value);
}

export type ArrangeTo = "front" | "forward" | "backward" | "back";

const ARRANGE_LABEL: Record<ArrangeTo, string> = {
  front: "Bring to front",
  forward: "Bring forward",
  backward: "Send backward",
  back: "Send to back",
};

export function arrangeSelection(to: ArrangeTo): void {
  const ctx = context();
  if (!ctx || ctx.selected.length === 0) return;
  const { scene } = ctx;
  const indexOf = (id: NodeId) => {
    const node = scene.nodes[id];
    const parent = node?.parentId ? scene.nodes[node.parentId] : undefined;
    const list = parent?.type === "group" ? parent.children : scene.rootIds;
    return list.indexOf(id);
  };
  // Order the moves so the selected objects keep their order relative to each other.
  const bottomFirst = [...ctx.selected].sort((a, b) => indexOf(a) - indexOf(b));
  const ordered = to === "front" || to === "backward" ? bottomFirst : bottomFirst.reverse();
  report(
    requireEditor().transaction(ARRANGE_LABEL[to], (tx) => {
      for (const nodeId of ordered) tx.execute("node.reorder", { sceneId: ctx.sceneId, nodeId, to });
    }),
  );
}

/** Moves the selection by a world-space amount. Repeated nudges merge into one undo step. */
export function nudgeSelection(dx: number, dy: number): void {
  const ctx = context();
  if (!ctx || ctx.selected.length === 0) return;
  const resolved = resolveCurrent(ctx.scene);
  const movable = ctx.selected.filter((id) => resolved.byId.get(id)?.locked === false);
  if (movable.length === 0) return;
  report(
    requireEditor().transaction(
      "Nudge",
      (tx) => {
        for (const nodeId of movable) {
          const node = resolved.byId.get(nodeId)?.node;
          if (!node) continue;
          const pos = movedPosition(node.transform, parentWorldOf(resolved, nodeId), { x: dx, y: dy });
          writeNodeChange(tx, ctx.sceneId, nodeId, { transform: pos });
        }
      },
      { coalesceKey: `nudge:${[...movable].sort().join(",")}` },
    ),
  );
}

export type AlignEdge = "left" | "centerX" | "right" | "top" | "centerY" | "bottom";

const ALIGN_LABEL: Record<AlignEdge, string> = {
  left: "Align left",
  centerX: "Align centres horizontally",
  right: "Align right",
  top: "Align top",
  centerY: "Align centres vertically",
  bottom: "Align bottom",
};

/**
 * Aligns several objects to their combined bounds, or a single object to the page.
 */
export function alignSelection(edge: AlignEdge): void {
  const ctx = context();
  if (!ctx || ctx.selected.length === 0) return;
  const doc = requireEditor().document;
  const resolved = resolveCurrent(ctx.scene);
  const movable = ctx.selected.filter((id) => resolved.byId.get(id)?.locked === false);
  // One object aligns to the page; a character has no page, so there it needs two or more.
  const target =
    ctx.selected.length > 1
      ? selectionWorldBounds(resolved, ctx.selected)
      : isCharacterId(ctx.sceneId)
        ? null
        : { x: 0, y: 0, width: doc.settings.width, height: doc.settings.height };
  if (!target || movable.length === 0) return;
  report(
    requireEditor().transaction(ALIGN_LABEL[edge], (tx) => {
      for (const nodeId of movable) {
        const box = selectionWorldBounds(resolved, [nodeId]);
        const node = resolved.byId.get(nodeId)?.node;
        if (!box || !node) continue;
        let dx = 0;
        let dy = 0;
        if (edge === "left") dx = target.x - box.x;
        if (edge === "centerX") dx = target.x + target.width / 2 - (box.x + box.width / 2);
        if (edge === "right") dx = target.x + target.width - (box.x + box.width);
        if (edge === "top") dy = target.y - box.y;
        if (edge === "centerY") dy = target.y + target.height / 2 - (box.y + box.height / 2);
        if (edge === "bottom") dy = target.y + target.height - (box.y + box.height);
        if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) continue;
        const pos = movedPosition(node.transform, parentWorldOf(resolved, nodeId), { x: dx, y: dy });
        writeNodeChange(tx, ctx.sceneId, nodeId, { transform: pos });
      }
    }),
  );
}

/**
 * Sets a new size (width/height or radii) and keeps the object's top-left (its local origin) in place,
 * with the pivot scaled along, in one undo step.
 */
export function resizeObject(
  sceneId: SpaceId,
  nodeId: NodeId,
  props: { width: number; height: number } | { radiusX: number; radiusY: number },
  sx: number,
  sy: number,
): void {
  const editor = requireEditor();
  const node = nodeAtPlayhead(sceneId, nodeId);
  if (!node) return;
  const transform = keepOriginAfterResize(
    node.transform,
    Number.isFinite(sx) ? sx : 1,
    Number.isFinite(sy) ? sy : 1,
  );
  report(
    editor.transaction("Resize", (tx) => {
      tx.execute("node.setProps", { sceneId, nodeId, props });
      writeNodeChange(tx, sceneId, nodeId, { transform });
    }),
  );
}

export function setObjectProps(
  sceneId: SpaceId,
  nodeId: NodeId,
  props: PayloadOf<"node.setProps">["props"],
): void {
  report(requireEditor().execute("node.setProps", { sceneId, nodeId, props }));
}
