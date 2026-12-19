/**
 * Bones on the canvas: drawing them (Bone tool), re-placing them at rest (Bones mode), and posing them
 * (Animate mode, or a selected placed character in a scene) by rotating, moving a root, or dragging a
 * tip with inverse kinematics. Gestures preview through engine bone overrides and commit as one command
 * or transaction, so each is one undo step.
 */
import {
  IDENTITY,
  apply,
  applyLinear,
  distanceToSegment,
  ikChain,
  invert,
  solveIk,
  type BoneId,
  type BonePose,
  type Mat,
  type NodeId,
  type Point,
} from "@toonix/core";
import {
  toScreen,
  worldCorners,
  type BoneOverride,
  type Camera,
  type ResolvedBone,
  type ResolvedScene,
} from "@toonix/engine";
import type { BonesOverlay } from "@toonix/engine/pixi";
import { requireEditor, useSession } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { toast } from "../../ui/overlays";
import { writeBoneChange } from "../timeline/animate";
import { timelineContext } from "../timeline/context";
import { useRig, useRigPrefs } from "./rigState";

const JOINT_HIT = 7;
const BODY_HIT = 6;
const SNAP_TIP = 9;
const DEG = 180 / Math.PI;

export interface RigHost {
  resolved(): ResolvedScene | null;
  camera(): Camera;
  refresh(): void;
  pushOverlay(): void;
}

interface Mods {
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
}

type Handle = "joint" | "tip" | "body";

type RigGesture =
  | { kind: "none" }
  | { kind: "create"; characterId: string; parentId: BoneId | null; start: Point; end: Point }
  | {
      kind: "rest";
      bone: ResolvedBone;
      handle: Handle;
      parentWorld: Mat;
      startPointer: Point;
      moved: boolean;
    }
  | {
      kind: "pose";
      bone: ResolvedBone;
      handle: Handle;
      parentWorld: Mat;
      /** Character space to world for the bone's character. */
      inst: Mat;
      chain: BoneId[] | null;
      startPointer: Point;
      moved: boolean;
    };

const det = (m: Mat) => m[0] * m[3] - m[1] * m[2];

