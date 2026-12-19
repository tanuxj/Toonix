/**
 * Skeletal animation: bone hierarchies, poses, rigid skinning, clip playback with blending, inverse
 * kinematics, ready-made skeletons and motions. Pure functions shared by the commands, the engine (so
 * what is drawn is what plays) and the editor's posing tools.
 *
 * Model: every bone has a rest (setup) pose stored in the document. A pose is a set of bone values
 * (x, y, rotation, scale) at some moment. A part bound to a bone keeps where it sat relative to the bone
 * at rest: its matrix is `poseWorld(bone) · inverse(restWorld(bone)) · restMatrix(part)`. So editing
 * the rest pose re-places the skeleton without moving any drawing, and posing moves the drawings.
 */
import { clampProperty, valueAt } from "./animation.js";
import {
  IDENTITY,
  apply,
  applyLinear,
  boundsOfPoints,
  invert,
  matrixOf,
  multiply,
  transformRect,
  unionRects,
  type Mat,
  type Point,
  type Rect,
} from "./geometry.js";
import { distanceToSegment, pathBounds } from "./paths.js";
import type {
  AnimatableProperty,
  AnimationClip,
  Bone,
  BoneId,
  BoneRole,
  Character,
  ClipId,
  ClipPlacement,
  Easing,
  NodeId,
  PropertyTrack,
  SceneNode,
} from "./schema.js";

const DEG = Math.PI / 180;

/** Properties a bone can animate. */
export const BONE_PROPERTIES = ["rotation", "x", "y", "scaleX", "scaleY"] as const;
export type BoneProperty = (typeof BONE_PROPERTIES)[number];

export function isBoneProperty(property: AnimatableProperty): property is BoneProperty {
  return property !== "opacity";
}

export const BONE_PROPERTY_LABEL: Record<BoneProperty, string> = {
  rotation: "Rotation",
  x: "Offset X",
  y: "Offset Y",
  scaleX: "Stretch",
  scaleY: "Thickness",
};

export const BONE_ROLE_LABEL: Record<BoneRole, string> = {
  hips: "Hips",
  spine: "Spine",
  chest: "Chest",
  neck: "Neck",
  head: "Head",
  upperArmL: "Left upper arm",
  forearmL: "Left forearm",
  handL: "Left hand",
  upperArmR: "Right upper arm",
  forearmR: "Right forearm",
  handR: "Right hand",
  thighL: "Left thigh",
  shinL: "Left shin",
  footL: "Left foot",
  thighR: "Right thigh",
  shinR: "Right shin",
  footR: "Right foot",
  tail: "Tail",
};

export interface BonePose {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
}

export type Pose = ReadonlyMap<BoneId, BonePose>;

export function restPose(bone: Bone): BonePose {
  return { x: bone.x, y: bone.y, rotation: bone.rotation, scaleX: 1, scaleY: 1 };
}

/** The rest value of one bone property. */
export function boneRestValue(bone: Bone, property: BoneProperty): number {
  return restPose(bone)[property];
}

/** translate(x, y) · rotate(rotation) · scale(scaleX, scaleY): bone space to its parent's space. */
export function boneLocalMatrix(pose: BonePose): Mat {
  return matrixOf({ ...pose, pivotX: 0, pivotY: 0 });
}

/** Keeps a rotation inside the bone's bend limits. */
export function clampBoneRotation(bone: Pick<Bone, "minRotation" | "maxRotation">, rotation: number): number {
  let r = rotation;
  if (bone.minRotation !== null && r < bone.minRotation) r = bone.minRotation;
  if (bone.maxRotation !== null && r > bone.maxRotation) r = bone.maxRotation;
  return r;
}

/**
 * Bones with every parent before its children. A bone whose parent is missing counts as a root; bones
 * caught in a parent cycle (which commands and integrity checks refuse) are left out.
 */
export function bonesInOrder(bones: Readonly<Record<BoneId, Bone>>): Bone[] {
  const out: Bone[] = [];
  const state = new Map<BoneId, "visiting" | "done" | "bad">();
  const visit = (bone: Bone): boolean => {
    const s = state.get(bone.id);
    if (s === "done") return true;
    if (s === "visiting" || s === "bad") {
      state.set(bone.id, "bad");
      return false;
    }
    state.set(bone.id, "visiting");
    const parent = bone.parentId ? bones[bone.parentId] : undefined;
    if (parent && !visit(parent)) {
      state.set(bone.id, "bad");
      return false;
    }
    state.set(bone.id, "done");
    out.push(bone);
    return true;
  };
  for (const bone of Object.values(bones)) visit(bone);
  return out;
}

/** Each bone's matrix in character space for a pose (bones missing from it use their rest pose). */
export function boneWorlds(bones: Readonly<Record<BoneId, Bone>>, pose?: Pose): Map<BoneId, Mat> {
  const out = new Map<BoneId, Mat>();
  for (const bone of bonesInOrder(bones)) {
    const parent = bone.parentId ? out.get(bone.parentId) : undefined;
    out.set(bone.id, multiply(parent ?? IDENTITY, boneLocalMatrix(pose?.get(bone.id) ?? restPose(bone))));
  }
  return out;
}

/** A bone's base and tip in the space its world matrix maps to. */
export function boneEnds(world: Mat, length: number): { start: Point; end: Point } {
  return { start: apply(world, { x: 0, y: 0 }), end: apply(world, { x: length, y: 0 }) };
}

