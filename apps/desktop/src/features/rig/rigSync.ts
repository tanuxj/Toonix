/**
 * Keeps the rigging UI state in step with the project: a fresh start for each project and each opened
 * character, and no selected bone that is gone or whose placed character is no longer selected.
 */
import { useEffect } from "react";
import { useSession } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { parseBoneKey, useRig } from "./rigState";

function reconcile(): void {
  const rig = useRig.getState();
  if (rig.posing) {
    const studio = useStudio.getState();
    const doc = useSession.getState().project?.editor.document;
    const only = studio.selectedNodeIds.length === 1 ? studio.selectedNodeIds[0] : undefined;
    const node = only && studio.activeSceneId ? doc?.scenes[studio.activeSceneId]?.nodes[only] : undefined;
    if (studio.editingCharacterId || node?.type !== "character") rig.setPosing(false);
  }
  const key = rig.selectedBone;
  if (!key) return;
  const doc = useSession.getState().project?.editor.document;
  const studio = useStudio.getState();
  const { nodeId, boneId } = parseBoneKey(key);
  let alive = false;
  if (doc && nodeId === null && studio.editingCharacterId) {
    alive = doc.characters[studio.editingCharacterId]?.bones[boneId] !== undefined && rig.mode !== "parts";
  } else if (doc && nodeId && !studio.editingCharacterId && studio.activeSceneId) {
    const node = doc.scenes[studio.activeSceneId]?.nodes[nodeId];
    alive =
      node?.type === "character" &&
      doc.characters[node.characterId]?.bones[boneId] !== undefined &&
      studio.selectedNodeIds.length === 1 &&
      studio.selectedNodeIds[0] === nodeId;
  }
  if (!alive) rig.selectBone(null);
}

export function useRigSync(): void {
  const project = useSession((s) => s.project);
  useEffect(() => {
    useRig.getState().reset();
    const editor = project?.editor;
    const offDoc = editor?.subscribe(reconcile);
    const offStudio = useStudio.subscribe((state, prev) => {
      if (
        state.editingCharacterId !== prev.editingCharacterId ||
        state.activeSceneId !== prev.activeSceneId
      ) {
        const rig = useRig.getState();
        rig.setMode("parts");
        rig.setPosing(false);
        rig.selectBone(null);
        rig.setClipFrame(0);
      } else if (state.selectedNodeIds !== prev.selectedNodeIds) {
        reconcile();
      }
    });
    return () => {
      offDoc?.();
      offStudio();
    };
  }, [project]);
}
