/** Scene and object operations used by panels, menus and shortcuts. All go through editor commands. */
import type { NodeId, SceneId, SpaceId } from "@toonix/core";
import { requireEditor } from "../../stores/session";
import { spaceIdOf, useStudio } from "../../stores/studio";
import { confirmAction, toast } from "../../ui/overlays";
import { writeNodeChange } from "../timeline/animate";

function report(result: { ok: true } | { ok: false; error: { message: string } }): boolean {
  if (!result.ok) toast("error", result.error.message);
  return result.ok;
}

export function addScene(afterSceneId?: SceneId): void {
  const editor = requireEditor();
  const result = editor.execute("scene.create", afterSceneId ? { afterSceneId } : {});
  if (report(result) && result.ok) useStudio.getState().setActiveScene(result.value.sceneId);
}

export function renameScene(sceneId: SceneId, name: string): void {
  report(requireEditor().execute("scene.update", { sceneId, name }));
}

export function moveScene(sceneId: SceneId, delta: -1 | 1): void {
  const editor = requireEditor();
  const order = editor.document.sceneOrder;
  const to = order.indexOf(sceneId) + delta;
  if (to < 0 || to >= order.length) return;
  report(editor.execute("scene.reorder", { sceneId, toIndex: to }));
}

export async function deleteScene(sceneId: SceneId): Promise<void> {
  const editor = requireEditor();
  const scene = editor.document.scenes[sceneId];
  if (!scene) return;
  if (editor.document.sceneOrder.length <= 1) {
    toast("info", "A project needs at least one scene.");
    return;
  }
  const objects = Object.keys(scene.nodes).length;
  const ok = await confirmAction({
    title: `Delete “${scene.name}”?`,
    message:
      objects > 0
        ? `The scene and its ${objects} object${objects === 1 ? "" : "s"} will be removed. You can undo this.`
        : "The scene will be removed. You can undo this.",
    confirmLabel: "Delete scene",
    danger: true,
  });
  if (!ok) return;
  const index = editor.document.sceneOrder.indexOf(sceneId);
  if (report(editor.execute("scene.delete", { sceneId }))) {
    const order = editor.document.sceneOrder;
    const next = order[Math.min(index, order.length - 1)];
    if (next) useStudio.getState().setActiveScene(next);
  }
}

export function stepScene(delta: -1 | 1): void {
  const editor = requireEditor();
  const { activeSceneId, setActiveScene } = useStudio.getState();
  const order = editor.document.sceneOrder;
  const next = order[(activeSceneId ? order.indexOf(activeSceneId) : 0) + delta];
  if (next) setActiveScene(next);
}

export function deleteSelectedObjects(): void {
  const state = useStudio.getState();
  const spaceId = spaceIdOf(state);
  if (!spaceId || state.selectedNodeIds.length === 0) return;
  if (report(requireEditor().execute("node.delete", { sceneId: spaceId, nodeIds: state.selectedNodeIds }))) {
    useStudio.getState().select([]);
  }
}

export function updateObject(
  sceneId: SpaceId,
  nodeId: NodeId,
  change: {
    name?: string;
    visible?: boolean;
    locked?: boolean;
    opacity?: number;
    transform?: Record<string, number>;
  },
): void {
  const { transform, opacity, ...rest } = change;
  report(
    requireEditor().transaction("Edit object", (tx) => {
      if (Object.keys(rest).length > 0) tx.execute("node.update", { sceneId, nodeId, ...rest });
      if (transform !== undefined || opacity !== undefined) {
        writeNodeChange(tx, sceneId, nodeId, {
          ...(transform ? { transform } : {}),
          ...(opacity !== undefined ? { opacity } : {}),
        });
      }
    }),
  );
}
