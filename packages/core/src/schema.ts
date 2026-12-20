/**
 * Toonix project document, schema version 1.
 *
 * This file is the single source of truth for the shape of `project.json`. Types are inferred from the
 * zod schemas, so runtime validation (loading files, checking AI tool arguments) and compile-time types
 * can never drift apart. See docs/PROJECT_FORMAT.md for the prose description and the reasoning.
 *
 * Conventions:
 * - Entities live in records keyed by their stable ID; order lives in explicit ID arrays.
 * - Lengths are in project pixels, angles in degrees, colours are `#rrggbb` or `#rrggbbaa`.
 * - Animation time is in integer frames at the project frame rate. Audio source offsets are in seconds.
 * - Sections that later phases build (rigging, audio, script, voices) already have a home here so files
 *   written today stay readable; a later phase may refine them through a schema migration.
 */
import { z } from "zod";
import { idPattern, type IdKind } from "./ids.js";

export const PROJECT_FORMAT = "toonix-project";
export const CURRENT_SCHEMA_VERSION = 5;

// ---------------------------------------------------------------------------------------------- IDs

function idSchema<B extends string>(kind: IdKind, _brand: B) {
  return z.string().regex(idPattern(kind), `Expected a ${kind} ID`).brand<B>();
}

export const ProjectId = idSchema("project", "ProjectId");
export const SceneId = idSchema("scene", "SceneId");
export const NodeId = idSchema("node", "NodeId");
export const CharacterId = idSchema("character", "CharacterId");
export const AssetId = idSchema("asset", "AssetId");
export const TrackId = idSchema("track", "TrackId");
export const KeyframeId = idSchema("keyframe", "KeyframeId");
export const ClipId = idSchema("clip", "ClipId");
export const BoneId = idSchema("bone", "BoneId");
export const AudioTrackId = idSchema("audioTrack", "AudioTrackId");
export const AudioClipId = idSchema("audioClip", "AudioClipId");
export const ScriptBlockId = idSchema("scriptBlock", "ScriptBlockId");
export const PlacementId = idSchema("placement", "PlacementId");

export type ProjectId = z.infer<typeof ProjectId>;
export type SceneId = z.infer<typeof SceneId>;
export type NodeId = z.infer<typeof NodeId>;
export type CharacterId = z.infer<typeof CharacterId>;
export type AssetId = z.infer<typeof AssetId>;
export type TrackId = z.infer<typeof TrackId>;
export type KeyframeId = z.infer<typeof KeyframeId>;
export type ClipId = z.infer<typeof ClipId>;
export type BoneId = z.infer<typeof BoneId>;
export type AudioTrackId = z.infer<typeof AudioTrackId>;
export type AudioClipId = z.infer<typeof AudioClipId>;
export type ScriptBlockId = z.infer<typeof ScriptBlockId>;
export type PlacementId = z.infer<typeof PlacementId>;

// ------------------------------------------------------------------------------------ Primitives

export const Color = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, "Expected a colour like #ff8800 or #ff880080");
export type Color = z.infer<typeof Color>;

export const EntityName = z.string().trim().min(1, "Name cannot be empty").max(120);
const Name = EntityName;
const Unit = z.number().min(0).max(1);
const Frame = z.number().int().min(0);
const Duration = z.number().int().min(1);

export const Paint = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("solid"), color: Color }),
]);
export type Paint = z.infer<typeof Paint>;

export const Stroke = z.object({
  paint: Paint,
  width: z.number().min(0).max(1000),
  join: z.enum(["miter", "round", "bevel"]),
  cap: z.enum(["butt", "round", "square"]),
});
export type Stroke = z.infer<typeof Stroke>;

/**
 * Local-to-parent transform: translate(x, y) * rotate(rotation) * scale(scaleX, scaleY) * translate(-pivot).
 * The pivot is in the node's local units, so rotating spins the node around that point.
 */
export const Transform = z.object({
  x: z.number(),
  y: z.number(),
  rotation: z.number(),
  scaleX: z.number(),
  scaleY: z.number(),
  pivotX: z.number(),
  pivotY: z.number(),
});
export type Transform = z.infer<typeof Transform>;

export const IDENTITY_TRANSFORM: Transform = {
  x: 0,
  y: 0,
  rotation: 0,
  scaleX: 1,
  scaleY: 1,
  pivotX: 0,
  pivotY: 0,
};

