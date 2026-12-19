/**
 * Cross-entity invariants that a schema alone cannot express: record keys match IDs, every node sits in
 * exactly one place in its tree, references point at entities that exist, keyframes are ordered.
 *
 * The schema says "this is a well-formed node"; integrity says "this document hangs together".
 * It runs when a project is loaded and, in development and tests, after every command.
 */
import type { NodeId, ProjectDocument, PropertyTrack, SceneNode, TrackTarget } from "./schema.js";

export interface IntegrityIssue {
  /** Dotted location, e.g. `scenes.scn_x.nodes.nod_y`. */
  path: string;
  message: string;
}

function checkRecordKeys(
  record: Record<string, { id: string }>,
  path: string,
  issues: IntegrityIssue[],
): void {
  for (const [key, value] of Object.entries(record)) {
    if (key !== value.id)
      issues.push({ path: `${path}.${key}`, message: `Key does not match id ${value.id}` });
  }
}

/** Checks a node tree (a scene's or a character's): parents, children and root order agree, no cycles. */
function checkNodeTree(
  nodes: Record<string, SceneNode>,
  rootIds: readonly NodeId[],
  path: string,
  issues: IntegrityIssue[],
): void {
  checkRecordKeys(nodes, `${path}.nodes`, issues);
  const placements = new Map<string, number>();
  const place = (id: string): void => {
    placements.set(id, (placements.get(id) ?? 0) + 1);
  };

  for (const id of rootIds) {
    const node = nodes[id];
    place(id);
    if (!node) issues.push({ path: `${path}.rootIds`, message: `Unknown node ${id}` });
    else if (node.parentId !== null) {
      issues.push({ path: `${path}.rootIds`, message: `Root node ${id} has parent ${node.parentId}` });
    }
  }

  for (const node of Object.values(nodes)) {
    if (node.type === "group") {
      for (const childId of node.children) {
        place(childId);
        const child = nodes[childId];
        if (!child)
          issues.push({ path: `${path}.nodes.${node.id}.children`, message: `Unknown node ${childId}` });
        else if (child.parentId !== node.id) {
          issues.push({
            path: `${path}.nodes.${childId}`,
            message: `Listed as a child of ${node.id} but parentId is ${String(child.parentId)}`,
          });
        }
      }
    }
    if (node.parentId !== null) {
      const parent = nodes[node.parentId];
      if (!parent || parent.type !== "group") {
        issues.push({
          path: `${path}.nodes.${node.id}`,
          message: `Parent ${node.parentId} is not a group here`,
        });
      }
    }
  }

  for (const id of Object.keys(nodes)) {
    const count = placements.get(id) ?? 0;
    if (count !== 1) {
      issues.push({
        path: `${path}.nodes.${id}`,
        message: `Node appears ${count} times in the tree (expected 1)`,
      });
    }
  }

  // Cycle check: walking up from any node must reach a root within nodes.length steps.
  const limit = Object.keys(nodes).length;
  for (const node of Object.values(nodes)) {
    let current: SceneNode | undefined = node;
    let steps = 0;
    while (current && current.parentId !== null && steps <= limit) {
      current = nodes[current.parentId];
      steps += 1;
    }
    if (steps > limit)
      issues.push({ path: `${path}.nodes.${node.id}`, message: "Parent chain forms a cycle" });
  }
}

function checkNodeReferences(
  doc: ProjectDocument,
  nodes: Record<string, SceneNode>,
  path: string,
  issues: IntegrityIssue[],
): void {
  for (const node of Object.values(nodes)) {
    if (node.type === "image" || node.type === "svg") {
      const asset = doc.assets[node.assetId];
      if (!asset) issues.push({ path: `${path}.nodes.${node.id}`, message: `Missing asset ${node.assetId}` });
      else if (asset.kind !== node.type) {
        issues.push({
          path: `${path}.nodes.${node.id}`,
          message: `Asset ${asset.id} is ${asset.kind}, not ${node.type}`,
        });
      }
    }
    if (node.type === "character" && !doc.characters[node.characterId]) {
      issues.push({ path: `${path}.nodes.${node.id}`, message: `Missing character ${node.characterId}` });
    }
  }
}

