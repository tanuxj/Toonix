/**
 * Story plans (Phase 11): turning a structured plan into a real, editable project.
 *
 * A plan is data (see `StoryPlan` in schema.ts): cast, scenes, props, actions, dialogue, camera,
 * transitions, sound needs. The user reviews and edits it first; `applyStoryPlan` then builds it with
 * the same commands the editor uses, so the result is ordinary scenes, objects, keyframes, characters,
 * script lines and audio tracks that can be changed by hand, and the whole thing is one undo step.
 *
 * What it will not do:
 * - touch scenes the plan does not own. A scene is rebuilt only when its plan scene changed (or the
 *   caller names it), and then only that scene.
 * - change a library character that already exists (the user may have redrawn it).
 * - delete the user's script: generated lines are added as marked sections and replaced section by
 *   section.
 */
import { CommandError } from "./commands/types.js";
import type { ProjectEditor, Transaction } from "./editor.js";
import { MOTION_PRESET_INFO, type MotionPreset } from "./rig.js";
import type {
  CharacterId,
  ClipId,
  NodeId,
  PlanAction,
  PlanCastMember,
  PlanProp,
  PlanScene,
  ProjectDocument,
  Scene,
  SceneId,
  StoryPlan,
} from "./schema.js";
import { backdropFor } from "./storyBackdrops.js";
import { CAST_HEIGHT, CAST_SKELETON, castParts } from "./storyCast.js";
import { addScriptSection, planMarker, replaceSection, type ScriptSectionInput } from "./storyScript.js";

// ------------------------------------------------------------------------------------ fingerprints

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * A short fingerprint of what is drawn and animated in a scene (objects, keyframes, camera,
 * background). Audio is left out, so voicing the lines does not count as editing the scene.
 */
export function sceneFingerprint(scene: Scene): string {
  const body = stable({
    nodes: scene.nodes,
    rootIds: scene.rootIds,
    tracks: scene.tracks,
    camera: scene.camera,
    background: scene.background,
  });
  return `${fnv(body)}${body.length.toString(16)}`.slice(0, 40);
}

/** What makes two plan scenes the same for rebuilding: everything the user can edit in the plan. */
export function planSceneSignature(scene: PlanScene): string {
  const { sceneId: _sceneId, fingerprint: _fingerprint, ...content } = scene;
  return stable(content);
}

export type PlanSceneState =
  /** No scene yet: applying makes one. */
  | "new"
  /** Its scene exists and nothing changed. */
  | "unchanged"
  /** Its plan changed since it was built: applying rebuilds this scene. */
  | "changed";

export interface PlanReview {
  states: Record<string, PlanSceneState>;
  /** Plan scenes to rebuild whose built scene was edited by hand since it was generated. */
  editedByHand: string[];
  /** Scenes of the saved plan that the new plan no longer has; they stay in the project. */
  dropped: string[];
}

/** What applying `plan` to `doc` would do, scene by scene. */
export function reviewPlan(
  doc: ProjectDocument,
  plan: StoryPlan,
  regenerate: readonly string[] = [],
): PlanReview {
  const saved = new Map((doc.storyPlan?.scenes ?? []).map((s) => [s.key, s]));
  const forced = new Set(regenerate);
  const states: Record<string, PlanSceneState> = {};
  const editedByHand: string[] = [];
  for (const s of plan.scenes) {
    const scene = s.sceneId ? doc.scenes[s.sceneId] : undefined;
    const old = saved.get(s.key);
    if (!scene || !old) {
      states[s.key] = "new";
      continue;
    }
    const same = planSceneSignature(s) === planSceneSignature(old);
    states[s.key] = same && !forced.has(s.key) ? "unchanged" : "changed";
    if (
      states[s.key] === "changed" &&
      old.fingerprint !== null &&
      sceneFingerprint(scene) !== old.fingerprint
    ) {
      editedByHand.push(s.key);
    }
  }
  const keys = new Set(plan.scenes.map((s) => s.key));
  const dropped = [...saved.keys()].filter((k) => !keys.has(k));
  return { states, editedByHand, dropped };
}

/** True when a project holds nothing yet but the empty scene every new project starts with. */
export function isPristineProject(doc: ProjectDocument): boolean {
  if (doc.sceneOrder.length !== 1 || Object.keys(doc.characters).length > 0) return false;
  if (doc.script.source.trim() !== "" || doc.storyPlan) return false;
  const first = doc.sceneOrder[0];
  const scene = first ? doc.scenes[first] : undefined;
  return (
    scene !== undefined &&
    Object.keys(scene.nodes).length === 0 &&
    Object.keys(scene.tracks).length === 0 &&
    scene.audioTrackOrder.length === 0 &&
    scene.notes === ""
  );
}