// ------------------------------------------------------------------------------------ Scene nodes

const NodeBase = z.object({
  id: NodeId,
  name: Name,
  /** Null for nodes at the top of a scene or character. Otherwise the ID of a group node. */
  parentId: NodeId.nullable(),
  transform: Transform,
  opacity: Unit,
  visible: z.boolean(),
  locked: z.boolean(),
});

export const GroupNode = NodeBase.extend({
  type: z.literal("group"),
  /** Child IDs, bottom to top in drawing order. */
  children: z.array(NodeId),
});

export const RectNode = NodeBase.extend({
  type: z.literal("rect"),
  width: z.number().min(0),
  height: z.number().min(0),
  cornerRadius: z.number().min(0),
  fill: Paint,
  stroke: Stroke,
});

export const EllipseNode = NodeBase.extend({
  type: z.literal("ellipse"),
  radiusX: z.number().min(0),
  radiusY: z.number().min(0),
  fill: Paint,
  stroke: Stroke,
});

/** A polyline. `closed: false` with two points is a line; `closed: true` is a polygon. */
export const PolygonNode = NodeBase.extend({
  type: z.literal("polygon"),
  /** Flat list of local coordinates: [x0, y0, x1, y1, ...]. */
  points: z
    .array(z.number())
    .min(4)
    .refine((p) => p.length % 2 === 0, "Points come in x, y pairs"),
  closed: z.boolean(),
  fill: Paint,
  stroke: Stroke,
});

export const PathSegment = z.discriminatedUnion("op", [
  z.object({ op: z.literal("M"), x: z.number(), y: z.number() }),
  z.object({ op: z.literal("L"), x: z.number(), y: z.number() }),
  z.object({
    op: z.literal("C"),
    x1: z.number(),
    y1: z.number(),
    x2: z.number(),
    y2: z.number(),
    x: z.number(),
    y: z.number(),
  }),
  z.object({ op: z.literal("Q"), x1: z.number(), y1: z.number(), x: z.number(), y: z.number() }),
  z.object({ op: z.literal("Z") }),
]);
export type PathSegment = z.infer<typeof PathSegment>;

/** Vector path drawn with the pen and freehand tools (Phase 4). */
export const PathNode = NodeBase.extend({
  type: z.literal("path"),
  segments: z.array(PathSegment),
  fillRule: z.enum(["nonzero", "evenodd"]),
  fill: Paint,
  stroke: Stroke,
});

export const TextNode = NodeBase.extend({
  type: z.literal("text"),
  text: z.string().max(20_000),
  fontFamily: z.string().min(1).max(200),
  fontSize: z.number().min(1).max(2000),
  fontWeight: z.number().int().min(100).max(900),
  align: z.enum(["left", "center", "right"]),
  lineHeight: z.number().min(0.5).max(4),
  /** Wrap width in local units; null means no wrapping. */
  maxWidth: z.number().min(1).nullable(),
  fill: Paint,
});

export const ImageNode = NodeBase.extend({
  type: z.literal("image"),
  assetId: AssetId,
  width: z.number().min(0),
  height: z.number().min(0),
});

export const SvgNode = NodeBase.extend({
  type: z.literal("svg"),
  assetId: AssetId,
  width: z.number().min(0),
  height: z.number().min(0),
});

/**
 * One of a character's animation clips playing on a placed character in a scene, from `startFrame` for
 * `durationFrames` scene frames. Looping clips repeat; others hold their last frame. Placements that
 * overlap layer by property: a later clip wins for what it animates. `blendFrames` fades the clip in
 * over the pose underneath (or over the clip that just ended), so walk-to-run changes are smooth.
 */
export const ClipPlacement = z.object({
  id: PlacementId,
  clipId: ClipId,
  startFrame: Frame,
  durationFrames: Duration,
  /** Playback speed: 2 plays the clip twice as fast. */
  speed: z.number().min(0.1).max(10),
  blendFrames: z.number().int().min(0).max(1000),
});
export type ClipPlacement = z.infer<typeof ClipPlacement>;

/** Places a library character in a scene. The character's parts live once, in `project.characters`. */
export const CharacterInstanceNode = NodeBase.extend({
  type: z.literal("character"),
  characterId: CharacterId,
  /** The character's clips playing here, in the order they were placed. */
  clips: z.array(ClipPlacement).max(1000),
});

