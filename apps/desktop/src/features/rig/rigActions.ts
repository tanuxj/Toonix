/** Rig actions shared by the character mode bar, the inspector and the canvas menus. */
import {
  MOTION_PRESET_INFO,
  SKELETON_TEMPLATE_LABEL,
  type CharacterId,
  type ClipId,
  type MotionPreset,
  type NodeId,
  type SceneId,
  type SkeletonTemplate,
} from "@toonix/core";
import { requireEditor, useSession } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { confirmAction, toast } from "../../ui/overlays";
import { useRig } from "./rigState";

/** Adds a clip (blank or from a motion) to a character and opens it in Animate mode. */
export function newClip(characterId: CharacterId, preset: MotionPreset | null): ClipId | null {
  const result = requireEditor().execute("clip.create", {
    characterId,
    ...(preset ? { preset } : {}),
  });
  if (!result.ok) {
    toast("error", "Couldn't make the clip", result.error.message);
    return null;
  }
  const { clipId, missing } = result.value;
  const rig = useRig.getState();
  rig.setMode("animate");
  rig.openClip(characterId, clipId);
  if (missing.length > 0) {
    toast(
      "info",
      `${preset ? MOTION_PRESET_INFO[preset].label : "Clip"}: some body parts weren't found`,
      `Give bones these jobs in Bones mode to animate them too: ${missing.join(", ")}.`,
    );
  }
  return clipId;
}

export async function deleteClip(characterId: CharacterId, clipId: ClipId): Promise<void> {
  const doc = useSession.getState().project?.editor.document;
  const clip = doc?.characters[characterId]?.clips[clipId];
  if (!doc || !clip) return;
  let uses = 0;
  for (const scene of Object.values(doc.scenes)) {
    for (const node of Object.values(scene.nodes)) {
      if (node.type === "character") uses += node.clips.filter((p) => p.clipId === clipId).length;
    }
  }
  const ok = await confirmAction({
    title: `Delete the clip "${clip.name}"?`,
    message:
      uses > 0
        ? `It is used ${String(uses)} ${uses === 1 ? "time" : "times"} in scenes; those uses are removed too.`
        : "Its keyframes are removed.",
    confirmLabel: "Delete clip",
    danger: true,
  });
  if (!ok) return;
  const result = requireEditor().execute("clip.delete", { characterId, clipId });
  if (!result.ok) toast("error", result.error.message);
  else if (useRig.getState().clipOf[characterId] === clipId) useRig.getState().openClip(characterId, null);
}

export function addSkeleton(characterId: CharacterId, template: SkeletonTemplate): void {
  const result = requireEditor().execute("rig.addSkeleton", { characterId, template });
  if (!result.ok) {
    toast("error", "Couldn't add the skeleton", result.error.message);
    return;
  }
  const { boneIds, bound } = result.value;
  toast(
    "success",
    `${SKELETON_TEMPLATE_LABEL[template]} skeleton added`,
    bound > 0
      ? `${String(boneIds.length)} bones; ${String(bound)} ${bound === 1 ? "part follows" : "parts follow"} the nearest bone. Drag joints to fit the drawing.`
      : `${String(boneIds.length)} bones. Drag joints to fit the drawing, then attach parts.`,
  );
}

export function autoAttach(characterId: CharacterId): void {
  const result = requireEditor().execute("rig.autoBind", { characterId });
  if (!result.ok) toast("error", result.error.message);
  else if (result.value.bound === 0) toast("info", "Every part already follows a bone.");
  else
    toast("success", `${String(result.value.bound)} ${result.value.bound === 1 ? "part" : "parts"} attached`);
}

/** Plays a clip on a placed character from a scene frame. */
export function placeClip(sceneId: SceneId, nodeId: NodeId, clipId: ClipId, startFrame: number): void {
  const result = requireEditor().execute("clip.place", { sceneId, nodeId, clipId, startFrame });
  if (!result.ok) toast("error", "Couldn't add the clip", result.error.message);
  else useStudio.getState().select([nodeId]);
}