// ------------------------------------------------------------------------------------------ build

export interface ApplyOptions {
  /** Plan scene keys to rebuild even if unchanged (an explicit "regenerate this scene"). */
  regenerate?: readonly string[];
  /** Undo key so the whole application (and anything merged with it) is one undo step. */
  coalesceKey?: string;
  /** Who is applying it. */
  source?: "user" | "ai";
  label?: string;
}

export interface ApplyResult {
  plan: StoryPlan;
  createdScenes: SceneId[];
  rebuiltScenes: SceneId[];
  keptScenes: SceneId[];
  createdCharacters: CharacterId[];
  reusedCharacters: CharacterId[];
  /** Things that could not be done as planned (a motion a character cannot do, a line past the end...). */
  warnings: string[];
}

export type ApplyOutcome = { ok: true; value: ApplyResult } | { ok: false; message: string };

const clampFrames = (n: number) => Math.min(100_000, Math.max(1, Math.round(n)));
const flat = (text: string) => text.replace(/\s+/g, " ").trim();

interface Placed {
  nodeId: NodeId;
  characterId: CharacterId;
  name: string;
}

interface Thing {
  nodeId: NodeId;
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
}

const WORDS_PER_SECOND = 2.5;
const LINE_PAUSE_SEC = 0.35;

class Builder {
  private readonly fps: number;
  private readonly W: number;
  private readonly H: number;
  /** characterId -> preset -> clip id (null = this character cannot do it). */
  private readonly clips = new Map<string, Map<MotionPreset, ClipId | null>>();
  readonly warnings: string[] = [];
  readonly createdCharacters: CharacterId[] = [];
  readonly reusedCharacters: CharacterId[] = [];
  /** Cast key -> library character, for the whole plan. */
  readonly cast = new Map<string, { id: CharacterId; name: string; kind: "person" | "animal" }>();
  /** Local copy of the story order, kept in step with what the commands do. */
  order: SceneId[];

  constructor(
    private readonly tx: Transaction,
    private readonly before: ProjectDocument,
  ) {
    this.fps = before.settings.fps;
    this.W = before.settings.width;
    this.H = before.settings.height;
    this.order = [...before.sceneOrder];
  }

  private warn(text: string) {
    if (this.warnings.length < 40) this.warnings.push(text);
  }

  // ------------------------------------------------------------------------------------- cast

  /** Finds or makes the library character for each cast member. Existing characters are never changed. */
  buildCast(members: readonly PlanCastMember[]): void {
    const byName = new Map(
      Object.values(this.before.characters).map((c) => [c.name.trim().toLowerCase(), c]),
    );
    for (const member of members) {
      const known =
        (member.characterId ? this.before.characters[member.characterId] : undefined) ??
        byName.get(member.name.trim().toLowerCase());
      if (known) {
        this.cast.set(member.key, { id: known.id, name: known.name, kind: member.kind });
        this.reusedCharacters.push(known.id);
        const table = new Map<MotionPreset, ClipId | null>();
        for (const clip of Object.values(known.clips)) {
          for (const [preset, info] of Object.entries(MOTION_PRESET_INFO)) {
            if (clip.name === info.label && !table.has(preset as MotionPreset)) {
              table.set(preset as MotionPreset, clip.id);
            }
          }
        }
        this.clips.set(known.id, table);
        continue;
      }
      const { characterId } = this.tx.execute("character.create", {
        name: member.name,
        description: member.description,
        tags: ["story plan"],
      });
      for (const part of castParts(member.kind, member.look)) {
        this.tx.execute("node.create", {
          sceneId: characterId,
          name: part.name,
          transform: {
            x: part.x,
            y: part.y,
            ...(part.rotation !== undefined ? { rotation: part.rotation } : {}),
          },
          shape: part.shape,
        });
      }
      this.tx.execute("rig.addSkeleton", { characterId, template: CAST_SKELETON[member.kind] });
      this.clips.set(characterId, new Map());
      this.cast.set(member.key, { id: characterId, name: member.name, kind: member.kind });
      this.createdCharacters.push(characterId);
    }
  }

