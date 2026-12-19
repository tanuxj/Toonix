import { z } from "zod";
import { createBasicNode } from "../factories.js";
import {
  AssetId,
  Color,
  EntityName,
  NodeId,
  CharacterId,
  Transform,
  type NodeId as NodeIdType,
} from "../schema.js";
import { PathSegments } from "../paths.js";
import { SpaceId, isCharacterId } from "../space.js";
import { forgetNodes, requireNode, requireSpace, siblingList, subtreeIds, uniqueName } from "./helpers.js";
import { CommandError, defineCommand } from "./types.js";

const Size = z.number().min(0).max(100_000);

const StrokeInput = z
  .object({
    /** Null for no stroke. */
    color: Color.nullable(),
    width: z.number().min(0).max(1000),
    join: z.enum(["miter", "round", "bevel"]).optional(),
    cap: z.enum(["butt", "round", "square"]).optional(),
  })
  .strict();

/** What `node.create` can make. */
export const BasicShape = z.discriminatedUnion("type", [
  z.object({ type: z.literal("group") }).strict(),
  z
    .object({
      type: z.literal("rect"),
      width: Size,
      height: Size,
      cornerRadius: Size.optional(),
      fill: Color.optional(),
    })
    .strict(),
  z.object({ type: z.literal("ellipse"), radiusX: Size, radiusY: Size, fill: Color.optional() }).strict(),
  z
    .object({
      type: z.literal("polygon"),
      points: z
        .array(z.number())
        .min(4)
        .max(20_000)
        .refine((p) => p.length % 2 === 0, "Points come in x, y pairs"),
      closed: z.boolean(),
      fill: Color.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("text"),
      text: z.string().max(20_000),
      fontSize: z.number().min(1).max(2000).optional(),
      fill: Color.optional(),
    })
    .strict(),
  z.object({ type: z.literal("image"), assetId: AssetId, width: Size, height: Size }).strict(),
  z.object({ type: z.literal("svg"), assetId: AssetId, width: Size, height: Size }).strict(),
  z
    .object({
      type: z.literal("path"),
      segments: PathSegments,
      fillRule: z.enum(["nonzero", "evenodd"]).optional(),
      /** Null for no fill. */
      fill: Color.nullable().optional(),
      stroke: StrokeInput.optional(),
    })
    .strict(),
  z.object({ type: z.literal("character"), characterId: CharacterId }).strict(),
]);

const DEFAULT_NAMES: Record<z.infer<typeof BasicShape>["type"], string> = {
  group: "Group",
  rect: "Rectangle",
  ellipse: "Ellipse",
  polygon: "Shape",
  text: "Text",
  image: "Image",
  svg: "Drawing",
  path: "Path",
  character: "Character",
};

