import type { Draft } from "immer";
import { z } from "zod";
import { IDENTITY, invert, matrixOf, multiply, transformFromMatrix, type Mat } from "../geometry.js";
import { Color, NodeId, type NodeId as NodeIdType, type PropertyTrack, type SceneNode } from "../schema.js";
import { PathSegments } from "../paths.js";
import { bindingOf } from "../rig.js";
import { SpaceId, isCharacterId, type NodeSpace } from "../space.js";
import {
  copySubtree,
  forgetNodes,
  requireNode,
  requireSpace,
  siblingList,
  subtreeIds,
  uniqueName,
} from "./helpers.js";
import { CommandError, defineCommand } from "./types.js";

/** World matrix of a node's parent (identity for top-level nodes). */
export function parentWorldMatrix(
  scene: NodeSpace | Draft<NodeSpace>,
  node: SceneNode | Draft<SceneNode>,
): Mat {
  let m: Mat = IDENTITY;
  let parentId = node.parentId;
  const chain: Mat[] = [];
  while (parentId !== null) {
    const parent = scene.nodes[parentId];
    if (!parent) break;
    chain.push(matrixOf(parent.transform));
    parentId = parent.parentId;
  }
  for (let i = chain.length - 1; i >= 0; i--) m = multiply(m, chain[i] ?? IDENTITY);
  return m;
}

export function worldMatrixOf(scene: NodeSpace | Draft<NodeSpace>, node: SceneNode | Draft<SceneNode>): Mat {
  return multiply(parentWorldMatrix(scene, node), matrixOf(node.transform));
}

const Size = z.number().min(0).max(100_000);
const PaintInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z.object({ kind: z.literal("solid"), color: Color }).strict(),
]);

/** Which property belongs to which object type. */
const PROPS_BY_TYPE: Record<SceneNode["type"], readonly string[]> = {
  group: [],
  rect: ["width", "height", "cornerRadius", "fill", "stroke"],
  ellipse: ["radiusX", "radiusY", "fill", "stroke"],
  polygon: ["points", "closed", "fill", "stroke"],
  path: ["segments", "fillRule", "fill", "stroke"],
  text: ["text", "fontSize", "fontWeight", "fontFamily", "align", "lineHeight", "maxWidth", "fill"],
  image: ["width", "height"],
  svg: ["width", "height"],
  character: [],
};

export const setNodeProps = defineCommand({
  name: "node.setProps",
  title: "Edit object",
  description:
    "Changes shape properties: size (width/height, radiusX/radiusY), cornerRadius, polygon points, path segments and fill rule, fill, stroke, and text content and styling. Only properties that exist on the object's type are accepted. Locked objects are refused.",
  destructive: false,
  payload: z
    .object({
      sceneId: SpaceId,
      nodeId: NodeId,
      props: z
        .object({
          width: Size,
          height: Size,
          cornerRadius: Size,
          radiusX: Size,
          radiusY: Size,
          points: z
            .array(z.number())
            .min(4)
            .max(20_000)
            .refine((p) => p.length % 2 === 0, "Points come in x, y pairs"),
          closed: z.boolean(),
          segments: PathSegments,
          fillRule: z.enum(["nonzero", "evenodd"]),
          fill: PaintInput,
          stroke: z
            .object({
              paint: PaintInput,
              width: z.number().min(0).max(1000),
              join: z.enum(["miter", "round", "bevel"]),
              cap: z.enum(["butt", "round", "square"]),
            })
            .partial()
            .strict(),
          text: z.string().max(20_000),
          fontSize: z.number().min(1).max(2000),
          fontWeight: z.number().int().min(100).max(900),
          fontFamily: z.string().min(1).max(200),
          align: z.enum(["left", "center", "right"]),
          lineHeight: z.number().min(0.5).max(4),
          maxWidth: z.number().min(1).max(100_000).nullable(),
        })
        .partial()
        .strict(),
    })
    .strict(),
  run({ doc }, { sceneId, nodeId, props }) {
    const scene = requireSpace(doc, sceneId);
    const node = requireNode(scene, nodeId);
    if (node.locked) throw new CommandError("not_allowed", `${node.name} is locked.`);
    const allowed = PROPS_BY_TYPE[node.type];
    for (const key of Object.keys(props)) {
      if (!allowed.includes(key)) {
        throw new CommandError("invalid_payload", `A ${node.type} object has no "${key}" property.`);
      }
    }
    const target = node as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(props)) {
      if (key === "stroke") {
        const stroke = target.stroke as Record<string, unknown>;
        Object.assign(stroke, value);
      } else {
        target[key] = value;
      }
    }
  },
});

export const reorderNode = defineCommand({
  name: "node.reorder",
  title: "Change stacking order",
  description:
    "Moves an object in front of or behind its siblings: front, back, forward (one step up) or backward (one step down).",
  destructive: false,
  payload: z
    .object({ sceneId: SpaceId, nodeId: NodeId, to: z.enum(["front", "back", "forward", "backward"]) })
    .strict(),
  run({ doc }, { sceneId, nodeId, to }) {
    const scene = requireSpace(doc, sceneId);
    const node = requireNode(scene, nodeId);
    const list = siblingList(scene, node);
    const from = list.indexOf(nodeId);
    const target =
      to === "front" ? list.length - 1 : to === "back" ? 0 : to === "forward" ? from + 1 : from - 1;
    const index = Math.max(0, Math.min(list.length - 1, target));
    if (index === from) return { moved: false };
    list.splice(from, 1);
    list.splice(index, 0, nodeId);
    return { moved: true };
  },
});