export const SceneNode = z.discriminatedUnion("type", [
  GroupNode,
  RectNode,
  EllipseNode,
  PolygonNode,
  PathNode,
  TextNode,
  ImageNode,
  SvgNode,
  CharacterInstanceNode,
]);
export type SceneNode = z.infer<typeof SceneNode>;
export type SceneNodeType = SceneNode["type"];
export type GroupNode = z.infer<typeof GroupNode>;

// ------------------------------------------------------------------------------------- Animation

export const Easing = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("linear") }),
  z.object({ kind: z.literal("step") }),
  z.object({ kind: z.literal("easeIn") }),
  z.object({ kind: z.literal("easeOut") }),
  z.object({ kind: z.literal("easeInOut") }),
  z.object({
    kind: z.literal("cubicBezier"),
    x1: Unit,
    y1: z.number(),
    x2: Unit,
    y2: z.number(),
  }),
]);
export type Easing = z.infer<typeof Easing>;

/** A value at a frame. The easing shapes the segment from this keyframe to the next one. */
export const Keyframe = z.object({
  id: KeyframeId,
  frame: Frame,
  value: z.number(),
  easing: Easing,
});
export type Keyframe = z.infer<typeof Keyframe>;

export const AnimatableProperty = z.enum(["x", "y", "rotation", "scaleX", "scaleY", "opacity"]);
export type AnimatableProperty = z.infer<typeof AnimatableProperty>;

export const TrackTarget = z.discriminatedUnion("kind", [
  /** A scene object, or a character part inside a clip. */
  z.object({ kind: z.literal("node"), nodeId: NodeId }),
  z.object({ kind: z.literal("camera") }),
  /** A bone of the character, inside one of its clips. */
  z.object({ kind: z.literal("bone"), boneId: BoneId }),
  /** A bone of a placed character (`nodeId`), posed in the scene on top of its clips. */
  z.object({ kind: z.literal("instanceBone"), nodeId: NodeId, boneId: BoneId }),
]);
export type TrackTarget = z.infer<typeof TrackTarget>;

/** One animated property of one target. Keyframes are kept sorted by frame, one per frame. */
export const PropertyTrack = z.object({
  id: TrackId,
  target: TrackTarget,
  property: AnimatableProperty,
  keyframes: z.array(Keyframe),
});
export type PropertyTrack = z.infer<typeof PropertyTrack>;

/** A reusable animation (walk cycle, wave, blink) stored on a character. */
export const AnimationClip = z.object({
  id: ClipId,
  name: Name,
  durationFrames: Duration,
  loop: z.boolean(),
  tracks: z.record(TrackId, PropertyTrack),
});
export type AnimationClip = z.infer<typeof AnimationClip>;

// --------------------------------------------------------------------------------------- Rigging

/**
 * What a bone stands for in a body. Ready-made motions (walk, wave, jump...) use roles to find the
 * bones to move, so they work on any skeleton whose bones have roles, drawn by hand or from a template.
 */
export const BoneRole = z.enum([
  "hips",
  "spine",
  "chest",
  "neck",
  "head",
  "upperArmL",
  "forearmL",
  "handL",
  "upperArmR",
  "forearmR",
  "handR",
  "thighL",
  "shinL",
  "footL",
  "thighR",
  "shinR",
  "footR",
  "tail",
]);
export type BoneRole = z.infer<typeof BoneRole>;

/**
 * A bone of a character's skeleton, in its rest (setup) pose. `x`, `y` and `rotation` are relative to
 * the parent bone (origin at the parent's base, x axis along the parent) or, for a root bone, to the
 * character's origin. Parts listed in `boundNodeIds` follow the bone: when it moves away from its rest
 * pose they move with it, keeping where they sat relative to it. A part follows at most one bone.
 */
export const Bone = z.object({
  id: BoneId,
  name: Name,
  parentId: BoneId.nullable(),
  x: z.number(),
  y: z.number(),
  length: z.number().min(0),
  rotation: z.number(),
  /** Bend limits for the rotation relative to the parent, in degrees, or null for no limit. */
  minRotation: z.number().min(-3600).max(3600).nullable(),
  maxRotation: z.number().min(-3600).max(3600).nullable(),
  role: BoneRole.nullable(),
  boundNodeIds: z.array(NodeId),
});
export type Bone = z.infer<typeof Bone>;