  private clipFor(characterId: CharacterId, preset: MotionPreset, who: string): ClipId | null {
    let table = this.clips.get(characterId);
    if (!table) {
      table = new Map();
      this.clips.set(characterId, table);
    }
    if (table.has(preset)) return table.get(preset) ?? null;
    let id: ClipId | null = null;
    try {
      id = this.tx.execute("clip.create", { characterId, preset }).clipId;
    } catch (error) {
      const why = error instanceof CommandError ? error.message : "it is not set up for it";
      this.warn(`${who} cannot ${MOTION_PRESET_INFO[preset].label.toLowerCase()}: ${why}`);
    }
    table.set(preset, id);
    return id;
  }

  // ------------------------------------------------------------------------------------ scenes

  private frames(sec: number): number {
    return Math.max(0, Math.round(sec * this.fps));
  }

  /** Builds one scene's contents. `sceneId` must already exist and be empty. */
  buildScene(sceneId: SceneId, plan: PlanScene): void {
    const { tx, W, H } = this;
    const total = clampFrames(plan.durationSec * this.fps);
    const backdrop = backdropFor(plan.setting, W, H);
    const notes = [
      plan.summary,
      plan.settingNote ? `Setting: ${plan.settingNote}` : "",
      plan.camera?.note ? `Camera: ${plan.camera.note}` : "",
      plan.audio.length > 0
        ? `Sound needed: ${plan.audio.map((a) => `${a.kind} - ${a.description}`).join("; ")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");
    tx.execute("scene.update", {
      sceneId,
      durationFrames: total,
      backgroundColor: plan.backgroundColor ?? backdrop.background,
      notes: notes.slice(0, 20_000),
      transitionIn: {
        kind: plan.transition.kind,
        durationFrames:
          plan.transition.kind === "cut" ? 0 : Math.max(1, this.frames(plan.transition.seconds)),
      },
      ...(plan.camera
        ? { camera: { x: plan.camera.x * W, y: plan.camera.y * H, zoom: plan.camera.zoom } }
        : {}),
    });

    if (backdrop.pieces.length > 0) {
      const { nodeId: group } = tx.execute("node.create", {
        sceneId,
        name: "Backdrop",
        shape: { type: "group" },
      });
      for (const piece of backdrop.pieces) {
        tx.execute("node.create", {
          sceneId,
          parentId: group,
          name: piece.name,
          transform: { x: piece.x, y: piece.y },
          shape: piece.shape,
        });
      }
    }

    const things = new Map<string, Thing>();
    for (const prop of plan.props.filter((p) => p.layer === "back")) this.addProp(sceneId, prop, things);

    const placed = new Map<string, Placed>();
    for (const slot of plan.cast) {
      const member = this.cast.get(slot.who);
      if (!member) continue;
      const scale = ((H * 0.32) / CAST_HEIGHT[member.kind]) * slot.scale;
      const x = slot.x * W;
      const y = slot.y * H;
      const { nodeId } = tx.execute("node.create", {
        sceneId,
        name: member.name,
        transform: { x, y, scaleX: scale, scaleY: scale },
        shape: { type: "character", characterId: member.id },
      });
      placed.set(slot.who, { nodeId, characterId: member.id, name: member.name });
      things.set(slot.who, { nodeId, x, y, scaleX: scale, scaleY: scale });
      // Characters breathe from the first frame to the last (other motions play over it).
      const idle = this.clipFor(member.id, "idle", member.name);
      if (idle) {
        tx.execute("clip.place", { sceneId, nodeId, clipId: idle, startFrame: 0, durationFrames: total });
      }
    }

    for (const prop of plan.props.filter((p) => p.layer === "front")) this.addProp(sceneId, prop, things);

    const ordered = plan.actions
      .map((a, i) => ({ a, i }))
      .sort((p, q) => p.a.startSec - q.a.startSec || p.i - q.i);
    for (const { a } of ordered) this.runAction(sceneId, a, total, placed, things);
    this.talkWhileSpeaking(sceneId, plan, total, placed);

    for (const sound of plan.audio) {
      tx.execute("audio.addTrack", {
        sceneId,
        role: sound.kind === "music" ? "music" : sound.kind === "sfx" ? "sfx" : "ambient",
        name: flat(sound.description).slice(0, 120),
      });
    }
  }

  private addProp(sceneId: SceneId, prop: PlanProp, things: Map<string, Thing>): void {
    const { W, H } = this;
    const w = prop.width * W;
    const h = prop.height * H;
    const cx = prop.x * W;
    const cy = prop.y * H;
    let result: { nodeId: NodeId };
    switch (prop.shape) {
      case "rect":
        result = this.tx.execute("node.create", {
          sceneId,
          name: prop.name,
          transform: { x: cx, y: cy, pivotX: w / 2, pivotY: h / 2, rotation: prop.rotation },
          shape: { type: "rect", width: w, height: h, fill: prop.color, cornerRadius: Math.min(w, h) * 0.08 },
        });
        break;
      case "ellipse":
        result = this.tx.execute("node.create", {
          sceneId,
          name: prop.name,
          transform: { x: cx, y: cy, rotation: prop.rotation },
          shape: { type: "ellipse", radiusX: w / 2, radiusY: h / 2, fill: prop.color },
        });
        break;
      case "polygon": {
        const points: number[] = [];
        for (let i = 0; i < prop.sides; i++) {
          const angle = -Math.PI / 2 + (i * 2 * Math.PI) / prop.sides;
          points.push(Math.round((Math.cos(angle) * w) / 2), Math.round((Math.sin(angle) * h) / 2));
        }
        result = this.tx.execute("node.create", {
          sceneId,
          name: prop.name,
          transform: { x: cx, y: cy, rotation: prop.rotation },
          shape: { type: "polygon", points, closed: true, fill: prop.color },
        });
        break;
      }
      case "text":
        result = this.tx.execute("node.create", {
          sceneId,
          name: prop.name,
          transform: { x: cx - w / 2, y: cy - h / 2, rotation: prop.rotation },
          shape: {
            type: "text",
            text: prop.text || prop.name,
            fontSize: Math.max(8, Math.round(h)),
            fill: prop.color,
          },
        });
        break;
    }
    things.set(prop.key, { nodeId: result.nodeId, x: cx, y: cy, scaleX: 1, scaleY: 1 });
  }

  private key(
    sceneId: SceneId,
    thing: Thing,
    property: "x" | "y" | "opacity" | "scaleX" | "scaleY" | "rotation",
    frame: number,
    value: number,
    easing: "linear" | "easeInOut" = "linear",
  ): void {
    this.tx.execute("keyframe.set", {
      sceneId,
      nodeId: thing.nodeId,
      property,
      frame,
      value,
      easing: { kind: easing },
    });
  }

  private runAction(
    sceneId: SceneId,
    a: PlanAction,
    total: number,
    placed: ReadonlyMap<string, Placed>,
    things: Map<string, Thing>,
  ): void {
    const thing = things.get(a.who);
    if (!thing) return;
    const person = placed.get(a.who);
    const label = person?.name ?? a.who;
    const start = Math.min(total - 1, this.frames(a.startSec));
    const duration = Math.max(1, this.frames(a.durationSec));
    const end = Math.min(total, start + duration);
    if (start + duration > total) {
      this.warn(`${label}'s ${a.kind} at ${String(a.startSec)}s runs past the end of the scene`);
    }

    const motion = (preset: MotionPreset) => {
      if (!person) {
        this.warn(`${label} is a prop, so it cannot ${a.kind}`);
        return;
      }
      const clipId = this.clipFor(person.characterId, preset, label);
      if (!clipId) return;
      this.tx.execute("clip.place", {
        sceneId,
        nodeId: person.nodeId,
        clipId,
        startFrame: start,
        durationFrames: Math.max(1, Math.min(duration, total - start)),
        blendFrames: Math.min(6, Math.floor(duration / 3)),
      });
    };
    const travel = (preset: MotionPreset | null) => {
      const toX = a.toX !== undefined ? a.toX * this.W : thing.x;
      const toY = a.toY !== undefined ? a.toY * this.H : thing.y;
      if (preset) motion(preset);
      const easing = preset ? "linear" : "easeInOut";
      if (toX !== thing.x) {
        this.key(sceneId, thing, "x", start, thing.x);
        this.key(sceneId, thing, "x", Math.max(start + 1, end), toX, easing);
      }
      if (toY !== thing.y) {
        this.key(sceneId, thing, "y", start, thing.y);
        this.key(sceneId, thing, "y", Math.max(start + 1, end), toY, easing);
      }
      thing.x = toX;
      thing.y = toY;
    };

    switch (a.kind) {
      case "walk":
        travel("walk");
        break;
      case "run":
        travel("run");
        break;
      case "move":
        travel(null);
        break;
      case "jump":
      case "wave":
      case "point":
      case "sit":
      case "surprised":
      case "idle":
      case "talk":
        motion(a.kind);
        break;
      case "appear":
        this.key(sceneId, thing, "opacity", 0, 0);
        if (start > 0) this.key(sceneId, thing, "opacity", start, 0);
        this.key(sceneId, thing, "opacity", Math.max(start + 1, end), 1);
        break;
      case "disappear":
        this.key(sceneId, thing, "opacity", start, 1);
        this.key(sceneId, thing, "opacity", Math.max(start + 1, end), 0);
        break;
      case "scale": {
        const factor = a.amount ?? 1.5;
        this.key(sceneId, thing, "scaleX", start, thing.scaleX);
        this.key(sceneId, thing, "scaleY", start, thing.scaleY);
        thing.scaleX *= factor;
        thing.scaleY *= factor;
        this.key(sceneId, thing, "scaleX", Math.max(start + 1, end), thing.scaleX, "easeInOut");
        this.key(sceneId, thing, "scaleY", Math.max(start + 1, end), thing.scaleY, "easeInOut");
        break;
      }
      case "rotate":
        this.key(sceneId, thing, "rotation", start, 0);
        this.key(sceneId, thing, "rotation", Math.max(start + 1, end), a.amount ?? 90, "easeInOut");
        break;
    }
  }

