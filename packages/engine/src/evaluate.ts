/**
 * Scene evaluation: turns the static scene graph into a flat, drawing-ordered list of resolved nodes
 * with world matrices, inherited opacity, visibility and lock state, and local bounds. Pure: the
 * editor, the renderer, hit testing and (later) export all read the same result.
 *
 * With a `frame`, keyframe tracks are applied first, so every reader sees the scene as it is at the
 * playhead. Live gestures pass `overrides` (a node's transform or shape properties as they are under the
 * pointer) so the canvas can preview a drag without touching the document until the gesture ends.
 */
import {
  IDENTITY,
  animateNode,
  applyPartValues,
  boneEnds,
  boneWorlds,
  bindingOf,
  boundsOfPoints,
  characterFrame,
  clampBoneRotation,
  indexTracks,
  instanceBoneTracks,
  invert,
  matrixOf,
  multiply,
  pathBounds,
  restPose,
  skinDeltas,
  type Bone,
  type BoneId,
  type BonePose,
  type Character,
  type CharacterId,
  type ClipId,
  type ClipPlacement,
  type Mat,
  type NodeId,
  type NodeSpace,
  type BoneTracks,
  type PartValues,
  type Point,
  type Rect,
  type SceneNode,
  type Transform,
} from "@toonix/core";
import { estimateTextWidth, layoutText, type MeasureText, type TextLayout } from "./text.js";

export interface NodeOverride {
  transform?: Partial<Transform>;
  /** Shape properties (width, radiusX, points, text…). Must belong to the node's type. */
  props?: Record<string, unknown>;
  visible?: boolean;
}
export type NodeOverrides = ReadonlyMap<NodeId, NodeOverride>;

export interface ResolvedNode {
  /**
   * Unique per drawn item: the node ID for the space's own nodes, `<instanceId>/<partId>` for the parts
   * of a placed character (the same part is drawn once per placed copy).
   */
  key: string;
  /** For a character part: the placed character (a node of the space) it belongs to. Null otherwise. */
  owner: NodeId | null;
  /** The node with any override applied. Identity-equal to the document node when not overridden. */
  node: SceneNode;
  world: Mat;
  /** Own opacity times every ancestor's. */
  opacity: number;
  /** False when the node or any ancestor is hidden. */
  visible: boolean;
  /** True when the node or any ancestor is locked. */
  locked: boolean;
  depth: number;
  /** Geometry bounds in the node's local space; null for groups and parts drawn in later phases. */
  bounds: Rect | null;
  /** Present for text nodes. */
  text: TextLayout | null;
  /** Colour tint for drawing (onion-skin ghosts). White or absent draws normally. */
  tint?: number;
  /**
   * For a part moved by a bone: the matrix that takes its local transform to the world (its parent's
   * world with the bone's motion applied). Absent when the parent's world is that matrix.
   */
  parentWorld?: Mat;
  /** The bone this part follows directly, if any. */
  bone?: BoneId;
}

/** A bone of the character being edited, or of a placed character, as posed at the evaluated frame. */
export interface ResolvedBone {
  /** `boneId` when editing the character; `<instanceId>/<boneId>` for a placed character. */
  key: string;
  boneId: BoneId;
  /** The placed character the bone belongs to, or null when editing the character itself. */
  owner: NodeId | null;
  bone: Bone;
  pose: BonePose;
  /** Bone space to world: its base is (0, 0), its tip (length, 0). */
  world: Mat;
  start: Point;
  end: Point;
  parentKey: string | null;
  /** The placed character is locked. */
  locked: boolean;
}

export interface ResolvedScene {
  /** The space evaluated: a scene, or a character when its parts are being edited. */
  scene: NodeSpace;
  /** Drawing order: bottom first, parents before their children. Includes character parts. */
  order: ResolvedNode[];
  /** The space's own nodes (not character parts). */
  byId: Map<NodeId, ResolvedNode>;
  /** Resolved parts of each placed character, in drawing order. */
  partsOf: Map<NodeId, ResolvedNode[]>;
  /** Bones, parents before children: of the character being edited, or of every placed character. */
  bones: ResolvedBone[];
  bonesByKey: Map<string, ResolvedBone>;
}

export interface EvaluateOptions {
  overrides?: NodeOverrides;
  measureText?: MeasureText;
  /** Library characters, so placed characters can be drawn. */
  characters?: Readonly<Record<CharacterId, Character>>;
  /** Frame to evaluate the space's animation tracks at. Without it, nodes keep their static values. */
  frame?: number;
  /**
   * When the space is a character: the clip to show at `frame`. Null or absent shows the rest pose,
   * where bone overrides re-place the skeleton without moving the drawing.
   */
  clipId?: ClipId | null;
  /**
   * Live bone values under the pointer, by bone key (see `ResolvedBone.key`). `length` only applies
   * while re-placing a character's skeleton at rest.
   */
  boneOverrides?: BoneOverrides;
}

export type BoneOverride = Partial<BonePose> & { length?: number };
export type BoneOverrides = ReadonlyMap<string, BoneOverride>;