// ---------------------------------------------------------------------------------------- Assets

export const AssetKind = z.enum(["image", "svg", "audio", "font"]);
export type AssetKind = z.infer<typeof AssetKind>;

/** Relative POSIX path inside the project folder. Absolute paths and `..` are rejected. */
export const ProjectRelativePath = z
  .string()
  .min(1)
  .max(400)
  .refine(
    (p) => !p.startsWith("/") && !p.includes("\\") && !/^[a-zA-Z]:/.test(p) && !p.split("/").includes(".."),
    "Expected a relative path inside the project folder",
  );

/** How a voice speaks: the provider's model and its delivery settings. */
export const SpeechSettings = z.object({
  /** The provider's model, e.g. "eleven_multilingual_v2". */
  modelId: z.string().regex(/^[a-z0-9_]{1,64}$/),
  /** 0 = more expressive and variable, 1 = steadier. */
  stability: z.number().min(0).max(1),
  /** How closely to match the original voice. */
  similarity: z.number().min(0).max(1),
  /** Exaggeration of the voice's style (0 = none). */
  style: z.number().min(0).max(1),
  speakerBoost: z.boolean(),
  /** Speaking rate, 0.7–1.2 (1 = normal). */
  speed: z.number().min(0.7).max(1.2),
});
export type SpeechSettings = z.infer<typeof SpeechSettings>;

export const DEFAULT_SPEECH_SETTINGS: SpeechSettings = {
  modelId: "eleven_multilingual_v2",
  stability: 0.5,
  similarity: 0.75,
  style: 0,
  speakerBoost: true,
  speed: 1,
};

/** Where generated speech came from, kept on its audio asset so a line can be regenerated or compared. */
export const GeneratedSpeech = z.object({
  provider: z.enum(["elevenlabs"]),
  voiceId: z.string().min(1).max(200),
  voiceName: z.string().max(200),
  text: z.string().max(5000),
  /** The script line it speaks, if any. */
  scriptBlockId: ScriptBlockId.nullable(),
  settings: SpeechSettings,
  createdAt: z.iso.datetime(),
});
export type GeneratedSpeech = z.infer<typeof GeneratedSpeech>;

export const Asset = z.object({
  id: AssetId,
  kind: AssetKind,
  name: Name,
  file: ProjectRelativePath,
  mime: z.string().min(1).max(100),
  bytes: z.number().int().min(0),
  /** Content hash. Importing the same file twice reuses the stored copy. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  width: z.number().min(0).nullable(),
  height: z.number().min(0).nullable(),
  durationSec: z.number().min(0).nullable(),
  folder: z.string().max(200),
  importedAt: z.iso.datetime(),
  /** Set on audio made by a voice provider. */
  generated: GeneratedSpeech.nullable(),
});
export type Asset = z.infer<typeof Asset>;

// ------------------------------------------------------------------------------- Voice and audio

/** Which voice speaks for a character or the narrator. Never contains credentials. */
export const VoiceAssignment = z.object({
  provider: z.enum(["elevenlabs"]),
  voiceId: z.string().min(1).max(200),
  voiceName: z.string().max(200),
  settings: SpeechSettings,
});
export type VoiceAssignment = z.infer<typeof VoiceAssignment>;

export const AudioClip = z.object({
  id: AudioClipId,
  assetId: AssetId,
  startFrame: Frame,
  /** Trim window into the source file, in seconds. */
  inSec: z.number().min(0),
  outSec: z.number().min(0),
  gain: z.number().min(0).max(4),
  fadeInSec: z.number().min(0),
  fadeOutSec: z.number().min(0),
  /** Set when the clip is the spoken audio of a script line. */
  scriptBlockId: ScriptBlockId.nullable(),
});
export type AudioClip = z.infer<typeof AudioClip>;

export const AudioTrack = z.object({
  id: AudioTrackId,
  name: Name,
  role: z.enum(["dialogue", "voiceover", "music", "sfx", "ambient"]),
  volume: z.number().min(0).max(4),
  muted: z.boolean(),
  solo: z.boolean(),
  clips: z.record(AudioClipId, AudioClip),
});
export type AudioTrack = z.infer<typeof AudioTrack>;

// -------------------------------------------------------------------------------------- Characters