  /** A speaking cast member moves their mouth while the line is spoken (a generic talking motion, not lip-sync). */
  private talkWhileSpeaking(
    sceneId: SceneId,
    plan: PlanScene,
    total: number,
    placed: ReadonlyMap<string, Placed>,
  ): void {
    for (const line of dialogueTimes(plan)) {
      const person = placed.get(line.who);
      if (!person) continue;
      const start = this.frames(line.startSec);
      if (start >= total) {
        this.warn(`${person.name}'s line "${line.text.slice(0, 30)}" starts after the scene ends`);
        continue;
      }
      const clipId = this.clipFor(person.characterId, "talk", person.name);
      if (!clipId) return;
      this.tx.execute("clip.place", {
        sceneId,
        nodeId: person.nodeId,
        clipId,
        startFrame: start,
        durationFrames: Math.max(1, Math.min(this.frames(line.durationSec), total - start)),
        blendFrames: 3,
      });
    }
  }
}

/** When each line of a scene is spoken: its given start, else right after the line before it. */
export function dialogueTimes(
  plan: PlanScene,
): { who: string; text: string; direction: string; startSec: number; durationSec: number }[] {
  let cursor = 0;
  return plan.dialogue.map((d) => {
    const words = d.text.split(/\s+/).filter(Boolean).length;
    const durationSec = Math.max(1, Math.round((words / WORDS_PER_SECOND) * 10) / 10);
    const startSec = d.startSec ?? cursor;
    cursor = startSec + durationSec + LINE_PAUSE_SEC;
    return { who: d.who, text: d.text, direction: d.direction, startSec, durationSec };
  });
}