interface Skin {
  deltas: Map<BoneId, Mat>;
  binding: Map<NodeId, BoneId>;
  /** Character space to world (the placed character's matrix), and back. */
  inst: Mat;
  instInv: Mat;
  parts: Map<NodeId, PartValues>;
}

const EPS = 1e-9;
function isIdentity(m: Mat): boolean {
  return (
    Math.abs(m[0] - 1) < EPS &&
    Math.abs(m[1]) < EPS &&
    Math.abs(m[2]) < EPS &&
    Math.abs(m[3] - 1) < EPS &&
    Math.abs(m[4]) < 1e-7 &&
    Math.abs(m[5]) < 1e-7
  );
}

function isCharacter(space: NodeSpace): space is NodeSpace & Character {
  return "bones" in space && "clips" in space;
}

interface PosedCharacter {
  skin: Skin | null;
  bones: ResolvedBone[];
}

/**
 * Poses a character for drawing: its bones at the frame (clips, scene posing, live overrides) and the
 * skinning that moves its bound parts. `prefix` keys bones of a placed character as `<instance>/`.
 */
function poseCharacter(
  character: Character,
  inst: Mat,
  owner: NodeId | null,
  locked: boolean,
  input: {
    frame: number | undefined;
    clipId: ClipId | null;
    placements: readonly ClipPlacement[];
    boneTracks: ReadonlyMap<BoneId, BoneTracks>;
  },
  overrides: BoneOverrides | undefined,
  restMode: boolean,
): PosedCharacter {
  const prefix = owner === null ? "" : `${owner}/`;
  const ids = Object.keys(character.bones) as BoneId[];
  if (ids.length === 0 && !input.clipId && input.placements.length === 0) return { skin: null, bones: [] };
  let bones = character.bones;
  let pose: Map<BoneId, BonePose>;
  let parts = new Map<NodeId, PartValues>();
  if (restMode) {
    // Re-placing the skeleton: overrides change rest values, so the drawing stays put.
    if (overrides && overrides.size > 0) {
      const copy: Record<BoneId, Bone> = { ...bones };
      for (const id of ids) {
        const o = overrides.get(`${prefix}${id}`);
        const bone = copy[id];
        if (o && bone) {
          copy[id] = {
            ...bone,
            x: o.x ?? bone.x,
            y: o.y ?? bone.y,
            rotation: o.rotation ?? bone.rotation,
            length: o.length ?? bone.length,
          };
        }
      }
      bones = copy;
    }
    pose = new Map(Object.values(bones).map((b) => [b.id, restPose(b)]));
  } else {
    const frame = characterFrame(character, {
      frame: input.frame ?? 0,
      clipId: input.clipId,
      placements: input.frame === undefined ? [] : input.placements,
      boneTracks: input.frame === undefined ? new Map() : input.boneTracks,
    });
    pose = frame.pose;
    parts = frame.parts;
    if (overrides && overrides.size > 0) {
      for (const id of ids) {
        const o = overrides.get(`${prefix}${id}`);
        const p = pose.get(id);
        const bone = bones[id];
        if (!o || !p || !bone) continue;
        const next: BonePose = {
          x: o.x ?? p.x,
          y: o.y ?? p.y,
          rotation: o.rotation ?? p.rotation,
          scaleX: o.scaleX ?? p.scaleX,
          scaleY: o.scaleY ?? p.scaleY,
        };
        next.rotation = clampBoneRotation(bone, next.rotation);
        pose.set(id, next);
      }
    }
  }
  const worlds = boneWorlds(bones, pose);
  const resolvedBones: ResolvedBone[] = [];
  for (const [id, world] of worlds) {
    const bone = bones[id];
    const p = pose.get(id);
    if (!bone || !p) continue;
    const w = multiply(inst, world);
    const ends = boneEnds(w, bone.length);
    resolvedBones.push({
      key: `${prefix}${id}`,
      boneId: id,
      owner,
      bone,
      pose: p,
      world: w,
      start: ends.start,
      end: ends.end,
      parentKey: bone.parentId && bones[bone.parentId] ? `${prefix}${bone.parentId}` : null,
      locked,
    });
  }
  const deltas = restMode ? new Map<BoneId, Mat>() : skinDeltas(character.bones, pose);
  return {
    skin: { deltas, binding: bindingOf(character.bones), inst, instInv: invert(inst), parts },
    bones: resolvedBones,
  };
}

function applyOverride(node: SceneNode, override: NodeOverride | undefined): SceneNode {
  if (!override) return node;
  return {
    ...node,
    ...(override.props ?? {}),
    ...(override.visible === undefined ? {} : { visible: override.visible }),
    transform: { ...node.transform, ...override.transform },
  };
}

function polygonPoints(points: readonly number[]): Point[] {
  const out: Point[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) out.push({ x: points[i] ?? 0, y: points[i + 1] ?? 0 });
  return out;
}