/**
 * Track checks shared by scenes and clips: one track per target property, keyframes in order, and a
 * target that exists (`problem` returns why it does not, or null).
 */
function checkTracks(
  tracks: Record<string, PropertyTrack>,
  path: string,
  issues: IntegrityIssue[],
  problem: (target: TrackTarget, property: PropertyTrack["property"]) => string | null,
): void {
  checkRecordKeys(tracks, path, issues);
  const trackKeys = new Set<string>();
  for (const track of Object.values(tracks)) {
    const trackPath = `${path}.${track.id}`;
    const why = problem(track.target, track.property);
    if (why) issues.push({ path: trackPath, message: why });
    const t = track.target;
    const targetKey =
      t.kind === "node"
        ? t.nodeId
        : t.kind === "bone"
          ? t.boneId
          : t.kind === "instanceBone"
            ? `${t.nodeId}/${t.boneId}`
            : "camera";
    const key = `${targetKey}:${track.property}`;
    if (trackKeys.has(key)) issues.push({ path: trackPath, message: `Second track for ${key}` });
    trackKeys.add(key);
    for (let i = 1; i < track.keyframes.length; i += 1) {
      const prev = track.keyframes[i - 1];
      const cur = track.keyframes[i];
      if (prev && cur && cur.frame <= prev.frame) {
        issues.push({ path: trackPath, message: `Keyframes out of order at frame ${cur.frame}` });
      }
    }
  }
}