function uniqueSceneName(doc: ProjectDocument, base: string, taken: Set<string>): string {
  const lower = new Set([...Object.values(doc.scenes).map((s) => s.name.toLowerCase()), ...taken]);
  const root = flat(base).slice(0, 110) || "Scene";
  let name = root;
  for (let n = 2; lower.has(name.toLowerCase()); n++) name = `${root} ${String(n)}`;
  taken.add(name.toLowerCase());
  return name;
}

function sectionFor(plan: PlanScene, builder: Builder): ScriptSectionInput {
  return {
    key: plan.key,
    title: plan.title,
    summary: plan.summary,
    lines: dialogueTimes(plan).map((d) => ({
      speaker: d.who === "narrator" ? "Narrator" : (builder.cast.get(d.who)?.name ?? d.who),
      narration: d.who === "narrator",
      text: d.text,
      direction: d.direction,
      seconds: d.durationSec,
    })),
  };
}

function headingOf(doc: ProjectDocument, key: string) {
  const marker = planMarker(key);
  const blocks = doc.script.blocks;
  const at = blocks.findIndex((b) => b.kind === "note" && b.text === marker);
  const heading = at > 0 ? blocks[at - 1] : undefined;
  return heading?.kind === "heading" ? heading : undefined;
}

/**
 * Builds the plan into the project as one undo step. New plan scenes become scenes; plan scenes that
 * changed (or are named in `regenerate`) are rebuilt in place; the rest of the project is not touched.
 */
