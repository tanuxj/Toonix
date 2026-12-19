/**
 * The story timeline: the scenes one after another in story order. A scene's transition plays over its
 * first frames, mixing it with the previous scene's last frame, so scene lengths (and the frames inside
 * them) are exactly what the scene says; the story is as long as its scenes together.
 */
import type { Camera, ProjectDocument, ProjectSettings, SceneId, Transition } from "./schema.js";
import type { Point } from "./geometry.js";

export interface StoryScene {
  sceneId: SceneId;
  /** First story frame of the scene. */
  start: number;
  durationFrames: number;
  /** How it comes in after the previous scene (always a cut for the first scene). */
  transition: Transition;
}

export interface StoryTimeline {
  scenes: StoryScene[];
  totalFrames: number;
}

export function storyTimeline(doc: Pick<ProjectDocument, "scenes" | "sceneOrder">): StoryTimeline {
  const scenes: StoryScene[] = [];
  let start = 0;
  for (const [i, id] of doc.sceneOrder.entries()) {
    const scene = doc.scenes[id];
    if (!scene) continue;
    const transition: Transition =
      i === 0 || scene.transitionIn.kind === "cut"
        ? { kind: "cut", durationFrames: 0 }
        : {
            kind: scene.transitionIn.kind,
            durationFrames: Math.min(scene.transitionIn.durationFrames, scene.durationFrames),
          };
    scenes.push({ sceneId: id, start, durationFrames: scene.durationFrames, transition });
    start += scene.durationFrames;
  }
  return { scenes, totalFrames: start };
}

export interface StoryMoment {
  sceneId: SceneId;
  /** Frame inside the scene. */
  frame: number;
  /** Set while a transition plays: the previous scene (held on its last frame) and progress 0..1. */
  transition: { kind: "fade" | "dissolve"; fromSceneId: SceneId; fromFrame: number; progress: number } | null;
}

/** Which scene (and frame in it) a story frame shows. */
export function storyMomentAt(timeline: StoryTimeline, storyFrame: number): StoryMoment | null {
  const list = timeline.scenes;
  if (list.length === 0) return null;
  const f = Math.max(0, Math.min(timeline.totalFrames - 1, Math.floor(storyFrame)));
  let index = list.length - 1;
  for (let i = 0; i < list.length; i++) {
    const s = list[i] as StoryScene;
    if (f < s.start + s.durationFrames) {
      index = i;
      break;
    }
  }
  const scene = list[index] as StoryScene;
  const frame = f - scene.start;
  const previous = list[index - 1];
  const t = scene.transition;
  if (previous && t.kind !== "cut" && frame < t.durationFrames) {
    return {
      sceneId: scene.sceneId,
      frame,
      transition: {
        kind: t.kind,
        fromSceneId: previous.sceneId,
        fromFrame: previous.durationFrames - 1,
        progress: (frame + 1) / (t.durationFrames + 1),
      },
    };
  }
  return { sceneId: scene.sceneId, frame, transition: null };
}

/** First story frame of a scene, or null when it is not in the story. */
export function storyStartOf(timeline: StoryTimeline, sceneId: SceneId): number | null {
  return timeline.scenes.find((s) => s.sceneId === sceneId)?.start ?? null;
}

/** The camera that frames the page exactly, which is what a new scene starts with. */
export function defaultCamera(settings: Pick<ProjectSettings, "width" | "height">): Camera {
  return { x: settings.width / 2, y: settings.height / 2, zoom: 1, rotation: 0 };
}

export function isDefaultCamera(
  camera: Camera,
  settings: Pick<ProjectSettings, "width" | "height">,
): boolean {
  const d = defaultCamera(settings);
  return camera.x === d.x && camera.y === d.y && camera.zoom === d.zoom && camera.rotation % 360 === 0;
}

/** World corners of what a scene camera shows (clockwise from top-left). */
export function cameraFrameCorners(
  camera: Camera,
  settings: Pick<ProjectSettings, "width" | "height">,
): Point[] {
  const hw = settings.width / 2 / camera.zoom;
  const hh = settings.height / 2 / camera.zoom;
  const a = (camera.rotation * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ].map(([x = 0, y = 0]) => ({ x: camera.x + x * cos - y * sin, y: camera.y + x * sin + y * cos }));
}

/**
 * Matrix from world to the output frame (0..width, 0..height) for a scene camera: what the final
 * video shows.
 */
export function cameraViewMatrix(
  camera: Camera,
  settings: Pick<ProjectSettings, "width" | "height">,
): [number, number, number, number, number, number] {
  const a = (-camera.rotation * Math.PI) / 180;
  const z = camera.zoom;
  const cos = Math.cos(a) * z;
  const sin = Math.sin(a) * z;
  // frame = R(-rot) * z * (world - cam) + centre
  return [
    cos,
    sin,
    -sin,
    cos,
    settings.width / 2 - (cos * camera.x - sin * camera.y),
    settings.height / 2 - (sin * camera.x + cos * camera.y),
  ];
}
