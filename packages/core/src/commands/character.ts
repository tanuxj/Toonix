/**
 * Character library commands. A character is a named set of parts (head, eyes, arms...) stored once in
 * `project.characters`; scenes place it with `character` instance nodes, so editing the character's
 * parts (node commands with the character's ID as `sceneId`) changes every scene that uses it.
 */
import { z } from "zod";
import {
  CharacterId,
  EntityName,
  IDENTITY_TRANSFORM,
  NodeId,
  SceneId,
  type Character,
  type CharacterId as CharacterIdType,
  type NodeId as NodeIdType,
} from "../schema.js";
import { instancesOf } from "../space.js";
import {
  copySubtree,
  forgetNodes,
  requireNode,
  requireScene,
  siblingList,
  subtreeIds,
  uniqueName,
} from "./helpers.js";
import { CommandError, defineCommand } from "./types.js";

const Description = z.string().max(4000);
const Tags = z
  .array(z.string().trim().min(1).max(60))
  .max(50)
  .transform((tags) => [...new Set(tags)]);

function requireCharacter(
  doc: { characters: Record<CharacterIdType, Character> },
  characterId: CharacterIdType,
): Character {
  const character = doc.characters[characterId];
  if (!character) throw new CommandError("not_found", `Character ${characterId} does not exist.`);
  return character;
}

function emptyCharacter(id: CharacterIdType, name: string, description = "", tags: string[] = []): Character {
  return { id, name, description, tags, nodes: {}, rootIds: [], bones: {}, clips: {}, voice: null };
}

export const createCharacter = defineCommand({
  name: "character.create",
  title: "New character",
  description:
    "Creates an empty character in the project's character library. Add its parts with node commands, passing the character's ID as sceneId. Returns the character's ID.",
  destructive: false,
  payload: z
    .object({ name: EntityName.optional(), description: Description.optional(), tags: Tags.optional() })
    .strict(),
  run({ doc, ids }, payload) {
    const id = ids.next("character") as CharacterIdType;
    const taken = Object.values(doc.characters).map((c) => c.name);
    const name = payload.name ?? uniqueName("Character", taken);
    doc.characters[id] = emptyCharacter(id, name, payload.description, payload.tags);
    return { characterId: id };
  },
});

export const updateCharacter = defineCommand({
  name: "character.update",
  title: "Edit character details",
  description: "Changes a character's name, description or tags.",
  destructive: false,
  payload: z
    .object({
      characterId: CharacterId,
      name: EntityName.optional(),
      description: Description.optional(),
      tags: Tags.optional(),
    })
    .strict(),
  run({ doc }, { characterId, name, description, tags }) {
    const character = requireCharacter(doc, characterId);
    if (name !== undefined) character.name = name;
    if (description !== undefined) character.description = description;
    if (tags !== undefined) character.tags = tags;
  },
});

export const deleteCharacter = defineCommand({
  name: "character.delete",
  title: "Delete character",
  description:
    "Deletes a character from the library and removes every placed copy of it from all scenes (with their animation). Script lines spoken by it keep their text but lose the speaker.",
  destructive: true,
  payload: z.object({ characterId: CharacterId }).strict(),
  run({ doc }, { characterId }) {
    requireCharacter(doc, characterId);
    const instances = instancesOf(doc, characterId);
    for (const { sceneId, nodeId } of instances) {
      const scene = requireScene(doc, sceneId);
      const node = scene.nodes[nodeId];
      if (!node) continue;
      const list = siblingList(scene, node);
      list.splice(list.indexOf(nodeId), 1);
      delete scene.nodes[nodeId];
      forgetNodes(doc, sceneId, new Set([nodeId]));
    }
    for (const block of doc.script.blocks) {
      if (block.characterId === characterId) block.characterId = null;
    }
    delete doc.characters[characterId];
    return { removedInstances: instances.length };
  },
});

export const duplicateCharacter = defineCommand({
  name: "character.duplicate",
  title: "Duplicate character",
  description:
    "Copies a character (parts, rig, clips, details) into a new, independent library character. Returns the copy's ID.",
  destructive: false,
  payload: z.object({ characterId: CharacterId, name: EntityName.optional() }).strict(),
  run({ doc, ids }, { characterId, name }) {
    const source = requireCharacter(doc, characterId);
    // Every ID inside a character is a unique random token, so remapping the serialised copy is exact.
    let json = JSON.stringify(source);
    const remap = (oldId: string, kind: "node" | "bone" | "clip" | "track" | "keyframe") => {
      json = json.split(`"${oldId}"`).join(`"${ids.next(kind)}"`);
    };
    for (const id of Object.keys(source.nodes)) remap(id, "node");
    for (const id of Object.keys(source.bones)) remap(id, "bone");
    for (const clip of Object.values(source.clips)) {
      remap(clip.id, "clip");
      for (const track of Object.values(clip.tracks)) {
        remap(track.id, "track");
        for (const key of track.keyframes) remap(key.id, "keyframe");
      }
    }
    const copy = JSON.parse(json) as Character;
    const id = ids.next("character") as CharacterIdType;
    const taken = Object.values(doc.characters).map((c) => c.name);
    copy.id = id;
    copy.name =
      name ??
      (taken.includes(`${source.name} copy`)
        ? uniqueName(`${source.name} copy`, taken, 2)
        : `${source.name} copy`);
    doc.characters[id] = copy;
    return { characterId: id };
  },
});