/** Bounds of a node's own geometry in its local space. */
export function localBounds(node: SceneNode, text: TextLayout | null): Rect | null {
  switch (node.type) {
    case "rect":
    case "image":
    case "svg":
      return { x: 0, y: 0, width: node.width, height: node.height };
    case "ellipse":
      return { x: -node.radiusX, y: -node.radiusY, width: node.radiusX * 2, height: node.radiusY * 2 };
    case "polygon":
      return boundsOfPoints(polygonPoints(node.points));
    case "path":
      return pathBounds(node.segments);
    case "text":
      return text ? { x: 0, y: 0, width: text.width, height: text.height } : null;
    case "group":
    case "character":
      return null;
  }
}

export function evaluateScene(space: NodeSpace, options: EvaluateOptions = {}): ResolvedScene {
  const measure = options.measureText ?? estimateTextWidth;
  const order: ResolvedNode[] = [];
  const byId = new Map<NodeId, ResolvedNode>();
  const partsOf = new Map<NodeId, ResolvedNode[]>();
  const frame = options.frame;
  const animated = frame === undefined || !space.tracks ? null : indexTracks(space.tracks);
  const bones: ResolvedBone[] = [];
  interface Context {
    nodes: Readonly<Record<NodeId, SceneNode>>;
    /** Set while drawing a placed character's parts. */
    owner: NodeId | null;
    parts: ResolvedNode[] | null;
    skin: Skin | null;
  }
  const visit = (
    ids: readonly NodeId[],
    ctx: Context,
    parentWorld: Mat,
    parentRest: Mat,
    parentOpacity: number,
    parentVisible: boolean,
    parentLocked: boolean,
    depth: number,
  ) => {
    for (const id of ids) {
      const source = ctx.nodes[id];
      if (!source) continue;
      const clipped = ctx.skin ? applyPartValues(source, ctx.skin.parts.get(id)) : source;
      const node =
        ctx.owner === null
          ? applyOverride(
              animated && frame !== undefined ? animateNode(clipped, animated.get(id), frame) : clipped,
              options.overrides?.get(id),
            )
          : clipped;
      const local = matrixOf(node.transform);
      const rest = multiply(parentRest, local);
      const boneId = ctx.skin?.binding.get(id);
      const delta = boneId ? ctx.skin?.deltas.get(boneId) : undefined;
      let world: Mat;
      let skinnedParent: Mat | undefined;
      if (ctx.skin && delta && !isIdentity(delta)) {
        skinnedParent = multiply(multiply(ctx.skin.inst, multiply(delta, ctx.skin.instInv)), parentRest);
        world = multiply(skinnedParent, local);
      } else {
        world = multiply(parentWorld, local);
      }
      const text = node.type === "text" ? layoutText(node, measure) : null;
      const resolved: ResolvedNode = {
        key: ctx.owner === null ? id : `${ctx.owner}/${id}`,
        owner: ctx.owner,
        node,
        world,
        opacity: parentOpacity * node.opacity,
        visible: parentVisible && node.visible,
        locked: parentLocked || node.locked,
        depth,
        bounds: localBounds(node, text),
        text,
        ...(skinnedParent ? { parentWorld: skinnedParent } : {}),
        ...(boneId ? { bone: boneId } : {}),
      };
      order.push(resolved);
      if (ctx.owner === null) byId.set(id, resolved);
      else ctx.parts?.push(resolved);
      const flags = [resolved.opacity, resolved.visible, resolved.locked, depth + 1] as const;
      if (node.type === "group") {
        visit(node.children, ctx, world, rest, ...flags);
      } else if (node.type === "character" && ctx.owner === null) {
        // Characters never contain characters (commands and integrity checks refuse it), and parts are
        // only expanded at the top level, so evaluation cannot recurse forever.
        const character = options.characters?.[node.characterId];
        const parts: ResolvedNode[] = [];
        partsOf.set(id, parts);
        if (character) {
          const posed = poseCharacter(
            character,
            world,
            id,
            resolved.locked,
            {
              frame,
              clipId: null,
              placements: node.clips,
              boneTracks: frame === undefined ? new Map() : instanceBoneTracks(space.tracks, id),
            },
            options.boneOverrides,
            false,
          );
          bones.push(...posed.bones);
          visit(
            character.rootIds,
            { nodes: character.nodes, owner: id, parts, skin: posed.skin },
            world,
            world,
            ...flags,
          );
        }
      }
    }
  };
  let skin: Skin | null = null;
  if (isCharacter(space)) {
    const clipId = options.clipId ?? null;
    const posed = poseCharacter(
      space,
      IDENTITY,
      null,
      false,
      { frame, clipId, placements: [], boneTracks: new Map() },
      options.boneOverrides,
      clipId === null,
    );
    skin = posed.skin;
    bones.push(...posed.bones);
  }
  visit(
    space.rootIds,
    { nodes: space.nodes, owner: null, parts: null, skin },
    IDENTITY,
    IDENTITY,
    1,
    true,
    false,
    0,
  );
  return { scene: space, order, byId, partsOf, bones, bonesByKey: new Map(bones.map((b) => [b.key, b])) };
}
