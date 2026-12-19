import type { Draft } from "immer";
import type { BoneId, CharacterId, NodeId, ProjectDocument, Scene, SceneId, SceneNode } from "../schema.js";
import { isCharacterId, type NodeSpace, type SpaceId } from "../space.js";
import { CommandError } from "./types.js";

export function requireScene(doc: Draft<ProjectDocument>, sceneId: SceneId): Draft<Scene> {
  const scene = doc.scenes[sceneId];
  if (!scene) throw new CommandError("not_found", `Scene ${sceneId} does not exist.`);
  return scene;
}

/** A scene or a library character: anything node commands can work in. */
export function requireSpace(doc: Draft<ProjectDocument>, spaceId: SpaceId): Draft<NodeSpace> {
  if (isCharacterId(spaceId)) {
    const character = doc.characters[spaceId];
    if (!character) throw new CommandError("not_found", `Character ${spaceId} does not exist.`);
    return character;
  }
  return requireScene(doc, spaceId);
}

export function requireNode(space: Draft<NodeSpace>, nodeId: NodeId): Draft<SceneNode> {
  const node = space.nodes[nodeId];
  if (!node) throw new CommandError("not_found", `Object ${nodeId} is not in "${space.name}".`);
  return node;
}

/** The sibling list a node lives in: its parent group's children, or the scene's root list. */
export function siblingList(scene: Draft<NodeSpace>, node: Draft<SceneNode>): NodeId[] {
  if (node.parentId === null) return scene.rootIds;
  const parent = scene.nodes[node.parentId];
  if (parent?.type !== "group") {
    throw new CommandError("internal", `Object ${node.id} has a parent that is not a group.`);
  }
  return parent.children;
}

/** IDs of a node and all of its descendants, parents before children. */
export function subtreeIds(scene: Draft<NodeSpace> | NodeSpace, rootId: NodeId): NodeId[] {
  const out: NodeId[] = [];
  const stack: NodeId[] = [rootId];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined) break;
    const node = scene.nodes[id];
    if (!node) continue;
    out.push(id);
    if (node.type === "group") stack.push(...[...node.children].reverse());
  }
  return out;
}

/** Picks "Base N" with the smallest N >= start that is not already taken. */
export function uniqueName(base: string, taken: Iterable<string>, start = 1): string {
  const used = new Set(taken);
  for (let n = start; ; n += 1) {
    const candidate = `${base} ${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

/**
 * Copies a node and everything inside it into `target` with fresh IDs (JSON-cloned, so drafts and
 * frozen documents are both fine as sources). `idMap` records old -> new IDs. Returns the copy's ID.
 */
export function copySubtree(
  read: (id: NodeId) => SceneNode | undefined,
  rootId: NodeId,
  parentId: NodeId | null,
  target: Record<NodeId, SceneNode>,
  nextId: () => NodeId,
  idMap: Map<NodeId, NodeId> = new Map(),
  seen: Set<NodeId> = new Set(),
): NodeId {
  const source = read(rootId);
  if (!source || seen.has(rootId)) {
    throw new CommandError("invalid_payload", `Object ${rootId} is missing or part of a cycle.`);
  }
  seen.add(rootId);
  const newId = nextId();
  idMap.set(rootId, newId);
  const copy = JSON.parse(JSON.stringify(source)) as SceneNode;
  copy.id = newId;
  copy.parentId = parentId;
  target[newId] = copy;
  if (copy.type === "group" && source.type === "group") {
    copy.children = source.children.map((child) =>
      copySubtree(read, child, newId, target, nextId, idMap, seen),
    );
  }
  return newId;
}

/**
 * Cleans up after objects leave a space: scene tracks that animate them (or the bones of a placed
 * character among them) and, in a character, bone bindings and clip tracks of the parts.
 */
export function forgetNodes(
  doc: Draft<ProjectDocument>,
  spaceId: SpaceId,
  doomed: ReadonlySet<NodeId>,
): void {
  if (doomed.size === 0) return;
  if (isCharacterId(spaceId)) {
    const character = doc.characters[spaceId];
    if (!character) return;
    for (const bone of Object.values(character.bones)) {
      if (bone.boundNodeIds.some((id) => doomed.has(id)))
        bone.boundNodeIds = bone.boundNodeIds.filter((id) => !doomed.has(id));
    }
    for (const clip of Object.values(character.clips)) {
      for (const track of Object.values(clip.tracks)) {
        if (track.target.kind === "node" && doomed.has(track.target.nodeId)) delete clip.tracks[track.id];
      }
    }
    return;
  }
  const scene = doc.scenes[spaceId];
  if (!scene) return;
  for (const track of Object.values(scene.tracks)) {
    const t = track.target;
    if ((t.kind === "node" || t.kind === "instanceBone") && doomed.has(t.nodeId))
      delete scene.tracks[track.id];
  }
}

/** Removes every track that animates the given bones of a character: in its clips and in scenes. */
export function forgetBones(
  doc: Draft<ProjectDocument>,
  characterId: CharacterId,
  doomed: ReadonlySet<BoneId>,
): void {
  const character = doc.characters[characterId];
  if (!character || doomed.size === 0) return;
  for (const clip of Object.values(character.clips)) {
    for (const track of Object.values(clip.tracks)) {
      if (track.target.kind === "bone" && doomed.has(track.target.boneId)) delete clip.tracks[track.id];
    }
  }
  for (const scene of Object.values(doc.scenes)) {
    for (const track of Object.values(scene.tracks)) {
      const t = track.target;
      if (t.kind !== "instanceBone" || !doomed.has(t.boneId)) continue;
      const instance = scene.nodes[t.nodeId];
      if (instance?.type === "character" && instance.characterId === characterId)
        delete scene.tracks[track.id];
    }
  }
}