function angleBetween(origin: Point, a: Point, b: Point): number {
  let d = (Math.atan2(b.y - origin.y, b.x - origin.x) - Math.atan2(a.y - origin.y, a.x - origin.x)) * DEG;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

const round = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places;

export class RigInteraction {
  /** Live bone values for the engine while a gesture runs. */
  readonly overrides = new Map<string, BoneOverride>();
  private gesture: RigGesture = { kind: "none" };
  private hoverKey: string | null = null;
  private hoverHandle: Handle | null = null;

  constructor(private readonly host: RigHost) {}

  get active(): boolean {
    return this.gesture.kind !== "none";
  }

  /** What the canvas is doing with bones: building the rig, posing a clip, posing in a scene, or nothing. */
  private context(): "rig" | "animate" | "scene" | null {
    const studio = useStudio.getState();
    if (studio.editingCharacterId) {
      const mode = useRig.getState().mode;
      return mode === "rig" ? "rig" : mode === "animate" ? "animate" : null;
    }
    return useRig.getState().posing ? "scene" : null;
  }

  /** Bones drawn and editable right now. */
  visibleBones(): ResolvedBone[] {
    const resolved = this.host.resolved();
    const mode = this.context();
    if (!resolved || !mode) return [];
    if (mode !== "scene") return resolved.bones.filter((b) => b.owner === null);
    const selected = useStudio.getState().selectedNodeIds;
    if (selected.length !== 1) return [];
    return resolved.bones.filter((b) => b.owner === selected[0]);
  }

  private screen(p: Point): Point {
    return toScreen(this.host.camera(), p);
  }

  private hit(screen: Point): { bone: ResolvedBone; handle: Handle } | null {
    const selected = useRig.getState().selectedBone;
    let best: { bone: ResolvedBone; handle: Handle; d: number } | null = null;
    for (const bone of this.visibleBones()) {
      const s = this.screen(bone.start);
      const e = this.screen(bone.end);
      const dJoint = Math.hypot(screen.x - s.x, screen.y - s.y);
      const dTip = Math.hypot(screen.x - e.x, screen.y - e.y);
      const dBody = distanceToSegment(screen, s, e);
      let found: { handle: Handle; d: number } | null = null;
      if (dTip <= JOINT_HIT) found = { handle: "tip", d: dTip };
      else if (dJoint <= JOINT_HIT) found = { handle: "joint", d: dJoint };
      else if (dBody <= BODY_HIT) found = { handle: "body", d: dBody };
      if (!found) continue;
      // The selected bone wins ties, so its handles stay grabbable where bones overlap.
      const d = found.d - (bone.key === selected ? 2 : 0);
      if (!best || d < best.d) best = { bone, handle: found.handle, d };
    }
    return best ? { bone: best.bone, handle: best.handle } : null;
  }

  private parentWorldOf(bone: ResolvedBone): Mat {
    const resolved = this.host.resolved();
    if (bone.parentKey) return resolved?.bonesByKey.get(bone.parentKey)?.world ?? IDENTITY;
    return this.instOf(bone);
  }

  private instOf(bone: ResolvedBone): Mat {
    if (!bone.owner) return IDENTITY;
    return this.host.resolved()?.byId.get(bone.owner)?.world ?? IDENTITY;
  }

  // ------------------------------------------------------------------------------- pointer

  pointerDown(screen: Point, world: Point, tool: string): boolean {
    const mode = this.context();
    const characterId = useStudio.getState().editingCharacterId;
    if (tool === "bone") {
      if (mode !== "rig" || !characterId) return false;
      // Start on a bone's tip to continue its chain; on a bone's body to branch from it.
      let parentId: BoneId | null = null;
      let start = world;
      let bestTip = SNAP_TIP;
      for (const bone of this.visibleBones()) {
        const e = this.screen(bone.end);
        const d = Math.hypot(screen.x - e.x, screen.y - e.y);
        if (d <= bestTip) {
          bestTip = d;
          parentId = bone.boneId;
          start = bone.end;
        }
      }
      if (!parentId) {
        const body = this.hit(screen);
        if (body) parentId = body.bone.boneId;
      }
      this.gesture = { kind: "create", characterId, parentId, start, end: start };
      this.host.pushOverlay();
      return true;
    }
    if (tool !== "select" || !mode) return false;
    const hit = this.hit(screen);
    const rig = useRig.getState();
    if (!hit) {
      if (rig.selectedBone !== null) rig.selectBone(null);
      return false;
    }
    rig.selectBone(hit.bone.key);
    if (mode !== "scene") useStudio.getState().select([]);
    if (mode === "rig") {
      this.gesture = {
        kind: "rest",
        bone: hit.bone,
        handle: hit.handle,
        parentWorld: this.parentWorldOf(hit.bone),
        startPointer: world,
        moved: false,
      };
      return true;
    }
    if (hit.bone.locked) {
      toast("info", "This character is locked. Unlock it in the layers panel to pose it.");
      return true;
    }
    if (mode === "animate" && timelineContext()?.kind !== "clip") {
      toast("info", "Create or pick a clip in the bar above the canvas, then pose the bones.");
      return true;
    }
    const character = this.characterOf(hit.bone);
    const ik = useRigPrefs.getState().ik && hit.handle === "tip" && hit.bone.bone.parentId !== null;
    this.gesture = {
      kind: "pose",
      bone: hit.bone,
      handle: hit.handle,
      parentWorld: this.parentWorldOf(hit.bone),
      inst: this.instOf(hit.bone),
      chain: ik && character ? ikChain(character.bones, hit.bone.boneId, 2) : null,
      startPointer: world,
      moved: false,
    };
    return true;
  }

  private characterOf(bone: ResolvedBone) {
    const doc = useSession.getState().project?.editor.document;
    if (!doc) return undefined;
    if (!bone.owner) {
      const id = useStudio.getState().editingCharacterId;
      return id ? doc.characters[id] : undefined;
    }
    const resolved = this.host.resolved();
    const node = resolved?.byId.get(bone.owner)?.node;
    return node?.type === "character" ? doc.characters[node.characterId] : undefined;
  }

  pointerMove(screen: Point, world: Point, mods: Mods): void {
    const g = this.gesture;
    if (g.kind === "create") {
      let end = world;
      if (mods.shift) {
        const len = Math.hypot(world.x - g.start.x, world.y - g.start.y);
        const a =
          Math.round(Math.atan2(world.y - g.start.y, world.x - g.start.x) / (Math.PI / 12)) * (Math.PI / 12);
        end = { x: g.start.x + Math.cos(a) * len, y: g.start.y + Math.sin(a) * len };
      }
      this.gesture = { ...g, end };
      this.host.pushOverlay();
      return;
    }
    if (g.kind === "none") return;
    const s0 = this.screen(g.startPointer);
    if (!g.moved && Math.hypot(screen.x - s0.x, screen.y - s0.y) < 3) return;
    g.moved = true;
    this.overrides.clear();
    const bone = g.bone;
    const inv = invert(g.parentWorld);
    const flip = det(g.parentWorld) < 0 ? -1 : 1;
    const snap = (r: number) => (mods.shift ? Math.round(r / 15) * 15 : r);
    if (g.kind === "rest") {
      const rest = bone.bone;
      if (g.handle === "joint") {
        const local = apply(inv, world);
        this.overrides.set(bone.key, { x: round(local.x), y: round(local.y) });
      } else if (g.handle === "tip") {
        const dir = applyLinear(inv, { x: world.x - bone.start.x, y: world.y - bone.start.y });
        this.overrides.set(bone.key, {
          rotation: round(snap(Math.atan2(dir.y, dir.x) * DEG)),
          length: round(Math.max(1, Math.hypot(dir.x, dir.y))),
        });
      } else {
        const delta = angleBetween(bone.start, g.startPointer, world) * flip;
        this.overrides.set(bone.key, { rotation: round(snap(rest.rotation + delta)) });
      }
      this.host.refresh();
      return;
    }
    // Posing.
    if (g.chain) {
      const character = this.characterOf(bone);
      if (!character) return;
      const pose = new Map<BoneId, BonePose>();
      for (const b of this.host.resolved()?.bones ?? [])
        if (b.owner === bone.owner) pose.set(b.boneId, b.pose);
      const target = apply(invert(g.inst), world);
      const prefix = bone.owner ? `${bone.owner}/` : "";
      for (const [id, rotation] of solveIk(character.bones, pose, g.chain, target)) {
        this.overrides.set(`${prefix}${id}`, { rotation: round(rotation) });
      }
    } else if (g.handle === "joint" && bone.bone.parentId === null) {
      const d = applyLinear(inv, { x: world.x - g.startPointer.x, y: world.y - g.startPointer.y });
      this.overrides.set(bone.key, { x: round(bone.pose.x + d.x), y: round(bone.pose.y + d.y) });
    } else {
      const delta = angleBetween(bone.start, g.startPointer, world) * flip;
      this.overrides.set(bone.key, { rotation: round(snap(bone.pose.rotation + delta)) });
    }
    this.host.refresh();
  }

  pointerUp(): void {
    const g = this.gesture;
    this.gesture = { kind: "none" };
    if (g.kind === "create") {
      const a = this.screen(g.start);
      const b = this.screen(g.end);
      if (Math.hypot(b.x - a.x, b.y - a.y) < 4) {
        this.host.pushOverlay();
        return;
      }
      const result = requireEditor().execute("bone.create", {
        characterId: g.characterId,
        start: { x: round(g.start.x), y: round(g.start.y) },
        end: { x: round(g.end.x), y: round(g.end.y) },
        parentId: g.parentId,
      });
      if (!result.ok) toast("error", result.error.message);
      else useRig.getState().selectBone(result.value.boneId);
      this.host.pushOverlay();
      return;
    }
    if (g.kind === "none") return;
    const pending = [...this.overrides.entries()];
    this.overrides.clear();
    if (!g.moved || pending.length === 0) {
      this.host.refresh();
      return;
    }
    const editor = requireEditor();
    let result;
    if (g.kind === "rest") {
      const characterId = useStudio.getState().editingCharacterId;
      const change = pending[0]?.[1] ?? {};
      result = characterId
        ? editor.execute("bone.update", {
            characterId,
            boneId: g.bone.boneId,
            ...(change.x !== undefined ? { x: change.x } : {}),
            ...(change.y !== undefined ? { y: change.y } : {}),
            ...(change.rotation !== undefined ? { rotation: change.rotation } : {}),
            ...(change.length !== undefined ? { length: change.length } : {}),
          })
        : null;
    } else {
      result = editor.transaction("Pose", (tx) => {
        for (const [key, o] of pending) {
          const slash = key.indexOf("/");
          const boneId = (slash < 0 ? key : key.slice(slash + 1)) as BoneId;
          const owner = slash < 0 ? undefined : (key.slice(0, slash) as NodeId);
          const values: Partial<Record<"x" | "y" | "rotation", number>> = {};
          if (o.rotation !== undefined) values.rotation = o.rotation;
          if (o.x !== undefined) values.x = o.x;
          if (o.y !== undefined) values.y = o.y;
          writeBoneChange(tx, owner ? { nodeId: owner, boneId } : { boneId }, values);
        }
      });
    }
    if (result && !result.ok) toast("error", result.error.message);
    if (!result?.ok || !result.changed) this.host.refresh();
  }

  cancel(): void {
    if (this.gesture.kind === "none") return;
    this.gesture = { kind: "none" };
    this.overrides.clear();
    this.host.refresh();
  }

  /** Tracks the bone under the pointer. True when the overlay needs redrawing. */
  hover(screen: Point | null): boolean {
    const hit = screen ? this.hit(screen) : null;
    const key = hit?.bone.key ?? null;
    const changed = key !== this.hoverKey;
    this.hoverKey = key;
    this.hoverHandle = hit?.handle ?? null;
    return changed;
  }

  cursor(tool: string): string | null {
    const g = this.gesture;
    if (g.kind === "create") return "crosshair";
    if (g.kind !== "none") return "grabbing";
    if (tool !== "select" || !this.hoverKey) return null;
    return this.hoverHandle === "joint" ? "move" : "grab";
  }

  /** Delete removes the selected bone in Bones mode; Escape lets go of the selected bone. */
  keyDown(e: KeyboardEvent): boolean {
    const rig = useRig.getState();
    const key = rig.selectedBone;
    if (!key) {
      // Escape ends posing a placed character.
      if (e.key === "Escape" && rig.posing && !useStudio.getState().editingCharacterId) {
        rig.setPosing(false);
        return true;
      }
      return false;
    }
    if (e.key === "Escape" && this.gesture.kind === "none") {
      rig.selectBone(null);
      return true;
    }
    const characterId = useStudio.getState().editingCharacterId;
    if (
      (e.key === "Delete" || e.key === "Backspace") &&
      characterId &&
      rig.mode === "rig" &&
      !key.includes("/")
    ) {
      const result = requireEditor().execute("bone.delete", { characterId, boneIds: [key as BoneId] });
      if (!result.ok) toast("error", result.error.message);
      else rig.selectBone(null);
      return true;
    }
    return false;
  }

  overlay(): BonesOverlay | null {
    const bones = this.visibleBones();
    const g = this.gesture;
    if (bones.length === 0 && g.kind !== "create") return null;
    const selected = useRig.getState().selectedBone;
    const resolved = this.host.resolved();
    const mode = this.context();
    const selectedBone = selected ? bones.find((b) => b.key === selected) : undefined;
    // In Bones mode, outline what the selected bone moves.
    const highlight: Point[][] = [];
    if (mode === "rig" && selectedBone && resolved) {
      for (const [id, item] of resolved.byId) {
        if (item.bone !== selectedBone.boneId) continue;
        const corners = worldCorners(resolved, id);
        if (corners) highlight.push(corners);
      }
    }
    const ik =
      mode !== "rig" && useRigPrefs.getState().ik && selectedBone && selectedBone.bone.parentId !== null
        ? selectedBone.end
        : null;
    return {
      items: bones.map((b) => ({
        start: b.start,
        end: b.end,
        state:
          b.key === selected ? "selected" : b.key === this.hoverKey ? "hover" : b.locked ? "dim" : "normal",
      })),
      draft: g.kind === "create" ? { start: g.start, end: g.end } : null,
      highlight,
      ikTip: ik,
    };
  }
}