export const Character = z.object({
  id: CharacterId,
  name: Name,
  description: z.string().max(4000),
  tags: z.array(z.string().max(60)).max(50),
  /** The character's parts (head, eyes, arms...), structured exactly like scene nodes. */
  nodes: z.record(NodeId, SceneNode),
  rootIds: z.array(NodeId),
  bones: z.record(BoneId, Bone),
  clips: z.record(ClipId, AnimationClip),
  voice: VoiceAssignment.nullable(),
});
export type Character = z.infer<typeof Character>;

// ------------------------------------------------------------------------------------------ Scenes

export const Camera = z.object({
  /** World point at the centre of the frame. */
  x: z.number(),
  y: z.number(),
  zoom: z.number().min(0.01).max(100),
  rotation: z.number(),
});
export type Camera = z.infer<typeof Camera>;

export const Transition = z.object({
  kind: z.enum(["cut", "fade", "dissolve"]),
  durationFrames: Frame,
});
export type Transition = z.infer<typeof Transition>;

export const Scene = z.object({
  id: SceneId,
  name: Name,
  durationFrames: Duration,
  background: Paint,
  nodes: z.record(NodeId, SceneNode),
  /** Top-level node IDs, bottom to top in drawing order. */
  rootIds: z.array(NodeId),
  camera: Camera,
  tracks: z.record(TrackId, PropertyTrack),
  audioTracks: z.record(AudioTrackId, AudioTrack),
  audioTrackOrder: z.array(AudioTrackId),
  /** How this scene appears after the previous one. Ignored for the first scene. */
  transitionIn: Transition,
  notes: z.string().max(20_000),
});
export type Scene = z.infer<typeof Scene>;

// ------------------------------------------------------------------------------------------ Script

export const ScriptBlock = z.object({
  id: ScriptBlockId,
  kind: z.enum(["heading", "action", "dialogue", "narration", "note"]),
  text: z.string().max(20_000),
  /** The speaker's name as written in the script ("Boy"), for dialogue. */
  speaker: z.string().max(120),
  /** The library character who speaks the line, when assigned. */
  characterId: CharacterId.nullable(),
  sceneId: SceneId.nullable(),
  /** Emotional or delivery direction, e.g. "whispering", "surprised". */
  direction: z.string().max(500),
  /** How long the line or action should take, when the writer gave a timing. */
  seconds: z.number().min(0).max(3600).nullable(),
});
export type ScriptBlock = z.infer<typeof ScriptBlock>;

// ------------------------------------------------------------------------------------ Story plan

/** A short name a plan uses to refer to its own cast, scenes and props: "boy", "bedroom", "phone". */
export const PlanKey = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9_-]{0,39}$/,
    "Use lowercase letters, digits, - or _ (up to 40), e.g. boy or bedroom",
  );
export type PlanKey = z.infer<typeof PlanKey>;

/** A position as a fraction of the frame: x 0 = left edge, 1 = right edge; y 0 = top, 1 = bottom. */
const Fraction = z.number().min(-1).max(2);
const PlanSeconds = z.number().min(0).max(600);
const PlanText = (max: number) => z.string().trim().max(max);

export const PLAN_SETTINGS = ["plain", "room", "outdoors_day", "outdoors_night", "street"] as const;
export const PLAN_ACTIONS = [
  "walk",
  "run",
  "move",
  "jump",
  "wave",
  "point",
  "sit",
  "surprised",
  "idle",
  "talk",
  "appear",
  "disappear",
  "scale",
  "rotate",
] as const;

export const PlanLook = z.object({
  skin: Color.optional(),
  hair: Color.optional(),
  top: Color.optional(),
  bottom: Color.optional(),
});
export type PlanLook = z.infer<typeof PlanLook>;

export const PlanCastMember = z.object({
  key: PlanKey,
  name: Name,
  kind: z.enum(["person", "animal"]).default("person"),
  description: PlanText(400).default(""),
  look: PlanLook.default({}),
  /** The library character made (or matched) for this cast member. Set when the plan is applied. */
  characterId: CharacterId.nullable().default(null),
});
export type PlanCastMember = z.infer<typeof PlanCastMember>;

export const PlanPlacement = z.object({
  who: PlanKey,
  x: Fraction,
  /** Where the character's feet are. */
  y: Fraction,
  /** 1 = a standing person about a third of the frame tall. */
  scale: z.number().min(0.1).max(5).default(1),
});

