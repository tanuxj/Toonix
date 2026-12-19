/**
 * What the finished story shows at a story frame: the scene seen through its camera, and during a
 * transition the previous scene mixed in (a fade goes through black, a dissolve cross-fades). Used by
 * the story preview; export will use the same function so preview and export cannot differ.
 */
import {
  cameraViewMatrix,
  multiply,
  type Character,
  type CharacterId,
  type ProjectDocument,
  type Scene,
  type StoryMoment,
} from "@toonix/core";
import { evaluateScene, type ResolvedNode, type ResolvedScene } from "./evaluate.js";
import type { MeasureText } from "./text.js";

export interface StoryPicture {
  /** Items in output-frame coordinates (0..width, 0..height), ready for the renderer. */
  resolved: ResolvedScene;
  /** Page colour behind them. */
  background: string;
}

function hex(n: number): string {
  return Math.round(Math.min(255, Math.max(0, n)))
    .toString(16)
    .padStart(2, "0");
}

/** Mixes two #rrggbb colours: t = 0 gives `a`, 1 gives `b`. */
export function mixColor(a: string, b: string, t: number): string {
  const pa = /^#([0-9a-f]{6})$/i.exec(a)?.[1] ?? "ffffff";
  const pb = /^#([0-9a-f]{6})$/i.exec(b)?.[1] ?? "ffffff";
  const ch = (p: string, i: number) => parseInt(p.slice(i, i + 2), 16);
  return `#${[0, 2, 4].map((i) => hex(ch(pa, i) + (ch(pb, i) - ch(pa, i)) * t)).join("")}`;
}

const backgroundOf = (scene: Scene) =>
  scene.background.kind === "solid" ? scene.background.color : "#ffffff";

function framedItems(
  resolved: ResolvedScene,
  scene: Scene,
  doc: Pick<ProjectDocument, "settings">,
  prefix: string,
  alpha: number,
): ResolvedNode[] {
  const view = cameraViewMatrix(scene.camera, doc.settings);
  if (alpha <= 0) return [];
  return resolved.order.map((item) => ({
    ...item,
    key: `${prefix}${item.key}`,
    world: multiply(view, item.world),
    opacity: item.opacity * alpha,
  }));
}

export function storyPicture(
  doc: Pick<ProjectDocument, "scenes" | "settings"> & {
    characters: Readonly<Record<CharacterId, Character>>;
  },
  moment: StoryMoment,
  measureText?: MeasureText,
): StoryPicture | null {
  const scene = doc.scenes[moment.sceneId];
  if (!scene) return null;
  const evaluate = (s: Scene, frame: number) =>
    evaluateScene(s, { characters: doc.characters, frame, ...(measureText ? { measureText } : {}) });
  const current = evaluate(scene, moment.frame);
  const t = moment.transition;
  const from = t ? doc.scenes[t.fromSceneId] : undefined;
  if (!t || !from) {
    return {
      resolved: { ...current, order: framedItems(current, scene, doc, "", 1) },
      background: backgroundOf(scene),
    };
  }
  const previous = evaluate(from, t.fromFrame);
  const p = Math.min(1, Math.max(0, t.progress));
  if (t.kind === "fade") {
    // Out to black over the first half, in from black over the second.
    const out = p < 0.5;
    const level = out ? 1 - p * 2 : p * 2 - 1;
    const shown = out ? previous : current;
    const shownScene = out ? from : scene;
    return {
      resolved: { ...current, order: framedItems(shown, shownScene, doc, out ? "from:" : "", level) },
      background: mixColor("#000000", backgroundOf(shownScene), level),
    };
  }
  return {
    resolved: {
      ...current,
      order: [
        ...framedItems(previous, from, doc, "from:", 1 - p),
        ...framedItems(current, scene, doc, "", p),
      ],
    },
    background: mixColor(backgroundOf(from), backgroundOf(scene), p),
  };
}