/** Detaches nodes and inserts them under `parentId` at `index`, keeping where they appear on screen. */
function reparent(
  scene: Draft<NodeSpace>,
  nodeIds: readonly NodeIdType[],
  parentId: NodeIdType | null,
  index: number | undefined,
): void {
  const parentMatrix = parentId === null ? IDENTITY : worldMatrixOf(scene, requireNode(scene, parentId));
  const toParent = invert(parentMatrix);
  const worlds = nodeIds.map((id) => worldMatrixOf(scene, requireNode(scene, id)));
  nodeIds.forEach((id) => {
    const node = requireNode(scene, id);
    const list = siblingList(scene, node);
    list.splice(list.indexOf(id), 1);
  });
  const destination =
    parentId === null
      ? scene.rootIds
      : (() => {
          const parent = requireNode(scene, parentId);
          if (parent.type !== "group")
            throw new CommandError("not_allowed", `${parent.name} is not a group.`);
          if (parent.locked) throw new CommandError("not_allowed", `${parent.name} is locked.`);
          return parent.children;
        })();
  const at = Math.max(0, Math.min(destination.length, index ?? destination.length));
  destination.splice(at, 0, ...nodeIds);
  nodeIds.forEach((id, i) => {
    const node = requireNode(scene, id);
    node.parentId = parentId;
    const local = multiply(toParent, worlds[i] ?? IDENTITY);
    node.transform = transformFromMatrix(local, node.transform.pivotX, node.transform.pivotY);
  });
}

function assertMovable(scene: Draft<NodeSpace>, nodeIds: readonly NodeIdType[], parentId: NodeIdType | null) {
  for (const id of nodeIds) {
    const node = requireNode(scene, id);
    if (node.locked) throw new CommandError("not_allowed", `${node.name} is locked.`);
    if (parentId !== null && subtreeIds(scene, id).includes(parentId)) {
      throw new CommandError("not_allowed", `${node.name} cannot go inside itself.`);
    }
  }
}

export const moveNodes = defineCommand({
  name: "node.move",
  title: "Move in layers",
  description:
    "Moves objects to another place in the layer hierarchy: into a group (parentId) or to the top level (null), at a position among the new siblings (index, 0 = bottom). Objects keep their on-screen position.",
  destructive: false,
  payload: z
    .object({
      sceneId: SpaceId,
      nodeIds: z.array(NodeId).min(1).max(10_000),
      parentId: NodeId.nullable(),
      index: z.number().int().min(0).optional(),
    })
    .strict(),
  run({ doc }, { sceneId, nodeIds, parentId, index }) {
    const scene = requireSpace(doc, sceneId);
    assertMovable(scene, nodeIds, parentId);
    // Indices refer to the destination list after the moving nodes are taken out of it.
    reparent(scene, nodeIds, parentId, index);
  },
});

export const groupNodes = defineCommand({
  name: "node.group",
  title: "Group",
  description:
    "Puts objects that share a parent into a new group, placed where the top-most of them was. Objects keep their on-screen position. Returns the group's ID.",
  destructive: false,
  payload: z
    .object({
      sceneId: SpaceId,
      nodeIds: z.array(NodeId).min(1).max(10_000),
      /** The group's rotation/scale centre in the parent's space (usually the selection's centre). */
      pivot: z.object({ x: z.number(), y: z.number() }).strict().optional(),
      name: z.string().trim().min(1).max(120).optional(),
    })
    .strict(),
  run({ doc, ids }, { sceneId, nodeIds, pivot, name }) {
    const scene = requireSpace(doc, sceneId);
    const first = requireNode(scene, nodeIds[0] as NodeIdType);
    const parentId = first.parentId;
    for (const id of nodeIds) {
      if (requireNode(scene, id).parentId !== parentId) {
        throw new CommandError("not_allowed", "Only objects with the same parent can be grouped.");
      }
    }
    assertMovable(scene, nodeIds, null);
    const siblings = siblingList(scene, first);
    // Keep the original stacking order inside the group.
    const ordered = [...nodeIds].sort((a, b) => siblings.indexOf(a) - siblings.indexOf(b));
    const insertAt = Math.max(...ordered.map((id) => siblings.indexOf(id))) - ordered.length + 1;
    const groupId = ids.next("node") as NodeIdType;
    const taken = Object.values(scene.nodes).map((n) => n.name);
    const p = pivot ?? { x: 0, y: 0 };
    // translate(p) · translate(-p) is the identity, so the children keep their transforms and stay
    // put; the pivot only sets the point the group rotates and scales around.
    for (const id of ordered) siblings.splice(siblings.indexOf(id), 1);
    siblings.splice(Math.max(0, insertAt), 0, groupId);
    scene.nodes[groupId] = {
      id: groupId,
      name: name ?? uniqueName("Group", taken),
      parentId,
      type: "group",
      children: ordered,
      transform: { x: p.x, y: p.y, rotation: 0, scaleX: 1, scaleY: 1, pivotX: p.x, pivotY: p.y },
      opacity: 1,
      visible: true,
      locked: false,
    };
    for (const id of ordered) requireNode(scene, id).parentId = groupId;
    return { groupId };
  },
});