/**
 * Per bone, the matrix that carries a part from where it sits at rest to where the pose puts it:
 * `poseWorld · inverse(restWorld)`. Bones not moved by the pose map to the identity.
 */
export function skinDeltas(bones: Readonly<Record<BoneId, Bone>>, pose: Pose): Map<BoneId, Mat> {
  const rest = boneWorlds(bones);
  const posed = boneWorlds(bones, pose);
  const out = new Map<BoneId, Mat>();
  for (const [id, world] of posed) {
    const r = rest.get(id);
    if (r) out.set(id, multiply(world, invert(r)));
  }
  return out;
}

/** Which bone each bound part follows (the first bone listing it, if two ever do). */
export function bindingOf(bones: Readonly<Record<BoneId, Bone>>): Map<NodeId, BoneId> {
  const out = new Map<NodeId, BoneId>();
  for (const bone of Object.values(bones)) {
    for (const nodeId of bone.boundNodeIds) if (!out.has(nodeId)) out.set(nodeId, bone.id);
  }
  return out;
}

/** True when `boneId` is `ancestorId` or sits somewhere below it. */
export function isBoneInside(
  bones: Readonly<Record<BoneId, Bone>>,
  boneId: BoneId,
  ancestorId: BoneId,
): boolean {
  let current: Bone | undefined = bones[boneId];
  let steps = 0;
  const limit = Object.keys(bones).length;
  while (current && steps <= limit) {
    if (current.id === ancestorId) return true;
    current = current.parentId ? bones[current.parentId] : undefined;
    steps += 1;
  }
  return false;
}

/**
 * Rest values that put a bone from `start` to `end` (character space) under a parent whose world matrix
 * is `parentWorld`.
 */
