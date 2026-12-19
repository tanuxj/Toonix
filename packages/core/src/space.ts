/**
 * Node spaces: anything that holds a tree of scene nodes. A scene is one; a library character is
 * another (its parts). Node commands take a space ID, so drawing, grouping and arranging work the same
 * whether the user is editing a scene or a character.
 */
import { z } from "zod";
import {
  CharacterId,
  SceneId,
  type NodeId,
  type ProjectDocument,
  type PropertyTrack,
  type SceneNode,
  type TrackId,
} from "./schema.js";

export const SpaceId = z
  .union([SceneId, CharacterId])
  .describe("A scene ID, or a character ID to work on that character's parts.");
export type SpaceId = z.infer<typeof SpaceId>;

export interface NodeSpace {
  name: string;
  nodes: Record<NodeId, SceneNode>;
  /** Top-level node IDs, bottom to top in drawing order. */
  rootIds: NodeId[];
  /** Only scenes have animation tracks. */
  tracks?: Record<TrackId, PropertyTrack>;
}

export function isCharacterId(id: string): id is CharacterId {
  return CharacterId.safeParse(id).success;
}

export function spaceOf(doc: ProjectDocument, id: string): NodeSpace | undefined {
  return isCharacterId(id) ? doc.characters[id] : doc.scenes[id as SceneId];
}

/** Scene node IDs of every instance of a character, per scene. */
export function instancesOf(
  doc: ProjectDocument,
  characterId: CharacterId,
): { sceneId: SceneId; nodeId: NodeId }[] {
  const out: { sceneId: SceneId; nodeId: NodeId }[] = [];
  for (const sceneId of doc.sceneOrder) {
    const scene = doc.scenes[sceneId];
    if (!scene) continue;
    for (const node of Object.values(scene.nodes)) {
      if (node.type === "character" && node.characterId === characterId)
        out.push({ sceneId, nodeId: node.id });
    }
  }
  return out;
}
