/** Clipboard paste and shape-to-path conversion. */
import { z } from "zod";
import { ellipseSegments, polylineSegments, rectSegments } from "../paths.js";
import {
  NodeId,
  SceneNode,
  type NodeId as NodeIdType,
  type PathSegment,
  type SceneNode as SceneNodeType,
} from "../schema.js";
import { SpaceId, isCharacterId } from "../space.js";
import { copySubtree, requireNode, requireSpace } from "./helpers.js";
import { CommandError, defineCommand } from "./types.js";

export const pasteNodes = defineCommand({
  name: "node.paste",
  title: "Paste",
  description:
    "Adds copies of objects taken from the clipboard (`nodes`: every object of the copied trees; `rootIds`: the top ones, bottom to top) on top of the destination's objects, offset by (offsetX, offsetY). Images, drawings and characters must exist in this project. Returns the new objects' IDs.",
  destructive: false,
  payload: z
    .object({
      sceneId: SpaceId,
      parentId: NodeId.nullable().optional(),
      nodes: z.array(SceneNode).min(1).max(10_000),
      rootIds: z.array(NodeId).min(1).max(10_000),
      offsetX: z.number().optional(),
      offsetY: z.number().optional(),
    })
    .strict(),
  run({ doc, ids }, { sceneId, parentId = null, nodes, rootIds, offsetX = 0, offsetY = 0 }) {
    const space = requireSpace(doc, sceneId);
    const byId = new Map<NodeIdType, SceneNodeType>(nodes.map((n) => [n.id, n]));
    for (const rootId of rootIds) {
      if (!byId.has(rootId)) throw new CommandError("invalid_payload", `Copied object ${rootId} is missing.`);
    }
    const destination = (() => {
      if (parentId === null) return space.rootIds;
      const parent = requireNode(space, parentId);
      if (parent.type !== "group") throw new CommandError("not_allowed", `${parent.name} is not a group.`);
      if (parent.locked) throw new CommandError("not_allowed", `${parent.name} is locked.`);
      return parent.children;
    })();
    const created: Record<NodeIdType, SceneNodeType> = {};
    const nextId = () => ids.next("node") as NodeIdType;
    const tops = rootIds.map((rootId) =>
      copySubtree((id) => byId.get(id), rootId, parentId, created, nextId),
    );
    for (const node of Object.values(created)) {
      if (node.type === "image" || node.type === "svg") {
        const asset = doc.assets[node.assetId];
        if (asset?.kind !== node.type) {
          throw new CommandError(
            "not_found",
            `"${node.name}" uses an ${node.type} that is not in this project.`,
          );
        }
      }
      if (node.type === "character") {
        if (isCharacterId(sceneId)) {
          throw new CommandError("not_allowed", "A character cannot contain another character.");
        }
        if (!doc.characters[node.characterId]) {
          throw new CommandError("not_found", `"${node.name}" is a character that is not in this project.`);
        }
      }
      node.locked = false;
      space.nodes[node.id] = node;
    }
    for (const id of tops) {
      const top = requireNode(space, id);
      top.transform.x += offsetX;
      top.transform.y += offsetY;
    }
    destination.push(...tops);
    return { nodeIds: tops };
  },
});

export const convertToPath = defineCommand({
  name: "node.toPath",
  title: "Convert to path",
  description:
    "Turns a rectangle, ellipse, line or polygon into an editable vector path with the same look, so its points can be moved. The object keeps its ID, name, position and animation.",
  destructive: false,
  payload: z.object({ sceneId: SpaceId, nodeId: NodeId }).strict(),
  run({ doc }, { sceneId, nodeId }) {
    const space = requireSpace(doc, sceneId);
    const node = requireNode(space, nodeId);
    if (node.locked) throw new CommandError("not_allowed", `${node.name} is locked.`);
    let segments: PathSegment[];
    if (node.type === "rect") segments = rectSegments(0, 0, node.width, node.height, node.cornerRadius);
    else if (node.type === "ellipse") segments = ellipseSegments(0, 0, node.radiusX, node.radiusY);
    else if (node.type === "polygon") segments = polylineSegments(node.points, node.closed);
    else throw new CommandError("not_allowed", `${node.name} cannot be converted to a path.`);
    space.nodes[nodeId] = {
      id: node.id,
      name: node.name,
      parentId: node.parentId,
      transform: { ...node.transform },
      opacity: node.opacity,
      visible: node.visible,
      locked: false,
      type: "path",
      segments,
      fillRule: "nonzero",
      fill: { ...node.fill },
      stroke: { ...node.stroke, paint: { ...node.stroke.paint } },
    };
    return { nodeId };
  },
});