export function applyStoryPlan(
  editor: ProjectEditor,
  plan: StoryPlan,
  options: ApplyOptions = {},
): ApplyOutcome {
  const before = editor.document;
  const review = reviewPlan(before, plan, options.regenerate);
  const label = options.label ?? "Apply story plan";
  const coalesceKey =
    options.coalesceKey ?? `plan:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;
  const exec = { source: options.source ?? "user", coalesceKey } as const;

  const next = JSON.parse(JSON.stringify(plan)) as StoryPlan;
  const created: SceneId[] = [];
  const rebuilt: SceneId[] = [];
  const kept: SceneId[] = [];
  const sceneByKey = new Map<string, SceneId>();
  let builder: Builder | null = null;

  const built = editor.transaction(
    label,
    (tx) => {
      const b = new Builder(tx, before);
      builder = b;
      b.buildCast(next.cast);
      for (const member of next.cast) member.characterId = b.cast.get(member.key)?.id ?? null;

      const taken = new Set<string>();
      let script = before.script.source;
      const first = before.sceneOrder[0];
      const starter = isPristineProject(before) && first ? first : null;
      let previous: SceneId | null = null;

      for (const planScene of next.scenes) {
        const state = review.states[planScene.key] ?? "new";
        const existing = planScene.sceneId && before.scenes[planScene.sceneId] ? planScene.sceneId : null;
        let sceneId: SceneId;
        if (!existing) {
          const insertAfter: SceneId | null = previous ?? (starter ? null : (b.order.at(-1) ?? null));
          const made = tx.execute("scene.create", {
            name: uniqueSceneName(before, planScene.title, taken),
            durationFrames: clampFrames(planScene.durationSec * before.settings.fps),
            ...(insertAfter ? { afterSceneId: insertAfter } : {}),
          });
          sceneId = made.sceneId;
          b.order.splice(insertAfter ? b.order.indexOf(insertAfter) + 1 : b.order.length, 0, sceneId);
          b.buildScene(sceneId, planScene);
          created.push(sceneId);
          script = addScriptSection(script, sectionFor(planScene, b));
        } else if (state !== "unchanged") {
          sceneId = existing;
          tx.execute("story.resetScene", { sceneId });
          const current = before.scenes[sceneId]?.name ?? "";
          if (flat(planScene.title) !== current) {
            tx.execute("scene.update", { sceneId, name: uniqueSceneName(before, planScene.title, taken) });
          }
          b.buildScene(sceneId, planScene);
          rebuilt.push(sceneId);
          script = replaceSection(script, sectionFor(planScene, b));
        } else {
          sceneId = existing;
          kept.push(sceneId);
        }
        planScene.sceneId = sceneId;
        sceneByKey.set(planScene.key, sceneId);

        // Keep the plan's scenes in the plan's order, without moving anyone else's.
        if (previous) {
          const at = b.order.indexOf(sceneId);
          const prevAt = b.order.indexOf(previous);
          if (at < prevAt) {
            tx.execute("scene.reorder", { sceneId, toIndex: prevAt });
            b.order.splice(at, 1);
            b.order.splice(prevAt, 0, sceneId);
          }
        }
        previous = sceneId;
      }

      if (script !== before.script.source) tx.execute("script.setText", { text: script });
      if (starter && created.length > 0) tx.execute("scene.delete", { sceneId: starter });
    },
    exec,
  );
  if (!built.ok) {
    const details = built.error.issues?.length
      ? ` (${built.error.issues.map((i) => `${i.path}: ${i.message}`).join("; ")})`
      : "";
    return { ok: false, message: `${built.error.message}${details}` };
  }

  // Second step, merged into the same undo step: link script headings to their scenes, take the
  // fingerprints of what was just generated and keep the plan with the project.
  const after = editor.document;
  const linked = editor.transaction(
    label,
    (tx) => {
      for (const s of next.scenes) {
        const sceneId = sceneByKey.get(s.key);
        if (!sceneId) continue;
        const heading = headingOf(after, s.key);
        if (heading && heading.sceneId !== sceneId) {
          tx.execute("script.linkScene", { blockId: heading.id, sceneId });
        }
        if (created.includes(sceneId) || rebuilt.includes(sceneId)) {
          const scene = after.scenes[sceneId];
          if (scene) s.fingerprint = sceneFingerprint(scene);
        }
      }
      tx.execute("story.setPlan", { plan: next });
    },
    exec,
  );
  if (!linked.ok) return { ok: false, message: linked.error.message };

  const b = builder as Builder | null;
  return {
    ok: true,
    value: {
      plan: next,
      createdScenes: created,
      rebuiltScenes: rebuilt,
      keptScenes: kept,
      createdCharacters: b?.createdCharacters ?? [],
      reusedCharacters: b?.reusedCharacters ?? [],
      warnings: b?.warnings ?? [],
    },
  };
}