export const characterFromNodes = defineCommand({
  name: "character.fromNodes",
  title: "Make character",
  description:
    "Turns objects in a scene (they must share a parent) into a new library character: they become its parts, and a placed copy of the character takes their place in the scene. `origin` (in the parent's space, e.g. the feet or the centre) becomes the character's anchor point. Returns the character's ID and the placed copy's ID.",
  destructive: false,
  payload: z
    .object({
      sceneId: SceneId,
      nodeIds: z.array(NodeId).min(1).max(10_000),
      name: EntityName.optional(),
      description: Description.optional(),
      origin: z.object({ x: z.number(), y: z.number() }).strict().optional(),
    })
    .strict(),
  run({ doc, ids }, { sceneId, nodeIds, name, description, origin = { x: 0, y: 0 } }) {
    const scene = requireScene(doc, sceneId);
    const first = requireNode(scene, nodeIds[0] as NodeIdType);
    const parentId = first.parentId;
    for (const id of nodeIds) {
      const node = requireNode(scene, id);
      if (node.parentId !== parentId) {
        throw new CommandError("not_allowed", "Only objects with the same parent can become a character.");
      }
      for (const memberId of subtreeIds(scene, id)) {
        const member = requireNode(scene, memberId);
        if (member.locked) throw new CommandError("not_allowed", `${member.name} is locked.`);
        if (member.type === "character") {
          throw new CommandError("not_allowed", "A character cannot contain another character.");
        }
      }
    }
    const siblings = siblingList(scene, first);
    const ordered = [...new Set(nodeIds)].sort((a, b) => siblings.indexOf(a) - siblings.indexOf(b));
    const insertAt = Math.max(...ordered.map((id) => siblings.indexOf(id))) - ordered.length + 1;

    const characterId = ids.next("character") as CharacterIdType;
    const taken = Object.values(doc.characters).map((c) => c.name);
    const characterName = name ?? uniqueName("Character", taken);
    const character = emptyCharacter(characterId, characterName, description);
    // Parts keep their IDs and move house. The instance sits at `origin`, so each top part shifts by
    // -origin: translate(origin) · translate(-origin) · part = part, and nothing moves on screen.
    const moved = new Set<NodeIdType>();
    for (const id of ordered) {
      for (const memberId of subtreeIds(scene, id)) {
        const member = requireNode(scene, memberId);
        const copy = JSON.parse(JSON.stringify(member)) as typeof member;
        if (memberId === id) {
          copy.parentId = null;
          copy.transform.x -= origin.x;
          copy.transform.y -= origin.y;
        }
        character.nodes[memberId] = copy;
        moved.add(memberId);
      }
      character.rootIds.push(id);
    }
    for (const id of ordered) siblings.splice(siblings.indexOf(id), 1);
    for (const id of moved) delete scene.nodes[id];
    for (const track of Object.values(scene.tracks)) {
      if (track.target.kind === "node" && moved.has(track.target.nodeId)) delete scene.tracks[track.id];
    }
    doc.characters[characterId] = character;

    const instanceId = ids.next("node") as NodeIdType;
    scene.nodes[instanceId] = {
      id: instanceId,
      name: characterName,
      parentId,
      type: "character",
      characterId,
      clips: [],
      transform: { ...IDENTITY_TRANSFORM, x: origin.x, y: origin.y },
      opacity: 1,
      visible: true,
      locked: false,
    };
    siblings.splice(Math.max(0, insertAt), 0, instanceId);
    return { characterId, instanceId };
  },
});

export const detachCharacter = defineCommand({
  name: "character.detach",
  title: "Break apart character",
  description:
    "Replaces a placed character in a scene with a group holding editable copies of its parts. The library character and its other placed copies are unchanged. Returns the group's ID.",
  destructive: false,
  payload: z.object({ sceneId: SceneId, nodeId: NodeId }).strict(),
  run({ doc, ids }, { sceneId, nodeId }) {
    const scene = requireScene(doc, sceneId);
    const instance = requireNode(scene, nodeId);
    if (instance.type !== "character") {
      throw new CommandError("not_allowed", `${instance.name} is not a placed character.`);
    }
    if (instance.locked) throw new CommandError("not_allowed", `${instance.name} is locked.`);
    const character = requireCharacter(doc, instance.characterId);
    const groupId = ids.next("node") as NodeIdType;
    const nextId = () => ids.next("node") as NodeIdType;
    const children = character.rootIds.map((rootId) =>
      copySubtree((id) => character.nodes[id], rootId, groupId, scene.nodes, nextId),
    );
    scene.nodes[groupId] = {
      id: groupId,
      name: instance.name,
      parentId: instance.parentId,
      type: "group",
      children,
      transform: { ...instance.transform },
      opacity: instance.opacity,
      visible: instance.visible,
      locked: false,
    };
    const list = siblingList(scene, instance);
    list.splice(list.indexOf(nodeId), 1, groupId);
    delete scene.nodes[nodeId];
    // The group keeps the placed character's own motion; its bones are gone, and so is their posing.
    for (const track of Object.values(scene.tracks)) {
      if (track.target.kind === "node" && track.target.nodeId === nodeId) track.target.nodeId = groupId;
      else if (track.target.kind === "instanceBone" && track.target.nodeId === nodeId)
        delete scene.tracks[track.id];
    }
    return { groupId };
  },
});