export const createNode = defineCommand({
  name: "node.create",
  title: "Add object",
  description:
    "Adds a shape, vector path, text, empty group, an image/SVG asset, or an instance of a library character to a scene (or to a character's parts), on top of its siblings. Optionally inside a group (parentId). Returns the new object's ID.",
  destructive: false,
  payload: z
    .object({
      sceneId: SpaceId,
      parentId: NodeId.nullable().optional(),
      name: EntityName.optional(),
      transform: Transform.partial().strict().optional(),
      shape: BasicShape,
    })
    .strict(),
  run({ doc, ids }, payload) {
    const scene = requireSpace(doc, payload.sceneId);
    const parentId = payload.parentId ?? null;
    if (parentId !== null) {
      const parent = requireNode(scene, parentId);
      if (parent.type !== "group") throw new CommandError("not_allowed", `${parent.name} is not a group.`);
      if (parent.locked) throw new CommandError("not_allowed", `${parent.name} is locked.`);
    }
    let assetName: string | undefined;
    if (payload.shape.type === "image" || payload.shape.type === "svg") {
      const asset = doc.assets[payload.shape.assetId];
      if (!asset) throw new CommandError("not_found", `Asset ${payload.shape.assetId} does not exist.`);
      if (asset.kind !== payload.shape.type) {
        throw new CommandError(
          "invalid_payload",
          `${asset.name} is ${asset.kind}, not ${payload.shape.type}.`,
        );
      }
      assetName = asset.name;
    }
    if (payload.shape.type === "character") {
      if (isCharacterId(payload.sceneId)) {
        throw new CommandError("not_allowed", "A character cannot contain another character.");
      }
      const character = doc.characters[payload.shape.characterId];
      if (!character) {
        throw new CommandError("not_found", `Character ${payload.shape.characterId} does not exist.`);
      }
      assetName = character.name;
    }
    const id = ids.next("node") as NodeIdType;
    const taken = Object.values(scene.nodes).map((n) => n.name);
    let name = payload.name;
    if (name === undefined && assetName !== undefined) {
      // "Tree", then "Tree 2", "Tree 3" for further copies of the same asset or character.
      name = taken.includes(assetName) ? uniqueName(assetName, taken, 2) : assetName;
    }
    name ??= uniqueName(DEFAULT_NAMES[payload.shape.type], taken);
    const node = createBasicNode({ id, name, parentId, transform: payload.transform, spec: payload.shape });
    scene.nodes[id] = node;
    if (parentId === null) scene.rootIds.push(id);
    else {
      const parent = scene.nodes[parentId];
      if (parent?.type === "group") parent.children.push(id);
    }
    return { nodeId: id };
  },
});

export const updateNode = defineCommand({
  name: "node.update",
  title: "Edit object",
  description:
    "Changes an object's transform (position, rotation, scale, pivot), opacity, visibility, lock or name. Locked objects only accept unlocking, visibility and renaming.",
  destructive: false,
  payload: z
    .object({
      sceneId: SpaceId,
      nodeId: NodeId,
      transform: Transform.partial().strict().optional(),
      opacity: z.number().min(0).max(1).optional(),
      visible: z.boolean().optional(),
      locked: z.boolean().optional(),
      name: EntityName.optional(),
    })
    .strict(),
  run({ doc }, payload) {
    const scene = requireSpace(doc, payload.sceneId);
    const node = requireNode(scene, payload.nodeId);
    const staysLocked = payload.locked ?? node.locked;
    if (staysLocked && (payload.transform !== undefined || payload.opacity !== undefined)) {
      throw new CommandError(
        "not_allowed",
        `${node.name} is locked. Unlock it before moving or restyling it.`,
      );
    }
    if (payload.transform) Object.assign(node.transform, payload.transform);
    if (payload.opacity !== undefined) node.opacity = payload.opacity;
    if (payload.visible !== undefined) node.visible = payload.visible;
    if (payload.locked !== undefined) node.locked = payload.locked;
    if (payload.name !== undefined) node.name = payload.name;
  },
});

export const deleteNodes = defineCommand({
  name: "node.delete",
  title: "Delete objects",
  description:
    "Deletes objects from a scene, including everything inside deleted groups and their animation tracks. Locked objects are refused.",
  destructive: true,
  payload: z.object({ sceneId: SpaceId, nodeIds: z.array(NodeId).min(1).max(10_000) }).strict(),
  run({ doc }, { sceneId, nodeIds }) {
    const scene = requireSpace(doc, sceneId);
    const doomed = new Set<NodeIdType>();
    for (const nodeId of nodeIds) {
      const node = requireNode(scene, nodeId);
      for (const id of subtreeIds(scene, nodeId)) {
        const member = scene.nodes[id];
        if (member?.locked) throw new CommandError("not_allowed", `${member.name} is locked.`);
        doomed.add(id);
      }
      // Detach the top of each deleted subtree from wherever it sits (skip if its parent is also going).
      if (node.parentId === null || !nodeIds.includes(node.parentId)) {
        const siblings = siblingList(scene, node);
        const index = siblings.indexOf(nodeId);
        if (index !== -1) siblings.splice(index, 1);
      }
    }
    for (const id of doomed) delete scene.nodes[id];
    forgetNodes(doc, sceneId, doomed);
    return { deleted: doomed.size };
  },
});