export const ungroupNode = defineCommand({
  name: "node.ungroup",
  title: "Ungroup",
  description:
    "Removes a group and puts its objects in the group's place. Objects keep their on-screen position. Animation tracks of the group itself are removed.",
  destructive: false,
  payload: z.object({ sceneId: SpaceId, groupId: NodeId }).strict(),
  run({ doc }, { sceneId, groupId }) {
    const scene = requireSpace(doc, sceneId);
    const group = requireNode(scene, groupId);
    if (group.type !== "group") throw new CommandError("not_allowed", `${group.name} is not a group.`);
    if (group.locked) throw new CommandError("not_allowed", `${group.name} is locked.`);
    const children = [...group.children];
    const list = siblingList(scene, group);
    const index = list.indexOf(groupId);
    reparent(scene, children, group.parentId, index + 1);
    const after = siblingList(scene, group);
    after.splice(after.indexOf(groupId), 1);
    delete scene.nodes[groupId];
    // Parts of a character that followed a bone through the group now follow it themselves.
    if (isCharacterId(sceneId)) {
      const character = doc.characters[sceneId];
      const bone = Object.values(character?.bones ?? {}).find((b) => b.boundNodeIds.includes(groupId));
      if (character && bone) {
        const bound = bindingOf(character.bones);
        for (const child of children) if (!bound.has(child)) bone.boundNodeIds.push(child);
      }
    }
    forgetNodes(doc, sceneId, new Set([groupId]));
    return { nodeIds: children };
  },
});

export const duplicateNodes = defineCommand({
  name: "node.duplicate",
  title: "Duplicate",
  description:
    "Copies objects (with everything inside groups, and their animation) and places each copy just above its original, offset by (offsetX, offsetY). Returns the copies' IDs.",
  destructive: false,
  payload: z
    .object({
      sceneId: SpaceId,
      nodeIds: z.array(NodeId).min(1).max(10_000),
      offsetX: z.number().optional(),
      offsetY: z.number().optional(),
    })
    .strict(),
  run({ doc, ids }, { sceneId, nodeIds, offsetX = 20, offsetY = 20 }) {
    const scene = requireSpace(doc, sceneId);
    // Skip nodes whose ancestor is also being duplicated: the ancestor's copy already contains them.
    const chosen = new Set(nodeIds);
    const tops = nodeIds.filter((id) => {
      let parent = requireNode(scene, id).parentId;
      while (parent !== null) {
        if (chosen.has(parent)) return false;
        parent = scene.nodes[parent]?.parentId ?? null;
      }
      return true;
    });
    const copies: NodeIdType[] = [];
    const taken = new Set(Object.values(scene.nodes).map((n) => n.name));
    const copyName = (base: string) => {
      let candidate = `${base} copy`;
      for (let n = 2; taken.has(candidate); n++) candidate = `${base} copy ${n}`;
      taken.add(candidate);
      return candidate;
    };
    const copiedIds = new Map<NodeIdType, NodeIdType>();
    const nextId = () => ids.next("node") as NodeIdType;
    for (const id of tops) {
      const source = requireNode(scene, id);
      const copyId = copySubtree((n) => scene.nodes[n], id, source.parentId, scene.nodes, nextId, copiedIds);
      const top = requireNode(scene, copyId);
      top.name = copyName(source.name);
      top.transform.x += offsetX;
      top.transform.y += offsetY;
      const list = siblingList(scene, source);
      list.splice(list.indexOf(id) + 1, 0, copyId);
      copies.push(copyId);
    }
    const tracks = scene.tracks ?? {};
    for (const track of Object.values(tracks)) {
      if (track.target.kind !== "node" && track.target.kind !== "instanceBone") continue;
      const copyOf = copiedIds.get(track.target.nodeId);
      if (copyOf === undefined) continue;
      const copy = JSON.parse(JSON.stringify(track)) as PropertyTrack;
      copy.id = ids.next("track") as PropertyTrack["id"];
      if (copy.target.kind === "node" || copy.target.kind === "instanceBone") copy.target.nodeId = copyOf;
      for (const key of copy.keyframes) key.id = ids.next("keyframe") as typeof key.id;
      tracks[copy.id] = copy;
    }
    // Copies of a character's parts follow the same bones as their originals.
    if (isCharacterId(sceneId)) {
      for (const bone of Object.values(doc.characters[sceneId]?.bones ?? {})) {
        for (const id of [...bone.boundNodeIds]) {
          const copyOf = copiedIds.get(id);
          if (copyOf !== undefined) bone.boundNodeIds.push(copyOf);
        }
      }
    }
    return { nodeIds: copies };
  },
});