export const PlanProp = z.object({
  key: PlanKey,
  name: Name,
  shape: z.enum(["rect", "ellipse", "polygon", "text"]),
  /** Centre of the prop. */
  x: Fraction,
  y: Fraction,
  /** Size as a fraction of the frame width / height. */
  width: z.number().min(0).max(2).default(0.1),
  height: z.number().min(0).max(2).default(0.1),
  color: Color.default("#8a6a4f"),
  /** Number of sides for a polygon (3 = triangle). */
  sides: z.number().int().min(3).max(12).default(3),
  text: PlanText(200).default(""),
  rotation: z.number().min(-360).max(360).default(0),
  /** Drawn behind the characters (default) or in front of them. */
  layer: z.enum(["back", "front"]).default("back"),
});
export type PlanProp = z.infer<typeof PlanProp>;

export const PlanAction = z.object({
  /** A cast member's key or a prop's key. */
  who: PlanKey,
  kind: z.enum(PLAN_ACTIONS),
  startSec: PlanSeconds,
  durationSec: z.number().min(0.1).max(600).default(1),
  /** Where a walk, run or move ends (fractions of the frame; feet for characters). */
  toX: Fraction.optional(),
  toY: Fraction.optional(),
  /** For `scale`: the size to reach, as a multiple of the current size. For `rotate`: degrees. */
  amount: z.number().min(-3600).max(3600).optional(),
  /** What the action is for, in the writer's words ("He checks his phone"). */
  note: PlanText(300).default(""),
});
export type PlanAction = z.infer<typeof PlanAction>;

export const PlanDialogue = z.object({
  /** A cast member's key, or "narrator". */
  who: PlanKey,
  text: PlanText(600).min(1),
  direction: PlanText(120).default(""),
  /** When the line starts. Lines without a time follow the previous one. */
  startSec: PlanSeconds.optional(),
});
export type PlanDialogue = z.infer<typeof PlanDialogue>;

export const PlanScene = z.object({
  key: PlanKey,
  title: Name,
  summary: PlanText(1000).default(""),
  durationSec: z.number().min(1).max(300),
  setting: z.enum(PLAN_SETTINGS).default("plain"),
  /** The place in words ("a cosy bedroom at sunrise"); kept as a note and colours the backdrop. */
  settingNote: PlanText(300).default(""),
  backgroundColor: Color.optional(),
  cast: z.array(PlanPlacement).max(12).default([]),
  props: z.array(PlanProp).max(30).default([]),
  actions: z.array(PlanAction).max(80).default([]),
  dialogue: z.array(PlanDialogue).max(60).default([]),
  /** A fixed framing for the scene: where the camera looks (fractions of the frame) and how close. */
  camera: z
    .object({
      x: Fraction.default(0.5),
      y: Fraction.default(0.5),
      zoom: z.number().min(0.3).max(4).default(1),
      note: PlanText(200).default(""),
    })
    .optional(),
  transition: z
    .object({ kind: z.enum(["cut", "fade", "dissolve"]), seconds: z.number().min(0).max(5).default(0.5) })
    .default({ kind: "cut", seconds: 0 }),
  /** Sound the scene needs. Toonix adds an empty track for each; the user supplies the sound. */
  audio: z
    .array(
      z.object({
        kind: z.enum(["music", "sfx", "ambient"]),
        description: PlanText(200).min(1),
      }),
    )
    .max(10)
    .default([]),
  /** The scene made from this plan scene. Set when the plan is applied. */
  sceneId: SceneId.nullable().default(null),
  /** Fingerprint of what was generated (see storyPlan.ts), to tell later hand edits. */
  fingerprint: z.string().max(40).nullable().default(null),
});
export type PlanScene = z.infer<typeof PlanScene>;