export function boneFromPoints(
  parentWorld: Mat,
  start: Point,
  end: Point,
): { x: number; y: number; rotation: number; length: number } {
  const inv = invert(parentWorld);
  const origin = apply(inv, start);
  const dir = applyLinear(inv, { x: end.x - start.x, y: end.y - start.y });
  const length = Math.hypot(dir.x, dir.y);
  const rotation = length > 1e-9 ? Math.atan2(dir.y, dir.x) / DEG : 0;
  return { x: round(origin.x), y: round(origin.y), rotation: round(rotation), length: round(length) };
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

// ----------------------------------------------------------------------------------- clip playback

export type PartValues = Partial<Record<AnimatableProperty, number>>;
export type BoneTracks = Partial<Record<AnimatableProperty, PropertyTrack>>;

/** A character's state at a moment: every bone's pose, and the part properties animated by clips. */
export interface CharacterFrame {
  pose: Map<BoneId, BonePose>;
  parts: Map<NodeId, PartValues>;
}

export interface CharacterFrameInput {
  /** Frame on the scene timeline (with `placements`) or on the clip's own timeline (with `clipId`). */
  frame: number;
  /** Clips placed on a character in a scene. */
  placements?: readonly ClipPlacement[];
  /** Plays one clip directly (character editing). Takes precedence over `placements`. */
  clipId?: ClipId | null;
  /** Bone keyframes set in the scene for this placed character, by bone. They override the clips. */
  boneTracks?: ReadonlyMap<BoneId, BoneTracks>;
}

/**
 * Value of a looping clip's track at time t in [0, period): past the last keyframe the value travels
 * back to the first keyframe's value at `period`, so a cycle closes smoothly without a duplicate key.
 */
export function loopedValueAt(
  track: Pick<PropertyTrack, "keyframes">,
  t: number,
  period: number,
): number | undefined {
  const keys = track.keyframes;
  const first = keys[0];
  const last = keys[keys.length - 1];
  if (!first || !last) return undefined;
  if (keys.length > 1 && last.frame < period && (t > last.frame || t < first.frame)) {
    const from = last.frame - (t > last.frame ? 0 : period);
    const to = first.frame + (t > last.frame ? period : 0);
    const span = to - from;
    if (span <= 0) return last.value;
    const progress = (t - from) / span;
    return valueAt(
      {
        keyframes: [
          { ...last, frame: 0 },
          { ...first, frame: 1 },
        ],
      },
      progress,
    );
  }
  return valueAt(track, t);
}

/** Time inside a clip for a moment of a placement (scene frame `frame`). */
export function placementTime(
  clip: Pick<AnimationClip, "durationFrames" | "loop">,
  placement: ClipPlacement,
  frame: number,
): number {
  const t = (frame - placement.startFrame) * placement.speed;
  return clipTime(clip, t);
}

/** Wraps (looping) or clamps a time to a clip's length. */
export function clipTime(clip: Pick<AnimationClip, "durationFrames" | "loop">, t: number): number {
  const d = clip.durationFrames;
  if (clip.loop) return ((t % d) + d) % d;
  return Math.min(d, Math.max(0, t));
}

const boneKey = (boneId: BoneId, property: AnimatableProperty) => `b|${boneId}|${property}`;
const partKey = (nodeId: NodeId, property: AnimatableProperty) => `n|${nodeId}|${property}`;

function sampleClip(clip: AnimationClip, t: number, write: (key: string, value: number) => void): void {
  for (const track of Object.values(clip.tracks)) {
    const value = clip.loop ? loopedValueAt(track, t, clip.durationFrames) : valueAt(track, t);
    if (value === undefined) continue;
    if (track.target.kind === "bone") write(boneKey(track.target.boneId, track.property), value);
    else if (track.target.kind === "node") write(partKey(track.target.nodeId, track.property), value);
  }
}

function partBase(node: SceneNode | undefined, property: AnimatableProperty): number {
  if (!node) return property === "opacity" || property === "scaleX" || property === "scaleY" ? 1 : 0;
  return property === "opacity" ? node.opacity : node.transform[property];
}

/** Placements playing at `frame`, plus ones that just ended while a later clip blends in over them. */
function livePlacements(placements: readonly ClipPlacement[], frame: number): ClipPlacement[] {
  const ordered = placements
    .map((p, index) => ({ p, index }))
    .sort((a, b) => a.p.startFrame - b.p.startFrame || a.index - b.index)
    .map((e) => e.p);
  return ordered.filter((p, i) => {
    const end = p.startFrame + p.durationFrames;
    if (frame < p.startFrame) return false;
    if (frame < end) return true;
    return ordered
      .slice(i + 1)
      .some((q) => frame >= q.startFrame && frame < q.startFrame + q.blendFrames && end >= q.startFrame);
  });
}

/**
 * Evaluates a character at a moment: clips (layered in start order, each blending in over what is
 * underneath), then scene bone keyframes, then bend limits.
 */
export function characterFrame(character: Character, input: CharacterFrameInput): CharacterFrame {
  const values = new Map<string, number>();
  const baseOf = (key: string): number => {
    const known = values.get(key);
    if (known !== undefined) return known;
    const [kind, id, property] = key.split("|") as [string, string, AnimatableProperty];
    if (kind === "b") {
      const bone = character.bones[id as BoneId];
      return bone && isBoneProperty(property) ? boneRestValue(bone, property) : 0;
    }
    return partBase(character.nodes[id as NodeId], property);
  };
  const frame = input.frame;
  if (input.clipId) {
    const clip = character.clips[input.clipId];
    if (clip) {
      sampleClip(clip, clipTime(clip, frame), (key, value) => {
        values.set(key, value);
      });
    }
  } else if (input.placements && input.placements.length > 0) {
    for (const placement of livePlacements(input.placements, frame)) {
      const clip = character.clips[placement.clipId];
      if (!clip) continue;
      const t = placementTime(clip, placement, frame);
      const weight =
        placement.blendFrames > 0
          ? Math.min(1, Math.max(0, (frame - placement.startFrame) / placement.blendFrames))
          : 1;
      sampleClip(clip, t, (key, value) => {
        values.set(key, weight >= 1 ? value : baseOf(key) + (value - baseOf(key)) * weight);
      });
    }
  }
  for (const [boneId, tracks] of input.boneTracks ?? []) {
    for (const property of BONE_PROPERTIES) {
      const track = tracks[property];
      const value = track ? valueAt(track, frame) : undefined;
      if (value !== undefined) values.set(boneKey(boneId, property), value);
    }
  }
  const pose = new Map<BoneId, BonePose>();
  for (const bone of Object.values(character.bones)) {
    const p = restPose(bone);
    for (const property of BONE_PROPERTIES) {
      const v = values.get(boneKey(bone.id, property));
      if (v !== undefined) p[property] = v;
    }
    p.rotation = clampBoneRotation(bone, p.rotation);
    pose.set(bone.id, p);
  }
  const parts = new Map<NodeId, PartValues>();
  for (const [key, value] of values) {
    if (!key.startsWith("n|")) continue;
    const [, id, property] = key.split("|") as [string, NodeId, AnimatableProperty];
    let entry = parts.get(id);
    if (!entry) {
      entry = {};
      parts.set(id, entry);
    }
    entry[property] = clampProperty(property, value);
  }
  return { pose, parts };
}

/** The part with clip values applied. Identity-equal to the input when nothing changes. */
export function applyPartValues(node: SceneNode, values: PartValues | undefined): SceneNode {
  if (!values) return node;
  let transform = node.transform;
  let opacity = node.opacity;
  let changed = false;
  for (const [property, value] of Object.entries(values) as [AnimatableProperty, number][]) {
    if (property === "opacity") {
      if (value !== opacity) {
        opacity = value;
        changed = true;
      }
    } else if (transform[property] !== value) {
      if (transform === node.transform) transform = { ...transform };
      transform[property] = value;
      changed = true;
    }
  }
  return changed ? { ...node, transform, opacity } : node;
}

/** Scene keyframes on the bones of one placed character, by bone and property. */
export function instanceBoneTracks(
  tracks: Readonly<Record<string, PropertyTrack>> | undefined,
  instanceId: NodeId,
): Map<BoneId, BoneTracks> {
  const out = new Map<BoneId, BoneTracks>();
  for (const track of Object.values(tracks ?? {})) {
    if (track.target.kind !== "instanceBone" || track.target.nodeId !== instanceId) continue;
    let entry = out.get(track.target.boneId);
    if (!entry) {
      entry = {};
      out.set(track.target.boneId, entry);
    }
    entry[track.property] = track;
  }
  return out;
}

// --------------------------------------------------------------------------- inverse kinematics

/**
 * Cyclic coordinate descent: rotates the bones of `chain` (root first, tip last) so the tip of the last
 * bone reaches `target` (character space), respecting bend limits. Returns the new local rotations.
 */
export function solveIk(
  bones: Readonly<Record<BoneId, Bone>>,
  pose: Pose,
  chain: readonly BoneId[],
  target: Point,
  iterations = 24,
): Map<BoneId, number> {
  const working = new Map<BoneId, BonePose>();
  for (const bone of Object.values(bones)) working.set(bone.id, { ...(pose.get(bone.id) ?? restPose(bone)) });
  const tipBone = bones[chain[chain.length - 1] as BoneId];
  if (!tipBone) return new Map();
  const tipOf = (worlds: Map<BoneId, Mat>) =>
    boneEnds(worlds.get(tipBone.id) ?? IDENTITY, tipBone.length).end;
  for (let it = 0; it < iterations; it++) {
    for (let i = chain.length - 1; i >= 0; i--) {
      const id = chain[i] as BoneId;
      const bone = bones[id];
      const p = working.get(id);
      if (!bone || !p) continue;
      const worlds = boneWorlds(bones, working);
      const world = worlds.get(id) ?? IDENTITY;
      const joint = apply(world, { x: 0, y: 0 });
      const tip = tipOf(worlds);
      const a = Math.atan2(tip.y - joint.y, tip.x - joint.x);
      const b = Math.atan2(target.y - joint.y, target.x - joint.x);
      let delta = (b - a) / DEG;
      while (delta > 180) delta -= 360;
      while (delta < -180) delta += 360;
      // A mirrored parent turns the bone the other way.
      const parentWorld = bone.parentId ? worlds.get(bone.parentId) : undefined;
      if (parentWorld && parentWorld[0] * parentWorld[3] - parentWorld[1] * parentWorld[2] < 0)
        delta = -delta;
      p.rotation = clampBoneRotation(bone, p.rotation + delta);
    }
    const worlds = boneWorlds(bones, working);
    const tip = tipOf(worlds);
    if (Math.hypot(tip.x - target.x, tip.y - target.y) < 0.25) break;
  }
  const out = new Map<BoneId, number>();
  for (const id of chain) {
    const p = working.get(id);
    if (p) out.set(id, round(p.rotation));
  }
  return out;
}

/** The chain an IK drag of `boneId` moves: the bone and up to `length - 1` ancestors, root first. */
export function ikChain(bones: Readonly<Record<BoneId, Bone>>, boneId: BoneId, length = 2): BoneId[] {
  const chain: BoneId[] = [];
  let current: Bone | undefined = bones[boneId];
  while (current && chain.length < length) {
    chain.unshift(current.id);
    current = current.parentId ? bones[current.parentId] : undefined;
  }
  return chain;
}

// ------------------------------------------------------------------------- parts and auto-binding

/** Approximate bounds of a part's own geometry in its local space (text is estimated). */
export function partLocalBounds(node: SceneNode): Rect | null {
  switch (node.type) {
    case "rect":
    case "image":
    case "svg":
      return { x: 0, y: 0, width: node.width, height: node.height };
    case "ellipse":
      return { x: -node.radiusX, y: -node.radiusY, width: node.radiusX * 2, height: node.radiusY * 2 };
    case "polygon": {
      const pts: Point[] = [];
      for (let i = 0; i + 1 < node.points.length; i += 2)
        pts.push({ x: node.points[i] ?? 0, y: node.points[i + 1] ?? 0 });
      return boundsOfPoints(pts);
    }
    case "path":
      return pathBounds(node.segments);
    case "text": {
      const lines = node.text.split("\n");
      const longest = Math.max(1, ...lines.map((l) => l.length));
      return {
        x: 0,
        y: 0,
        width: node.maxWidth ?? longest * node.fontSize * 0.55,
        height: lines.length * node.fontSize * node.lineHeight,
      };
    }
    case "group":
    case "character":
      return null;
  }
}

/** Every part's matrix in character space at rest, parents before children. */
export function partRestWorlds(character: Pick<Character, "nodes" | "rootIds">): Map<NodeId, Mat> {
  const out = new Map<NodeId, Mat>();
  const visit = (ids: readonly NodeId[], parent: Mat, guard: Set<NodeId>) => {
    for (const id of ids) {
      const node = character.nodes[id];
      if (!node || guard.has(id)) continue;
      guard.add(id);
      const world = multiply(parent, matrixOf(node.transform));
      out.set(id, world);
      if (node.type === "group") visit(node.children, world, guard);
    }
  };
  visit(character.rootIds, IDENTITY, new Set());
  return out;
}

/** Bounds of each drawn (non-group) part in character space, at rest. */
export function partRestBounds(character: Pick<Character, "nodes" | "rootIds">): Map<NodeId, Rect> {
  const worlds = partRestWorlds(character);
  const out = new Map<NodeId, Rect>();
  for (const [id, world] of worlds) {
    const node = character.nodes[id];
    const local = node ? partLocalBounds(node) : null;
    if (local) out.set(id, transformRect(world, local));
  }
  return out;
}

/** Bounds of the whole drawing at rest, or null for a character with no drawn parts. */
export function characterRestBounds(character: Pick<Character, "nodes" | "rootIds">): Rect | null {
  return unionRects([...partRestBounds(character).values()]);
}

/**
 * The bone nearest to each drawn part (distance from the part's centre to the bone at rest), for parts
 * in `nodeIds` (default: every drawn part that follows no bone yet).
 */
export function nearestBones(character: Character, nodeIds?: readonly NodeId[]): Map<NodeId, BoneId> {
  const worlds = boneWorlds(character.bones);
  const segments = Object.values(character.bones).map((bone) => ({
    id: bone.id,
    ...boneEnds(worlds.get(bone.id) ?? IDENTITY, bone.length),
  }));
  const out = new Map<NodeId, BoneId>();
  if (segments.length === 0) return out;
  const bound = bindingOf(character.bones);
  const bounds = partRestBounds(character);
  const wanted = nodeIds ?? [...bounds.keys()].filter((id) => !bound.has(id));
  for (const id of wanted) {
    const box = bounds.get(id);
    if (!box) continue;
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    let best: BoneId | null = null;
    let bestDistance = Infinity;
    for (const s of segments) {
      const d = distanceToSegment(center, s.start, s.end);
      if (d < bestDistance - 1e-9) {
        bestDistance = d;
        best = s.id;
      }
    }
    if (best) out.set(id, best);
  }
  return out;
}

// ------------------------------------------------------------------------------ skeleton templates

export const SKELETON_TEMPLATES = ["person", "fourLegged"] as const;
export type SkeletonTemplate = (typeof SKELETON_TEMPLATES)[number];

export const SKELETON_TEMPLATE_LABEL: Record<SkeletonTemplate, string> = {
  person: "Person (two legs)",
  fourLegged: "Four-legged animal",
};

export interface TemplateBone {
  key: string;
  name: string;
  parent: string | null;
  role: BoneRole | null;
  start: Point;
  end: Point;
  minRotation?: number;
  maxRotation?: number;
}

/**
 * Bones of a ready-made skeleton fitted to a box (character space). Left and right are as seen on
 * screen. A person faces the viewer; a four-legged animal faces right.
 */
export function templateBones(template: SkeletonTemplate, box: Rect): TemplateBone[] {
  const { x, y, width: w, height: h } = box;
  const at = (fx: number, fy: number): Point => ({ x: round(x + w * fx), y: round(y + h * fy) });
  if (template === "person") {
    const cx = x + w / 2;
    // Body width: the drawing may include outstretched arms, so cap it against the height.
    const bw = Math.min(w, h * 0.45);
    const p = (dx: number, fy: number): Point => ({ x: round(cx + bw * dx), y: round(y + h * fy) });
    const out: TemplateBone[] = [
      { key: "hips", name: "Hips", parent: null, role: "hips", start: p(0, 0.56), end: p(0, 0.47) },
      {
        key: "spine",
        name: "Spine",
        parent: "hips",
        role: "spine",
        start: p(0, 0.47),
        end: p(0, 0.28),
        minRotation: -40,
        maxRotation: 40,
      },
      {
        key: "neck",
        name: "Neck",
        parent: "spine",
        role: "neck",
        start: p(0, 0.28),
        end: p(0, 0.23),
        minRotation: -45,
        maxRotation: 45,
      },
      {
        key: "head",
        name: "Head",
        parent: "neck",
        role: "head",
        start: p(0, 0.23),
        end: p(0, 0.03),
        minRotation: -40,
        maxRotation: 40,
      },
    ];
    for (const [side, sign] of [
      ["L", -1],
      ["R", 1],
    ] as const) {
      const label = side === "L" ? "Left" : "Right";
      out.push(
        {
          key: `upperArm${side}`,
          name: `${label} upper arm`,
          parent: "spine",
          role: `upperArm${side}`,
          start: p(sign * 0.3, 0.29),
          end: p(sign * 0.38, 0.45),
        },
        {
          key: `forearm${side}`,
          name: `${label} forearm`,
          parent: `upperArm${side}`,
          role: `forearm${side}`,
          start: p(sign * 0.38, 0.45),
          end: p(sign * 0.42, 0.59),
          ...(side === "L" ? { minRotation: -150, maxRotation: 10 } : { minRotation: -10, maxRotation: 150 }),
        },
        {
          key: `hand${side}`,
          name: `${label} hand`,
          parent: `forearm${side}`,
          role: `hand${side}`,
          start: p(sign * 0.42, 0.59),
          end: p(sign * 0.44, 0.65),
          minRotation: -70,
          maxRotation: 70,
        },
        {
          key: `thigh${side}`,
          name: `${label} thigh`,
          parent: "hips",
          role: `thigh${side}`,
          start: p(sign * 0.17, 0.56),
          end: p(sign * 0.19, 0.76),
        },
        {
          key: `shin${side}`,
          name: `${label} shin`,
          parent: `thigh${side}`,
          role: `shin${side}`,
          start: p(sign * 0.19, 0.76),
          end: p(sign * 0.19, 0.95),
          minRotation: -5,
          maxRotation: 150,
        },
        {
          key: `foot${side}`,
          name: `${label} foot`,
          parent: `shin${side}`,
          role: `foot${side}`,
          start: p(sign * 0.19, 0.95),
          end: p(sign * 0.3, 0.99),
          minRotation: -60,
          maxRotation: 60,
        },
      );
    }
    return out;
  }
  // Four-legged, side view facing right. Front legs take the arm roles, back legs the leg roles, so
  // the same walk and run motions work.
  const out: TemplateBone[] = [
    { key: "body", name: "Body", parent: null, role: "spine", start: at(0.3, 0.42), end: at(0.7, 0.42) },
    {
      key: "neck",
      name: "Neck",
      parent: "body",
      role: "neck",
      start: at(0.7, 0.42),
      end: at(0.8, 0.24),
      minRotation: -60,
      maxRotation: 60,
    },
    {
      key: "head",
      name: "Head",
      parent: "neck",
      role: "head",
      start: at(0.8, 0.24),
      end: at(0.98, 0.3),
      minRotation: -45,
      maxRotation: 45,
    },
    { key: "tail", name: "Tail", parent: "body", role: "tail", start: at(0.3, 0.42), end: at(0.06, 0.28) },
  ];
  for (const [side, label, dx] of [
    ["L", "Near", 0.02],
    ["R", "Far", -0.02],
  ] as const) {
    out.push(
      {
        key: `front${side}`,
        name: `${label} front leg`,
        parent: "body",
        role: `upperArm${side}`,
        start: at(0.68 + dx, 0.48),
        end: at(0.68 + dx, 0.72),
      },
      {
        key: `frontLow${side}`,
        name: `${label} front foot`,
        parent: `front${side}`,
        role: `forearm${side}`,
        start: at(0.68 + dx, 0.72),
        end: at(0.69 + dx, 0.98),
        minRotation: -100,
        maxRotation: 10,
      },
      {
        key: `back${side}`,
        name: `${label} back leg`,
        parent: "body",
        role: `thigh${side}`,
        start: at(0.32 + dx, 0.48),
        end: at(0.32 + dx, 0.72),
      },
      {
        key: `backLow${side}`,
        name: `${label} back foot`,
        parent: `back${side}`,
        role: `shin${side}`,
        start: at(0.32 + dx, 0.72),
        end: at(0.31 + dx, 0.98),
        minRotation: -10,
        maxRotation: 100,
      },
    );
  }
  return out;
}

// --------------------------------------------------------------------------------- motion presets

export const MOTION_PRESETS = [
  "idle",
  "walk",
  "run",
  "jump",
  "sit",
  "wave",
  "point",
  "talk",
  "blink",
  "surprised",
] as const;
export type MotionPreset = (typeof MOTION_PRESETS)[number];

export const MOTION_PRESET_INFO: Record<MotionPreset, { label: string; description: string }> = {
  idle: { label: "Idle", description: "Gentle breathing and sway, looping." },
  walk: { label: "Walk cycle", description: "Legs, arms and a body bob, looping." },
  run: { label: "Run cycle", description: "A faster, bigger stride with a forward lean, looping." },
  jump: { label: "Jump", description: "Crouch, take off, land." },
  sit: { label: "Sit down", description: "Bends the legs and lowers the hips, then holds." },
  wave: { label: "Wave", description: "Raises the right arm and waves, looping." },
  point: { label: "Point", description: "Points the right arm out to the side, then holds." },
  talk: { label: "Talk", description: "Opens and closes parts named Mouth, with a small head nod." },
  blink: { label: "Blink", description: "Closes parts named Eye every few seconds, looping." },
  surprised: { label: "Surprised", description: "Eyes and mouth widen, head pulls back." },
};

type Keys = readonly (readonly [number, number])[];
interface BoneMotion {
  role: BoneRole;
  property: "rotation" | "x" | "y";
  /** Frames at 24 fps and offsets from the rest value (rotation in degrees, x/y in body units). */
  keys: Keys;
}
interface PartMotion {
  /** Parts whose name matches. */
  match: RegExp;
  property: "scaleX" | "scaleY" | "opacity";
  /** Frames at 24 fps and multipliers of the part's own value. */
  keys: Keys;
}
interface MotionDef {
  frames: number;
  loop: boolean;
  easing: Easing["kind"];
  bones: readonly BoneMotion[];
  parts?: readonly PartMotion[];
}

const EYE = /\beyes?\b|eye(?!brow|lash|lid)/i;
const MOUTH = /mouth|lips?\b|jaw/i;

/** Mirror of a set of keys (for the other side of the body). */
const neg = (keys: Keys): Keys => keys.map(([f, v]) => [f, -v] as const);

function motion(preset: MotionPreset): MotionDef {
  switch (preset) {
    case "idle":
      return {
        frames: 48,
        loop: true,
        easing: "easeInOut",
        bones: [
          {
            role: "spine",
            property: "rotation",
            keys: [
              [0, 0],
              [24, 1.5],
            ],
          },
          {
            role: "head",
            property: "rotation",
            keys: [
              [0, 0],
              [24, -2.5],
            ],
          },
          {
            role: "hips",
            property: "y",
            keys: [
              [0, 0],
              [24, -1.5],
            ],
          },
          {
            role: "upperArmL",
            property: "rotation",
            keys: [
              [0, 0],
              [24, 3],
            ],
          },
          {
            role: "upperArmR",
            property: "rotation",
            keys: [
              [0, 0],
              [24, -3],
            ],
          },
          {
            role: "tail",
            property: "rotation",
            keys: [
              [0, -6],
              [24, 6],
            ],
          },
        ],
      };
    case "walk": {
      const thigh: Keys = [
        [0, -20],
        [12, 20],
      ];
      const arm: Keys = [
        [0, 15],
        [12, -15],
      ];
      return {
        frames: 24,
        loop: true,
        easing: "easeInOut",
        bones: [
          { role: "thighL", property: "rotation", keys: thigh },
          { role: "thighR", property: "rotation", keys: neg(thigh) },
          {
            role: "shinL",
            property: "rotation",
            keys: [
              [0, 0],
              [12, 5],
              [18, 35],
            ],
          },
          {
            role: "shinR",
            property: "rotation",
            keys: [
              [0, 5],
              [6, 35],
              [12, 0],
            ],
          },
          {
            role: "footL",
            property: "rotation",
            keys: [
              [0, -8],
              [12, 8],
            ],
          },
          {
            role: "footR",
            property: "rotation",
            keys: [
              [0, 8],
              [12, -8],
            ],
          },
          { role: "upperArmL", property: "rotation", keys: arm },
          { role: "upperArmR", property: "rotation", keys: neg(arm) },
          {
            role: "forearmL",
            property: "rotation",
            keys: [
              [0, -5],
              [12, -20],
            ],
          },
          {
            role: "forearmR",
            property: "rotation",
            keys: [
              [0, 20],
              [12, 5],
            ],
          },
          {
            role: "hips",
            property: "y",
            keys: [
              [0, 0],
              [6, -6],
              [12, 0],
              [18, -6],
            ],
          },
          {
            role: "head",
            property: "rotation",
            keys: [
              [0, -1.5],
              [6, 0],
              [12, -1.5],
              [18, 0],
            ],
          },
          {
            role: "tail",
            property: "rotation",
            keys: [
              [0, -8],
              [12, 8],
            ],
          },
        ],
      };
    }
    case "run": {
      const thigh: Keys = [
        [0, -38],
        [8, 38],
      ];
      const arm: Keys = [
        [0, 35],
        [8, -35],
      ];
      return {
        frames: 16,
        loop: true,
        easing: "easeInOut",
        bones: [
          { role: "thighL", property: "rotation", keys: thigh },
          { role: "thighR", property: "rotation", keys: neg(thigh) },
          {
            role: "shinL",
            property: "rotation",
            keys: [
              [0, 10],
              [8, 20],
              [12, 80],
            ],
          },
          {
            role: "shinR",
            property: "rotation",
            keys: [
              [0, 20],
              [4, 80],
              [8, 10],
            ],
          },
          { role: "upperArmL", property: "rotation", keys: arm },
          { role: "upperArmR", property: "rotation", keys: neg(arm) },
          {
            role: "forearmL",
            property: "rotation",
            keys: [
              [0, -60],
              [8, -80],
            ],
          },
          {
            role: "forearmR",
            property: "rotation",
            keys: [
              [0, 80],
              [8, 60],
            ],
          },
          {
            role: "spine",
            property: "rotation",
            keys: [
              [0, 8],
              [4, 10],
              [8, 8],
              [12, 10],
            ],
          },
          {
            role: "hips",
            property: "y",
            keys: [
              [0, 0],
              [4, -14],
              [8, 0],
              [12, -14],
            ],
          },
          {
            role: "tail",
            property: "rotation",
            keys: [
              [0, -15],
              [8, 15],
            ],
          },
        ],
      };
    }
    case "jump": {
      const thigh: Keys = [
        [0, 0],
        [7, -40],
        [12, 10],
        [18, -25],
        [23, -35],
        [30, 0],
      ];
      const shin: Keys = [
        [0, 0],
        [7, 70],
        [12, 0],
        [18, 45],
        [23, 55],
        [30, 0],
      ];
      // Legs bend the same way (side view); arms mirror, so both rise outwards.
      const arm: Keys = [
        [0, 0],
        [7, -20],
        [12, 150],
        [20, 60],
        [30, 0],
      ];
      return {
        frames: 30,
        loop: false,
        easing: "easeInOut",
        bones: [
          {
            role: "hips",
            property: "y",
            keys: [
              [0, 0],
              [7, 25],
              [12, -90],
              [18, -85],
              [23, 0],
              [26, 14],
              [30, 0],
            ],
          },
          { role: "thighL", property: "rotation", keys: thigh },
          { role: "thighR", property: "rotation", keys: thigh },
          { role: "shinL", property: "rotation", keys: shin },
          { role: "shinR", property: "rotation", keys: shin },
          { role: "upperArmL", property: "rotation", keys: arm },
          { role: "upperArmR", property: "rotation", keys: neg(arm) },
          {
            role: "spine",
            property: "rotation",
            keys: [
              [0, 0],
              [7, 10],
              [12, -4],
              [23, 6],
              [30, 0],
            ],
          },
        ],
      };
    }
    case "sit":
      return {
        frames: 16,
        loop: false,
        easing: "easeInOut",
        bones: [
          {
            role: "thighL",
            property: "rotation",
            keys: [
              [0, 0],
              [16, -80],
            ],
          },
          {
            role: "thighR",
            property: "rotation",
            keys: [
              [0, 0],
              [16, -80],
            ],
          },
          {
            role: "shinL",
            property: "rotation",
            keys: [
              [0, 0],
              [16, 78],
            ],
          },
          {
            role: "shinR",
            property: "rotation",
            keys: [
              [0, 0],
              [16, 78],
            ],
          },
          {
            role: "hips",
            property: "y",
            keys: [
              [0, 0],
              [16, 70],
            ],
          },
          {
            role: "spine",
            property: "rotation",
            keys: [
              [0, 0],
              [8, 6],
              [16, 2],
            ],
          },
        ],
      };
    case "wave":
      return {
        frames: 24,
        loop: true,
        easing: "easeInOut",
        bones: [
          { role: "upperArmR", property: "rotation", keys: [[0, -150]] },
          {
            role: "forearmR",
            property: "rotation",
            keys: [
              [0, -25],
              [6, 20],
              [12, -25],
              [18, 20],
            ],
          },
          {
            role: "handR",
            property: "rotation",
            keys: [
              [0, -10],
              [6, 10],
              [12, -10],
              [18, 10],
            ],
          },
          {
            role: "head",
            property: "rotation",
            keys: [
              [0, 2],
              [12, 4],
            ],
          },
        ],
      };
    case "point":
      return {
        frames: 12,
        loop: false,
        easing: "easeOut",
        bones: [
          {
            role: "upperArmR",
            property: "rotation",
            keys: [
              [0, 0],
              [8, -85],
              [12, -80],
            ],
          },
          {
            role: "forearmR",
            property: "rotation",
            keys: [
              [0, 0],
              [8, -5],
              [12, 0],
            ],
          },
          {
            role: "head",
            property: "rotation",
            keys: [
              [0, 0],
              [10, 6],
            ],
          },
        ],
      };
    case "talk":
      return {
        frames: 24,
        loop: true,
        easing: "linear",
        bones: [
          {
            role: "head",
            property: "rotation",
            keys: [
              [0, 0],
              [6, 1.5],
              [12, -1],
              [18, 1.5],
            ],
          },
        ],
        parts: [
          {
            match: MOUTH,
            property: "scaleY",
            keys: [
              [0, 0.5],
              [3, 1.4],
              [6, 0.6],
              [9, 1.25],
              [12, 0.5],
              [15, 1.5],
              [18, 0.7],
              [21, 1.2],
            ],
          },
        ],
      };
    case "blink":
      return {
        frames: 72,
        loop: true,
        easing: "linear",
        bones: [],
        parts: [
          {
            match: EYE,
            property: "scaleY",
            keys: [
              [0, 1],
              [62, 1],
              [65, 0.1],
              [68, 1],
            ],
          },
        ],
      };
    case "surprised":
      return {
        frames: 12,
        loop: false,
        easing: "easeOut",
        bones: [
          {
            role: "head",
            property: "rotation",
            keys: [
              [0, 0],
              [8, -4],
              [12, -3],
            ],
          },
          {
            role: "hips",
            property: "y",
            keys: [
              [0, 0],
              [5, -8],
              [12, 0],
            ],
          },
        ],
        parts: [
          {
            match: EYE,
            property: "scaleY",
            keys: [
              [0, 1],
              [8, 1.35],
              [12, 1.3],
            ],
          },
          {
            match: EYE,
            property: "scaleX",
            keys: [
              [0, 1],
              [8, 1.25],
              [12, 1.2],
            ],
          },
          {
            match: MOUTH,
            property: "scaleY",
            keys: [
              [0, 1],
              [8, 1.8],
              [12, 1.7],
            ],
          },
        ],
      };
  }
}

export interface PresetTrack {
  target: { kind: "bone"; boneId: BoneId } | { kind: "node"; nodeId: NodeId };
  property: AnimatableProperty;
  keys: { frame: number; value: number }[];
  easing: Easing;
}

export interface PresetResult {
  durationFrames: number;
  loop: boolean;
  tracks: PresetTrack[];
  /** Body parts the motion wanted but the character lacks (bone roles or part names). */
  missing: string[];
}

/**
 * Keyframes of a ready-made motion for a character, at the project frame rate. Bones are found by role;
 * face motions find parts by name. Offsets scale with the skeleton's size.
 */
export function presetTracks(character: Character, preset: MotionPreset, fps: number): PresetResult {
  const def = motion(preset);
  const scaleFrame = (f: number) => Math.round((f * fps) / 24);
  const byRole = new Map<BoneRole, Bone>();
  for (const bone of bonesInOrder(character.bones))
    if (bone.role && !byRole.has(bone.role)) byRole.set(bone.role, bone);
  // Body units: a skeleton about 300 px tall moves the hips by the listed pixels.
  const worlds = boneWorlds(character.bones);
  const ends = Object.values(character.bones).flatMap((b) => {
    const e = boneEnds(worlds.get(b.id) ?? IDENTITY, b.length);
    return [e.start, e.end];
  });
  const extent = boundsOfPoints(ends);
  const unit = extent && extent.height > 1 ? extent.height / 300 : 1;
  const easing = { kind: def.easing } as Easing;
  const tracks: PresetTrack[] = [];
  const missing: string[] = [];
  for (const m of def.bones) {
    const bone = byRole.get(m.role);
    if (!bone) {
      // A tail is a bonus: people have none, and that is not worth mentioning.
      if (m.role !== "tail") missing.push(BONE_ROLE_LABEL[m.role]);
      continue;
    }
    // A root bone's offsets are in character space; deeper bones move in their parent's space, where
    // "up" depends on the parent's angle, so move the root instead when asked to move the hips.
    const rest = boneRestValue(bone, m.property);
    const scale = m.property === "rotation" ? 1 : unit;
    tracks.push({
      target: { kind: "bone", boneId: bone.id },
      property: m.property,
      keys: m.keys.map(([f, v]) => ({ frame: scaleFrame(f), value: round(rest + v * scale) })),
      easing,
    });
  }
  for (const m of def.parts ?? []) {
    const parts = Object.values(character.nodes).filter((n) => m.match.test(n.name));
    if (parts.length === 0) {
      const label = m.match === EYE ? "parts named Eye" : "a part named Mouth";
      if (!missing.includes(label)) missing.push(label);
      continue;
    }
    for (const part of parts) {
      const base = partBase(part, m.property);
      tracks.push({
        target: { kind: "node", nodeId: part.id },
        property: m.property,
        keys: m.keys.map(([f, v]) => ({
          frame: scaleFrame(f),
          value: round(clampProperty(m.property, base * v)),
        })),
        easing,
      });
    }
  }
  return { durationFrames: Math.max(1, scaleFrame(def.frames)), loop: def.loop, tracks, missing };
}
