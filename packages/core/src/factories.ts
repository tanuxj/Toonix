/**
 * Builders for new entities with sensible defaults. Commands use these so that every new scene or node
 * starts from the same complete, valid shape no matter who created it (a tool, the AI or a test).
 */
import type { IdFactory } from "./ids.js";
import {
  CURRENT_SCHEMA_VERSION,
  IDENTITY_TRANSFORM,
  PROJECT_FORMAT,
  type AssetId,
  type CharacterId,
  type NodeId,
  type ProjectDocument,
  type ProjectId,
  type ProjectSettings,
  type Scene,
  type SceneId,
  type SceneNode,
  type PathSegment,
  type Stroke,
  type Transform,
} from "./schema.js";

export const DEFAULT_SETTINGS: ProjectSettings = {
  width: 1920,
  height: 1080,
  fps: 24,
  backgroundColor: "#ffffff",
};

export const DEFAULT_SCENE_SECONDS = 5;

export interface NewProjectOptions {
  name: string;
  settings?: Partial<ProjectSettings>;
  /** ISO timestamp; injected so tests are deterministic. */
  now: string;
  ids: IdFactory;
  appVersion: string;
}

export function createProject(options: NewProjectOptions): ProjectDocument {
  const settings: ProjectSettings = { ...DEFAULT_SETTINGS, ...options.settings };
  const scene = createScene({ ids: options.ids, name: "Scene 1", settings });
  return {
    format: PROJECT_FORMAT,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: options.ids.next("project") as ProjectId,
    meta: {
      name: options.name.trim(),
      createdAt: options.now,
      modifiedAt: options.now,
      createdWith: options.appVersion,
    },
    settings,
    assets: {},
    characters: {},
    scenes: { [scene.id]: scene },
    sceneOrder: [scene.id],
    script: { source: "", blocks: [] },
    narratorVoice: null,
    storyPlan: null,
    exportSettings: { format: "mp4", scale: 1, quality: "standard", includeAudio: true },
  };
}

export interface NewSceneOptions {
  ids: IdFactory;
  name: string;
  settings: ProjectSettings;
  durationFrames?: number;
}

export function createScene(options: NewSceneOptions): Scene {
  const { settings } = options;
  return {
    id: options.ids.next("scene") as SceneId,
    name: options.name,
    durationFrames: options.durationFrames ?? settings.fps * DEFAULT_SCENE_SECONDS,
    background: { kind: "solid", color: settings.backgroundColor },
    nodes: {},
    rootIds: [],
    camera: { x: settings.width / 2, y: settings.height / 2, zoom: 1, rotation: 0 },
    tracks: {},
    audioTracks: {},
    audioTrackOrder: [],
    transitionIn: { kind: "cut", durationFrames: 0 },
    notes: "",
  };
}

const NO_STROKE: Stroke = { paint: { kind: "none" }, width: 0, join: "round", cap: "round" };
const INK_STROKE: Stroke = {
  paint: { kind: "solid", color: "#1a1917" },
  width: 4,
  join: "round",
  cap: "round",
};

export interface StrokeSpec {
  /** Null for no stroke. */
  color: string | null;
  width: number;
  join?: Stroke["join"];
  cap?: Stroke["cap"];
}

/** The nodes `node.create` can make. */
export type BasicShapeSpec =
  | { type: "group" }
  | { type: "rect"; width: number; height: number; cornerRadius?: number; fill?: string }
  | { type: "ellipse"; radiusX: number; radiusY: number; fill?: string }
  | { type: "polygon"; points: number[]; closed: boolean; fill?: string }
  | { type: "text"; text: string; fontSize?: number; fill?: string }
  | { type: "image" | "svg"; assetId: AssetId; width: number; height: number }
  | {
      type: "path";
      segments: PathSegment[];
      fillRule?: "nonzero" | "evenodd";
      fill?: string | null;
      stroke?: StrokeSpec;
    }
  | { type: "character"; characterId: CharacterId };

export interface NewNodeOptions {
  id: NodeId;
  name: string;
  parentId: NodeId | null;
  transform?: Partial<Transform>;
  spec: BasicShapeSpec;
}

export function createBasicNode(options: NewNodeOptions): SceneNode {
  const base = {
    id: options.id,
    name: options.name,
    parentId: options.parentId,
    transform: { ...IDENTITY_TRANSFORM, ...options.transform },
    opacity: 1,
    visible: true,
    locked: false,
  };
  const { spec } = options;
  switch (spec.type) {
    case "group":
      return { ...base, type: "group", children: [] };
    case "rect":
      return {
        ...base,
        type: "rect",
        width: spec.width,
        height: spec.height,
        cornerRadius: spec.cornerRadius ?? 0,
        fill: { kind: "solid", color: spec.fill ?? "#7438f8" },
        stroke: NO_STROKE,
      };
    case "ellipse":
      return {
        ...base,
        type: "ellipse",
        radiusX: spec.radiusX,
        radiusY: spec.radiusY,
        fill: { kind: "solid", color: spec.fill ?? "#7438f8" },
        stroke: NO_STROKE,
      };
    case "polygon":
      return {
        ...base,
        type: "polygon",
        points: spec.points,
        closed: spec.closed,
        fill: spec.closed ? { kind: "solid", color: spec.fill ?? "#7438f8" } : { kind: "none" },
        stroke: INK_STROKE,
      };
    case "text":
      return {
        ...base,
        type: "text",
        text: spec.text,
        fontFamily: "Inter",
        fontSize: spec.fontSize ?? 48,
        fontWeight: 400,
        align: "left",
        lineHeight: 1.2,
        maxWidth: null,
        fill: { kind: "solid", color: spec.fill ?? "#1a1917" },
      };
    case "image":
    case "svg":
      return {
        ...base,
        type: spec.type,
        assetId: spec.assetId,
        width: spec.width,
        height: spec.height,
      };
    case "path":
      return {
        ...base,
        type: "path",
        segments: spec.segments,
        fillRule: spec.fillRule ?? "nonzero",
        fill: spec.fill ? { kind: "solid", color: spec.fill } : { kind: "none" },
        stroke: spec.stroke
          ? {
              paint:
                spec.stroke.color === null ? { kind: "none" } : { kind: "solid", color: spec.stroke.color },
              width: spec.stroke.width,
              join: spec.stroke.join ?? "round",
              cap: spec.stroke.cap ?? "round",
            }
          : INK_STROKE,
      };
    case "character":
      return { ...base, type: "character", characterId: spec.characterId, clips: [] };
  }
}