export const StoryPlan = z
  .object({
    title: Name,
    logline: PlanText(500).default(""),
    /** The story's shape: setup, turning points, ending. Shown in the preview. */
    structure: z
      .array(z.object({ beat: PlanText(60).min(1), summary: PlanText(500).default("") }))
      .max(12)
      .default([]),
    cast: z.array(PlanCastMember).max(12).default([]),
    scenes: z.array(PlanScene).min(1).max(40),
  })
  .superRefine((plan, ctx) => {
    const castKeys = new Set<string>();
    for (const [i, c] of plan.cast.entries()) {
      if (castKeys.has(c.key))
        ctx.addIssue({
          code: "custom",
          path: ["cast", i, "key"],
          message: `Cast key "${c.key}" is used twice`,
        });
      castKeys.add(c.key);
    }
    const sceneKeys = new Set<string>();
    for (const [i, s] of plan.scenes.entries()) {
      if (sceneKeys.has(s.key))
        ctx.addIssue({
          code: "custom",
          path: ["scenes", i, "key"],
          message: `Scene key "${s.key}" is used twice`,
        });
      sceneKeys.add(s.key);
      const propKeys = new Set<string>();
      for (const [j, p] of s.props.entries()) {
        if (propKeys.has(p.key) || castKeys.has(p.key)) {
          ctx.addIssue({
            code: "custom",
            path: ["scenes", i, "props", j, "key"],
            message: `Key "${p.key}" is already used in this scene`,
          });
        }
        propKeys.add(p.key);
      }
      const inScene = new Set<string>(propKeys);
      for (const [j, p] of s.cast.entries()) {
        if (!castKeys.has(p.who))
          ctx.addIssue({
            code: "custom",
            path: ["scenes", i, "cast", j, "who"],
            message: `"${p.who}" is not in the cast`,
          });
        inScene.add(p.who);
      }
      for (const [j, a] of s.actions.entries()) {
        if (!inScene.has(a.who))
          ctx.addIssue({
            code: "custom",
            path: ["scenes", i, "actions", j, "who"],
            message: `"${a.who}" is not a cast member placed in this scene, or a prop of it`,
          });
        if (a.startSec >= s.durationSec)
          ctx.addIssue({
            code: "custom",
            path: ["scenes", i, "actions", j, "startSec"],
            message: `Starts at ${String(a.startSec)}s but the scene is ${String(s.durationSec)}s long`,
          });
      }
      for (const [j, d] of s.dialogue.entries()) {
        if (d.who !== "narrator" && !castKeys.has(d.who))
          ctx.addIssue({
            code: "custom",
            path: ["scenes", i, "dialogue", j, "who"],
            message: `"${d.who}" is not in the cast (use "narrator" for narration)`,
          });
      }
    }
  });
export type StoryPlan = z.infer<typeof StoryPlan>;
/** What a caller may pass: fields with defaults can be left out. */
export type StoryPlanInput = z.input<typeof StoryPlan>;

// ---------------------------------------------------------------------------------------- Project

export const ProjectSettings = z.object({
  width: z.number().int().min(16).max(8192),
  height: z.number().int().min(16).max(8192),
  fps: z.number().int().min(1).max(120),
  backgroundColor: Color,
});
export type ProjectSettings = z.infer<typeof ProjectSettings>;

export const ExportSettings = z.object({
  format: z.enum(["mp4", "gif", "png-sequence", "wav"]),
  /** Output size as a multiple of the project size. */
  scale: z.number().min(0.1).max(4),
  quality: z.enum(["draft", "standard", "high"]),
  includeAudio: z.boolean(),
});
export type ExportSettings = z.infer<typeof ExportSettings>;

export const ProjectMeta = z.object({
  name: Name,
  createdAt: z.iso.datetime(),
  modifiedAt: z.iso.datetime(),
  /** Version of Toonix that created the project, for support and diagnostics. */
  createdWith: z.string().max(40),
});
export type ProjectMeta = z.infer<typeof ProjectMeta>;

export const ProjectDocument = z.object({
  format: z.literal(PROJECT_FORMAT),
  schemaVersion: z.literal(CURRENT_SCHEMA_VERSION),
  id: ProjectId,
  meta: ProjectMeta,
  settings: ProjectSettings,
  assets: z.record(AssetId, Asset),
  characters: z.record(CharacterId, Character),
  scenes: z.record(SceneId, Scene),
  sceneOrder: z.array(SceneId).min(1),
  /** The script as the writer typed it (`source`) and the blocks read from it (see script.ts). */
  script: z.object({ source: z.string().max(500_000), blocks: z.array(ScriptBlock).max(10_000) }),
  narratorVoice: VoiceAssignment.nullable(),
  /** The story plan the project's scenes were made from (Phase 11), or null. */
  storyPlan: StoryPlan.nullable(),
  exportSettings: ExportSettings,
});
export type ProjectDocument = z.infer<typeof ProjectDocument>;