export function checkIntegrity(doc: ProjectDocument): IntegrityIssue[] {
  const issues: IntegrityIssue[] = [];

  checkRecordKeys(doc.assets, "assets", issues);
  checkRecordKeys(doc.characters, "characters", issues);
  checkRecordKeys(doc.scenes, "scenes", issues);

  const ordered = new Set<string>();
  for (const id of doc.sceneOrder) {
    if (ordered.has(id)) issues.push({ path: "sceneOrder", message: `Scene ${id} listed twice` });
    ordered.add(id);
    if (!doc.scenes[id]) issues.push({ path: "sceneOrder", message: `Unknown scene ${id}` });
  }
  for (const id of Object.keys(doc.scenes)) {
    if (!ordered.has(id)) issues.push({ path: `scenes.${id}`, message: "Scene is missing from sceneOrder" });
  }

  for (const character of Object.values(doc.characters)) {
    const path = `characters.${character.id}`;
    checkNodeTree(character.nodes, character.rootIds, path, issues);
    checkNodeReferences(doc, character.nodes, path, issues);
    for (const node of Object.values(character.nodes)) {
      if (node.type === "character") {
        issues.push({
          path: `${path}.nodes.${node.id}`,
          message: "A character cannot contain another character",
        });
      }
    }
    checkRecordKeys(character.bones, `${path}.bones`, issues);
    checkRecordKeys(character.clips, `${path}.clips`, issues);
    const boundTo = new Map<string, string>();
    const roles = new Map<string, string>();
    for (const bone of Object.values(character.bones)) {
      const bonePath = `${path}.bones.${bone.id}`;
      if (bone.parentId !== null && !character.bones[bone.parentId]) {
        issues.push({ path: bonePath, message: `Missing parent bone ${bone.parentId}` });
      }
      // Walking up must reach a root within bones.length steps.
      let current: typeof bone | undefined = bone;
      let steps = 0;
      const limit = Object.keys(character.bones).length;
      while (current?.parentId && steps <= limit) {
        current = character.bones[current.parentId];
        steps += 1;
      }
      if (steps > limit) issues.push({ path: bonePath, message: "Bone parents form a cycle" });
      if (bone.minRotation !== null && bone.maxRotation !== null && bone.minRotation > bone.maxRotation) {
        issues.push({ path: bonePath, message: "Bend limits are the wrong way round" });
      }
      if (bone.role) {
        const holder = roles.get(bone.role);
        if (holder) issues.push({ path: bonePath, message: `Role ${bone.role} is also held by ${holder}` });
        roles.set(bone.role, bone.id);
      }
      for (const nodeId of bone.boundNodeIds) {
        if (!character.nodes[nodeId]) {
          issues.push({ path: bonePath, message: `Bound to missing part ${nodeId}` });
        }
        const other = boundTo.get(nodeId);
        if (other) issues.push({ path: bonePath, message: `Part ${nodeId} is also bound to ${other}` });
        boundTo.set(nodeId, bone.id);
      }
    }
    for (const clip of Object.values(character.clips)) {
      checkTracks(clip.tracks, `${path}.clips.${clip.id}.tracks`, issues, (target, property) => {
        if (target.kind === "node")
          return character.nodes[target.nodeId] ? null : `Animates missing part ${target.nodeId}`;
        if (target.kind === "bone") {
          if (!character.bones[target.boneId]) return `Animates missing bone ${target.boneId}`;
          return property === "opacity" ? "Bones have no opacity" : null;
        }
        return `A clip cannot animate a ${target.kind} target`;
      });
    }
  }

  for (const scene of Object.values(doc.scenes)) {
    const path = `scenes.${scene.id}`;
    checkNodeTree(scene.nodes, scene.rootIds, path, issues);
    checkNodeReferences(doc, scene.nodes, path, issues);
    checkTracks(scene.tracks, `${path}.tracks`, issues, (target, property) => {
      if (target.kind === "node")
        return scene.nodes[target.nodeId] ? null : `Animates missing node ${target.nodeId}`;
      if (target.kind === "instanceBone") {
        const node = scene.nodes[target.nodeId];
        if (node?.type !== "character")
          return `Poses a bone of ${target.nodeId}, which is not a placed character`;
        if (!doc.characters[node.characterId]?.bones[target.boneId])
          return `Poses missing bone ${target.boneId}`;
        return property === "opacity" ? "Bones have no opacity" : null;
      }
      return target.kind === "bone" ? "Scene tracks cannot animate a character's own bones" : null;
    });
    for (const node of Object.values(scene.nodes)) {
      if (node.type !== "character") continue;
      const character = doc.characters[node.characterId];
      const placementIds = new Set<string>();
      for (const placement of node.clips) {
        const placementPath = `${path}.nodes.${node.id}.clips.${placement.id}`;
        if (placementIds.has(placement.id))
          issues.push({ path: placementPath, message: "Placement listed twice" });
        placementIds.add(placement.id);
        if (character && !character.clips[placement.clipId]) {
          issues.push({ path: placementPath, message: `Plays missing clip ${placement.clipId}` });
        }
      }
    }

    checkRecordKeys(scene.audioTracks, `${path}.audioTracks`, issues);
    const audioOrder = new Set(scene.audioTrackOrder);
    if (audioOrder.size !== scene.audioTrackOrder.length) {
      issues.push({ path: `${path}.audioTrackOrder`, message: "Audio track listed twice" });
    }
    for (const track of Object.values(scene.audioTracks)) {
      if (!audioOrder.has(track.id)) {
        issues.push({
          path: `${path}.audioTracks.${track.id}`,
          message: "Audio track missing from audioTrackOrder",
        });
      }
      checkRecordKeys(track.clips, `${path}.audioTracks.${track.id}.clips`, issues);
      for (const clip of Object.values(track.clips)) {
        const asset = doc.assets[clip.assetId];
        if (asset?.kind !== "audio") {
          issues.push({
            path: `${path}.audioTracks.${track.id}.clips.${clip.id}`,
            message: `Missing audio asset ${clip.assetId}`,
          });
        }
        if (clip.outSec <= clip.inSec) {
          issues.push({
            path: `${path}.audioTracks.${track.id}.clips.${clip.id}`,
            message: "Trim end is before trim start",
          });
        }
      }
    }
    for (const id of scene.audioTrackOrder) {
      if (!scene.audioTracks[id])
        issues.push({ path: `${path}.audioTrackOrder`, message: `Unknown audio track ${id}` });
    }
  }

  const blockIds = new Set<string>();
  for (const [i, block] of doc.script.blocks.entries()) {
    const path = `script.blocks.${String(i)}`;
    if (blockIds.has(block.id)) issues.push({ path, message: `Script line ${block.id} listed twice` });
    blockIds.add(block.id);
    if (block.characterId && !doc.characters[block.characterId]) {
      issues.push({ path, message: `Unknown character ${block.characterId}` });
    }
    if (block.sceneId && !doc.scenes[block.sceneId])
      issues.push({ path, message: `Unknown scene ${block.sceneId}` });
  }
  return issues;
}
