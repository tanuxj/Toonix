/**
 * The canvas controller: turns pointer, wheel and key input on the canvas into camera moves, live
 * previews and, when a gesture ends, commands. It is a plain class, not a React component: pointer
 * moves update the engine's overrides and the Pixi view directly, so React never re-renders while
 * dragging.
 */
import {
  apply,
  createBasicNode,
  insertAnchor,
  invert,
  isCharacterId,
  multiply,
  nearestOnPath,
  segmentsFromAnchors,
  smoothFreehand,
  spaceOf,
  type Anchor,
  type AssetId,
  type Mat,
  type NodeId,
  type NodeSpace,
  type PayloadOf,
  type Point,
  type Rect,
  type Scene,
  type SpaceId,
  type SubPath,
  type Transform,
  cameraFrameCorners,
  isDefaultCamera,
} from "@toonix/core";
import {
  HANDLE_POSITION,
  HANDLES,
  boxPlacement,
  collectSnapTargets,
  constrainAngle,
  dragRect,
  anchorsToProps,
  cloneAnchors,
  editableAnchors,
  evaluateScene,
  onionItems,
  fitRect,
  hitPart,
  hitTest,
  isPointEditable,
  mapSegments,
  pathPlacement,
  layoutText,
  marqueeSelect,
  movedPosition,
  nextZoomStep,
  ownBounds,
  parentWorldOf,
  pivotWorld,
  polylinePlacement,
  resize,
  rotated,
  selectionTarget,
  selectionWorldBounds,
  snapMove,
  snapPoint,
  toWorld,
  worldCorners,
  zoomAround,
  type Camera,
  type Guide,
  type Handle,
  type NodeOverride,
  type ResolvedNode,
  type ResolvedScene,
  type SnapSettings,
  type SnapTargets,
  type TextNodeData,
} from "@toonix/engine";
import type { Draft, OverlayInput, SceneInput } from "@toonix/engine/pixi";
import { projectFileUrl } from "../../platform/backend";
import { useAssetFiles } from "../../stores/assets";
import { requireEditor, useSession } from "../../stores/session";
import { spaceIdOf, useStudio } from "../../stores/studio";
import { openMenu, toast } from "../../ui/overlays";
import { RigInteraction } from "../rig/rigInteraction";
import { useRig, useRigPrefs } from "../rig/rigState";
import { writeNodeChange } from "../timeline/animate";
import { timelineContext } from "../timeline/context";
import { useTimelineSession, useTimelineView } from "../timeline/timelineState";
import {
  arrangeSelection,
  canGroup,
  deselectOrLeaveGroup,
  finishCharacterEditing,
  duplicateSelection,
  groupSelection,
  nudgeSelection,
  selectAll,
  ungroupSelection,
} from "./canvasActions";
import { useCanvasSession, useDrawStyle, useTool, useViewSettings, type ToolId } from "./canvasState";
import { canPaste, copySelection, cutSelection, pasteClipboard } from "./clipboard";
import {
  canMakeCharacter,
  convertSvgToShapes,
  convertToPaths,
  detachSelectedCharacter,
  editPlacedCharacter,
  makeCharacterFromSelection,
} from "./characterActions";
import { measureText } from "./measure";
import { deleteSelectedObjects } from "../studio/sceneActions";

/** What the controller needs from a renderer. `PixiSceneView` implements it. */
export interface SceneView {
  setScene(input: SceneInput): void;
  setCamera(camera: Camera): void;
  setOverlay(input: OverlayInput): void;
  resize(width: number, height: number): void;
  destroy(): void;
}

const FIT_PADDING = 48;
const DRAG_THRESHOLD = 3;
const HIT_TOLERANCE = 4;
const HANDLE_HIT = 6;
const ROTATE_ZONE = 18;
const SNAP_DISTANCE = 6;
const CLOSE_DISTANCE = 8;
const POINT_HIT = 6;
const PENCIL_STEP = 1.5;
/** Onion-skin tints: warm for earlier frames, cool for later ones. */
const ONION_PAST = 0xe0503c;
const ONION_FUTURE = 0x2f8f6a;

/** How far (screen px) a pencil stroke may stray from the simplified curve. */
const PENCIL_TOLERANCE = 1.2;

const ROTATE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#1a1917" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>',
)}") 12 12, alias`;

type Gesture =
  | { kind: "none" }
  | { kind: "pan"; start: Point; camera: Camera }
  | { kind: "press"; start: Point; startWorld: Point; ids: NodeId[] }
  | {
      kind: "move";
      startWorld: Point;
      ids: NodeId[];
      transforms: Map<NodeId, Transform>;
      parents: Map<NodeId, Mat>;
      box: Rect;
      targets: SnapTargets;
    }
  | { kind: "marquee"; startWorld: Point; base: NodeId[]; rect: Rect }
  | {
      kind: "resize";
      id: NodeId;
      handle: Handle;
      item: ResolvedNode;
      box: Rect;
      parentWorld: Mat;
      targets: SnapTargets;
      axisAligned: boolean;
    }
  | { kind: "rotate"; id: NodeId; startWorld: Point; startRotation: number; pivot: Point; parentWorld: Mat }
  | {
      kind: "draw";
      tool: "rect" | "ellipse" | "line" | "text";
      startWorld: Point;
      currentWorld: Point;
      targets: SnapTargets;
    }
  | { kind: "pencil"; points: Point[] }
  /** Dragging out the handles of the pen point just placed. */
  | { kind: "penHandle"; index: number }
  /** Dragging the selected anchors of the path being point-edited. */
  | { kind: "points"; startLocal: Point; base: SubPath[]; moved: boolean }
  | { kind: "pointHandle"; path: number; index: number; which: "in" | "out"; base: SubPath[] };

interface PointEditState {
  nodeId: NodeId;
  paths: SubPath[];
  /** Selected anchors as "path:index". */
  selected: Set<string>;
}

interface Modifiers {
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
}

const mounted: { canvas: CanvasController | null } = { canvas: null };

/** The canvas of the open Animation workspace, if it is mounted. */
export function activeCanvas(): CanvasController | null {
  return mounted.canvas;
}

function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (
    target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return true;
  }
  return (
    target instanceof HTMLInputElement &&
    !["checkbox", "radio", "button", "range", "color"].includes(target.type)
  );
}

function cursorForAngle(degrees: number): string {
  const names = ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"];
  const index = Math.floor(((((degrees + 22.5) % 180) + 180) % 180) / 45) % 4;
  return names[index] ?? "default";
}

export class CanvasController {
  private readonly host: HTMLElement;
  private view: SceneView | null = null;
  private camera: Camera = { zoom: 1, x: 0, y: 0 };
  private size = { width: 0, height: 0 };
  /** True until the user zooms or pans; resizing the window then keeps the page fitted. */
  private autoFit = true;
  private fittedFor = "";
  private resolved: ResolvedScene | null = null;
  private overrides = new Map<NodeId, NodeOverride>();
  private gesture: Gesture = { kind: "none" };
  private polygon: Point[] | null = null;
  /** Anchors (world space) of the path the pen is drawing. */
  private pen: Anchor[] | null = null;
  private pointEdit: PointEditState | null = null;
  /** The scene's camera while a character is open, restored on the way back. */
  private sceneView: { camera: Camera; autoFit: boolean } | null = null;
  private pointerWorld: Point | null = null;
  private lastPointer: { screen: Point; mods: Modifiers } | null = null;
  private guides: Guide[] = [];
  private hoverId: NodeId | null = null;
  private spaceDown = false;
  private pointerInside = false;
  private readonly cameraListeners = new Set<(camera: Camera) => void>();
  private readonly cleanups: (() => void)[] = [];
  private readonly rig: RigInteraction;

  constructor(host: HTMLElement) {
    this.host = host;
    this.rig = new RigInteraction({
      resolved: () => this.resolved,
      camera: () => this.camera,
      refresh: () => {
        this.refresh();
      },
      pushOverlay: () => {
        this.pushOverlay();
      },
    });
    mounted.canvas = this;
    const on = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement,
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => {
      target.addEventListener(type, fn, options);
      this.cleanups.push(() => {
        target.removeEventListener(type, fn, options);
      });
    };
    // Controls laid over the canvas (marked data-canvas-ui) handle their own pointer input.
    const fromUi = (e: Event) => e.target instanceof Element && e.target.closest("[data-canvas-ui]") !== null;
    on(host, "pointerdown", (e) => {
      if (!fromUi(e)) this.onPointerDown(e);
    });
    on(host, "pointermove", (e) => {
      this.onPointerMove(e);
    });
    on(host, "pointerup", (e) => {
      this.onPointerUp(e);
    });
    on(host, "pointercancel", () => {
      this.cancelGesture();
    });
    on(host, "pointerenter", () => {
      this.pointerInside = true;
    });
    on(host, "pointerleave", () => {
      this.pointerInside = false;
      if (this.hoverId !== null && this.gesture.kind === "none") {
        this.hoverId = null;
        this.pushOverlay();
      }
    });
    on(host, "dblclick", (e) => {
      if (!fromUi(e)) this.onDoubleClick(e);
    });
    on(host, "contextmenu", (e) => {
      if (!fromUi(e)) this.onContextMenu(e);
    });
    on(
      host,
      "wheel",
      (e) => {
        if (!fromUi(e)) this.onWheel(e);
      },
      { passive: false },
    );
    const onKeyDown = (e: KeyboardEvent) => {
      this.onKey(e, true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      this.onKey(e, false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    this.cleanups.push(() => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    });

    const editor = useSession.getState().project?.editor;
    if (editor) {
      this.cleanups.push(
        editor.subscribe(() => {
          this.refresh();
        }),
      );
    }
    this.cleanups.push(
      useStudio.subscribe((state, prev) => {
        const characterChanged = state.editingCharacterId !== prev.editingCharacterId;
        if (state.activeSceneId !== prev.activeSceneId || characterChanged) {
          this.rig.cancel();
          if (characterChanged && useTool.getState().tool === "bone") useTool.getState().setTool("select");
          this.endPolygon(false);
          this.endPen(false);
          this.finishPointEdit();
          useCanvasSession.setState({ scope: null, textEdit: null });
          this.hoverId = null;
          if (characterChanged && prev.editingCharacterId === null) {
            this.sceneView = { camera: this.camera, autoFit: this.autoFit };
          }
          this.refresh();
          if (characterChanged && state.editingCharacterId === null && this.sceneView) {
            const saved = this.sceneView;
            this.sceneView = null;
            if (state.activeSceneId === prev.activeSceneId) {
              this.setCamera(saved.camera, false);
              this.autoFit = saved.autoFit;
            }
          }
        } else if (state.selectedNodeIds !== prev.selectedNodeIds) {
          const editing = this.pointEdit;
          if (
            editing &&
            !(state.selectedNodeIds.length === 1 && state.selectedNodeIds[0] === editing.nodeId)
          ) {
            this.finishPointEdit();
          }
          this.pushOverlay();
        }
      }),
      useViewSettings.subscribe(() => {
        this.pushOverlay();
      }),
      useStudio.subscribe((state, prev) => {
        if (state.frame !== prev.frame) {
          // Text being typed belongs to the frame it started on.
          if (useCanvasSession.getState().textEdit) useCanvasSession.setState({ textEdit: null });
          this.refresh();
        } else if (state.selectedNodeIds !== prev.selectedNodeIds && useTimelineView.getState().onion) {
          this.refresh();
        }
      }),
      useTimelineView.subscribe((state, prev) => {
        if (state.onion !== prev.onion || state.onionStep !== prev.onionStep) this.refresh();
      }),
      useTimelineSession.subscribe((state, prev) => {
        if (state.playing !== prev.playing) this.refresh();
      }),
      useCanvasSession.subscribe((state, prev) => {
        if (state.textEdit !== prev.textEdit) this.syncTextEditOverride();
        if (state.scope !== prev.scope) this.pushOverlay();
      }),
      useAssetFiles.subscribe(() => {
        this.refresh();
      }),
      useRig.subscribe((state, prev) => {
        if (state.mode !== prev.mode && state.mode !== "rig" && useTool.getState().tool === "bone") {
          useTool.getState().setTool("select");
        }
        if (state.mode !== prev.mode || state.clipOf !== prev.clipOf || state.clipFrame !== prev.clipFrame) {
          this.rig.cancel();
          this.refresh();
        } else if (state.selectedBone !== prev.selectedBone || state.posing !== prev.posing) {
          this.pushOverlay();
        }
      }),
      useRigPrefs.subscribe(() => {
        this.pushOverlay();
      }),
      useTool.subscribe((state, prev) => {
        if (state.tool !== prev.tool) {
          this.endPolygon(false);
          this.endPen(true);
          if (state.tool !== "select") this.finishPointEdit();
          this.updateCursor(null);
        }
      }),
    );
  }

  attachView(view: SceneView): void {
    this.view = view;
    view.resize(this.size.width, this.size.height);
    view.setCamera(this.camera);
    this.refresh();
  }

  destroy(): void {
    for (const fn of this.cleanups) fn();
    this.cleanups.length = 0;
    this.view?.destroy();
    this.view = null;
    if (mounted.canvas === this) mounted.canvas = null;
  }

  // ------------------------------------------------------------------------------ document → view

  /** The space on the canvas: the active scene, or the library character being edited. */
  private spaceContext(): { spaceId: SpaceId; space: NodeSpace; scene: Scene | null } | null {
    const doc = useSession.getState().project?.editor.document;
    const spaceId = spaceIdOf(useStudio.getState());
    const space = doc && spaceId ? spaceOf(doc, spaceId) : undefined;
    if (!doc || !spaceId || !space) return null;
    return {
      spaceId,
      space,
      scene: isCharacterId(spaceId) ? null : (doc.scenes[spaceId] ?? null),
    };
  }

  private assetUrl = (assetId: AssetId): string | null => {
    const doc = useSession.getState().project?.editor.document;
    const asset = doc?.assets[assetId];
    if (!asset || useAssetFiles.getState().missing.has(asset.file)) return null;
    return projectFileUrl(asset.file);
  };

  /** Re-evaluates the scene (with live overrides) and redraws. */
  refresh(): void {
    const ctx = this.spaceContext();
    const doc = useSession.getState().project?.editor.document;
    if (!ctx || !doc) {
      this.resolved = null;
      return;
    }
    // In a character's Animate mode the canvas shows the open clip at the clip's playhead; otherwise a
    // character shows its rest pose.
    const timeline = timelineContext();
    const clipId = timeline?.kind === "clip" ? timeline.clipId : null;
    const frame = timeline?.frame ?? useStudio.getState().frame;
    const evaluateAt = (f: number) =>
      evaluateScene(ctx.space, {
        overrides: this.overrides,
        measureText,
        characters: doc.characters,
        frame: f,
        clipId,
        boneOverrides: this.rig.overrides,
      });
    this.resolved = evaluateAt(frame);
    const fitKey = `${ctx.spaceId}:${doc.settings.width}x${doc.settings.height}`;
    if (fitKey !== this.fittedFor && this.size.width > 0) {
      this.fittedFor = fitKey;
      this.fit();
    }
    this.syncPointEdit();
    // Onion skin: the selection (or the whole scene) at nearby frames, faint and tinted, under it.
    const onion = useTimelineView.getState();
    let drawn = this.resolved;
    if (timeline && onion.onion && !useTimelineSession.getState().playing) {
      const step = onion.onionStep;
      const last = timeline.duration - 1;
      const frames = [
        { frame: frame - step * 2, alpha: 0.12, tint: ONION_PAST },
        { frame: frame - step, alpha: 0.25, tint: ONION_PAST },
        { frame: frame + step, alpha: 0.25, tint: ONION_FUTURE },
        { frame: frame + step * 2, alpha: 0.12, tint: ONION_FUTURE },
      ].filter((f) => f.frame >= 0 && f.frame <= last);
      const selected = timeline.kind === "clip" ? [] : useStudio.getState().selectedNodeIds;
      const ghosts = onionItems(
        evaluateAt,
        this.resolved,
        frames,
        selected.length > 0 ? new Set(selected) : null,
      );
      if (ghosts.length > 0) drawn = { ...this.resolved, order: [...ghosts, ...this.resolved.order] };
    }
    this.view?.setScene({
      resolved: drawn,
      page: ctx.scene
        ? {
            width: doc.settings.width,
            height: doc.settings.height,
            background: ctx.scene.background.kind === "solid" ? ctx.scene.background.color : null,
          }
        : null,
      assetUrl: this.assetUrl,
    });
    this.pushOverlay();
  }

  private get selected(): NodeId[] {
    const resolved = this.resolved;
    return useStudio.getState().selectedNodeIds.filter((id) => resolved?.byId.has(id));
  }

  private boxCorners(): { corners: Point[]; handles: boolean; single: NodeId | null } | null {
    const resolved = this.resolved;
    const ids = this.selected;
    if (!resolved || ids.length === 0) return null;
    if (ids.length === 1) {
      const id = ids[0] as NodeId;
      const corners = worldCorners(resolved, id);
      if (!corners) return null;
      return { corners, handles: resolved.byId.get(id)?.locked === false, single: id };
    }
    const box = selectionWorldBounds(resolved, ids);
    if (!box) return null;
    return {
      corners: [
        { x: box.x, y: box.y },
        { x: box.x + box.width, y: box.y },
        { x: box.x + box.width, y: box.y + box.height },
        { x: box.x, y: box.y + box.height },
      ],
      handles: false,
      single: null,
    };
  }

  private pushOverlay(): void {
    const view = this.view;
    const resolved = this.resolved;
    if (!view || !resolved) return;
    const settings = useViewSettings.getState();
    const ids = this.selected;
    // While editing points, the points are the handles.
    const box = this.pointEdit ? null : this.boxCorners();
    const moving = this.gesture.kind === "move";
    let pivot: Point | null = null;
    if (box?.single && !moving) {
      const item = resolved.byId.get(box.single);
      if (item) pivot = pivotWorld(item.node.transform, parentWorldOf(resolved, box.single));
    }
    const draft = this.draft();
    view.setOverlay({
      selection:
        ids.length > 1
          ? ids.flatMap((id) => {
              const c = worldCorners(resolved, id);
              return c ? [c] : [];
            })
          : [],
      hover:
        this.hoverId !== null && !ids.includes(this.hoverId) && this.gesture.kind === "none"
          ? worldCorners(resolved, this.hoverId)
          : null,
      box: box ? { corners: box.corners, handles: box.handles && !moving } : null,
      pivot,
      marquee: this.gesture.kind === "marquee" ? this.gesture.rect : null,
      guides: this.guides,
      draft,
      grid: settings.showGrid ? settings.gridSize : null,
      safeAreas: settings.showSafeAreas && !this.editingCharacter(),
      points: this.pointsOverlay(),
      origin: this.editingCharacter() ? { x: 0, y: 0 } : null,
      bones: this.rig.overlay(),
      cameraFrame: this.cameraFrame(),
    });
  }

  /** The scene camera's frame, when it shows something other than the whole page. */
  private cameraFrame(): Point[] | null {
    const ctx = this.spaceContext();
    const settings = useSession.getState().project?.editor.document.settings;
    if (!ctx?.scene || !settings || isDefaultCamera(ctx.scene.camera, settings)) return null;
    return cameraFrameCorners(ctx.scene.camera, settings);
  }

  private editingCharacter(): boolean {
    return useStudio.getState().editingCharacterId !== null;
  }

  private draft(): Draft | null {
    const g = this.gesture;
    if (g.kind === "pencil") {
      const [first, ...rest] = g.points;
      if (!first) return null;
      return {
        kind: "path",
        segments: [{ op: "M", ...first }, ...rest.map((p) => ({ op: "L" as const, ...p }))],
        anchors: [],
      };
    }
    if (this.pen) {
      const anchors = [...this.pen];
      if (this.pointerWorld && g.kind === "none") anchors.push({ ...this.pointerWorld, in: null, out: null });
      return {
        kind: "path",
        segments: segmentsFromAnchors([{ anchors, closed: false }]),
        anchors: this.pen.map((a) => ({ x: a.x, y: a.y })),
      };
    }
    if (this.polygon) {
      const points = this.pointerWorld ? [...this.polygon, this.pointerWorld] : this.polygon;
      return { kind: "polyline", points, closed: false };
    }
    if (g.kind !== "draw") return null;
    const mods = this.lastPointer?.mods ?? { shift: false, alt: false, ctrl: false };
    if (g.tool === "line") {
      const end = mods.shift ? constrainAngle(g.startWorld, g.currentWorld) : g.currentWorld;
      return { kind: "polyline", points: [g.startWorld, end], closed: false };
    }
    const rect = dragRect(g.startWorld, g.currentWorld, mods.shift && g.tool !== "text", mods.alt);
    return { kind: g.tool === "ellipse" ? "ellipse" : "rect", rect };
  }

  // ------------------------------------------------------------------------------------ camera

  onCameraChange(listener: (camera: Camera) => void): () => void {
    this.cameraListeners.add(listener);
    listener(this.camera);
    return () => this.cameraListeners.delete(listener);
  }

  getCamera(): Camera {
    return this.camera;
  }

  private setCamera(camera: Camera, userAction: boolean): void {
    this.camera = camera;
    if (userAction) this.autoFit = false;
    this.view?.setCamera(camera);
    if (useCanvasSession.getState().zoom !== camera.zoom) useCanvasSession.setState({ zoom: camera.zoom });
    for (const listener of this.cameraListeners) listener(camera);
    this.pushOverlay();
  }

  setSize(width: number, height: number): void {
    const prev = this.size;
    this.size = { width, height };
    this.view?.resize(width, height);
    if (width <= 0 || height <= 0) return;
    if (this.autoFit || prev.width === 0) {
      this.fit();
    } else {
      // Keep the same world point in the middle of the view.
      this.setCamera(
        {
          ...this.camera,
          x: this.camera.x + (width - prev.width) / 2,
          y: this.camera.y + (height - prev.height) / 2,
        },
        false,
      );
    }
    if (this.fittedFor === "") this.refresh();
  }

  /** The page in a scene; a point at the origin in a character (so the origin is a snap target). */
  private pageRect(): Rect {
    if (this.editingCharacter()) return { x: 0, y: 0, width: 0, height: 0 };
    const doc = useSession.getState().project?.editor.document;
    return { x: 0, y: 0, width: doc?.settings.width ?? 1920, height: doc?.settings.height ?? 1080 };
  }

  /** What "fit" shows: the page, or a character's drawing (a square around the origin when empty). */
  private fitTarget(): Rect {
    if (!this.editingCharacter()) return this.pageRect();
    const resolved = this.resolved;
    const box = resolved ? selectionWorldBounds(resolved, resolved.scene.rootIds) : null;
    return box && box.width > 0 && box.height > 0 ? box : { x: -300, y: -300, width: 600, height: 600 };
  }

  fit(): void {
    if (this.size.width <= 0) return;
    this.autoFit = true;
    const character = this.editingCharacter();
    this.setCamera(
      character
        ? fitRect(this.fitTarget(), this.size.width, this.size.height, FIT_PADDING * 2, 4)
        : fitRect(this.fitTarget(), this.size.width, this.size.height, FIT_PADDING),
      false,
    );
  }

  zoomTo(zoom: number, around?: Point): void {
    const center = around ?? { x: this.size.width / 2, y: this.size.height / 2 };
    this.setCamera(zoomAround(this.camera, center, zoom), true);
  }

  zoomStep(direction: 1 | -1, around?: Point): void {
    this.zoomTo(nextZoomStep(this.camera.zoom, direction), around);
  }

  zoomToSelection(): void {
    const resolved = this.resolved;
    const box = resolved ? selectionWorldBounds(resolved, this.selected) : null;
    if (!box) {
      this.fit();
      return;
    }
    this.setCamera(fitRect(box, this.size.width, this.size.height, FIT_PADDING * 2, 8), true);
  }

  /** Scene coordinates of a viewport point, or null when it is outside the canvas. */
  worldAtClient(clientX: number, clientY: number): Point | null {
    const r = this.host.getBoundingClientRect();
    if (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) return null;
    return toWorld(this.camera, { x: clientX - r.left, y: clientY - r.top });
  }

  // ----------------------------------------------------------------------------------- pointer

  private screenPoint(e: { clientX: number; clientY: number }): Point {
    const r = this.host.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private mods(e: { shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }): Modifiers {
    return { shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey };
  }

  private snapSettings(): SnapSettings {
    const s = useViewSettings.getState();
    return {
      objects: s.snapToObjects,
      grid: s.snapToGrid ? s.gridSize : null,
      threshold: SNAP_DISTANCE / this.camera.zoom,
    };
  }

  private snapTargets(exclude: readonly NodeId[]): SnapTargets {
    const resolved = this.resolved;
    if (!resolved) return { xs: [], ys: [] };
    const scope = useCanvasSession.getState().scope;
    const scopeNode = scope ? resolved.byId.get(scope)?.node : undefined;
    return collectSnapTargets(
      resolved,
      new Set(exclude),
      this.pageRect(),
      scopeNode?.type === "group" ? scopeNode.children : undefined,
    );
  }

  private tool(): ToolId {
    return useTool.getState().tool;
  }

  private onPointerDown(e: PointerEvent): void {
    if (useCanvasSession.getState().textEdit) return;
    const screen = this.screenPoint(e);
    const world = toWorld(this.camera, screen);
    const mods = this.mods(e);
    this.lastPointer = { screen, mods };
    this.host.focus({ preventScroll: true });
    if (e.button === 1 || (e.button === 0 && (this.tool() === "hand" || this.spaceDown))) {
      e.preventDefault();
      this.gesture = { kind: "pan", start: screen, camera: this.camera };
      this.capture(e);
      this.updateCursor(null);
      return;
    }
    if (e.button !== 0) return;
    const tool = this.tool();
    this.capture(e);
    if (!this.pointEdit && this.rig.pointerDown(screen, world, tool)) {
      this.hoverId = null;
      this.updateCursor(null);
      this.pushOverlay();
      return;
    }
    if (tool === "bone") return;
    if (tool === "zoom") {
      this.zoomStep(mods.alt ? -1 : 1, screen);
      return;
    }
    if (tool === "polygon") {
      this.addPolygonPoint(world, screen);
      return;
    }
    if (tool === "pen") {
      this.addPenPoint(world, screen);
      return;
    }
    if (tool === "pencil") {
      this.gesture = { kind: "pencil", points: [world] };
      this.pushOverlay();
      return;
    }
    if (tool === "rect" || tool === "ellipse" || tool === "line" || tool === "text") {
      const targets = this.snapTargets([]);
      const start = tool === "text" ? world : snapPoint(world, targets, this.snapSettings()).point;
      this.gesture = { kind: "draw", tool, startWorld: start, currentWorld: start, targets };
      this.pushOverlay();
      return;
    }
    if (this.pointEdit && this.pointPointerDown(screen, mods)) return;
    this.selectPointerDown(screen, world, mods);
  }

  private capture(e: PointerEvent): void {
    try {
      this.host.setPointerCapture(e.pointerId);
    } catch {
      // The pointer may already be gone (synthetic events in tests); capture is only a convenience.
    }
  }

  private handleAt(
    screen: Point,
  ): { kind: "resize"; handle: Handle; angle: number } | { kind: "rotate" } | null {
    const box = this.boxCorners();
    if (!box?.handles || !box.single) return null;
    const pts = box.corners.map((p) => ({
      x: p.x * this.camera.zoom + this.camera.x,
      y: p.y * this.camera.zoom + this.camera.y,
    }));
    const [tl, tr, br, bl] = pts;
    if (!tl || !tr || !br || !bl) return null;
    const center = { x: (tl.x + br.x) / 2, y: (tl.y + br.y) / 2 };
    for (const handle of HANDLES) {
      const { fx, fy } = HANDLE_POSITION[handle];
      const top = { x: tl.x + (tr.x - tl.x) * fx, y: tl.y + (tr.y - tl.y) * fx };
      const bottom = { x: bl.x + (br.x - bl.x) * fx, y: bl.y + (br.y - bl.y) * fx };
      const p = { x: top.x + (bottom.x - top.x) * fy, y: top.y + (bottom.y - top.y) * fy };
      if (Math.abs(screen.x - p.x) <= HANDLE_HIT && Math.abs(screen.y - p.y) <= HANDLE_HIT) {
        const angle = (Math.atan2(p.y - center.y, p.x - center.x) * 180) / Math.PI;
        return { kind: "resize", handle, angle };
      }
    }
    // Just outside a corner: rotate.
    const inside = (() => {
      let sign = 0;
      for (let i = 0; i < 4; i++) {
        const a = pts[i] as Point;
        const b = pts[(i + 1) % 4] as Point;
        const cross = (b.x - a.x) * (screen.y - a.y) - (b.y - a.y) * (screen.x - a.x);
        if (cross !== 0) {
          if (sign === 0) sign = Math.sign(cross);
          else if (Math.sign(cross) !== sign) return false;
        }
      }
      return true;
    })();
    if (!inside && pts.some((p) => Math.hypot(screen.x - p.x, screen.y - p.y) <= ROTATE_ZONE))
      return { kind: "rotate" };
    return null;
  }

  private selectPointerDown(screen: Point, world: Point, mods: Modifiers): void {
    const resolved = this.resolved;
    const ctx = this.spaceContext();
    if (!resolved || !ctx) return;
    const handle = this.handleAt(screen);
    const single = this.selected.length === 1 ? this.selected[0] : undefined;
    if (handle && single) {
      const item = resolved.byId.get(single);
      const box = ownBounds(resolved, single);
      if (item && box) {
        const parentWorld = parentWorldOf(resolved, single);
        if (handle.kind === "resize") {
          const m = item.world;
          const axisAligned = Math.abs(m[1]) < 1e-9 && Math.abs(m[2]) < 1e-9;
          this.gesture = {
            kind: "resize",
            id: single,
            handle: handle.handle,
            item,
            box,
            parentWorld,
            targets: this.snapTargets([single]),
            axisAligned,
          };
        } else {
          this.gesture = {
            kind: "rotate",
            id: single,
            startWorld: world,
            startRotation: item.node.transform.rotation,
            pivot: pivotWorld(item.node.transform, parentWorld),
            parentWorld,
          };
        }
        return;
      }
    }

    const scope = useCanvasSession.getState().scope;
    const hit = hitTest(resolved, world, HIT_TOLERANCE / this.camera.zoom);
    const current = this.selected;
    if (hit) {
      const target = selectionTarget(resolved, hit.node.id, scope);
      if (target.scope !== scope) useCanvasSession.setState({ scope: target.scope });
      let next = current;
      if (mods.shift || mods.ctrl) {
        next = current.includes(target.id)
          ? current.filter((id) => id !== target.id)
          : [...current, target.id];
      } else if (!current.includes(target.id)) {
        next = [target.id];
      }
      if (next !== current) useStudio.getState().select(next);
      const ids = next.includes(target.id) ? next : [];
      this.gesture = { kind: "press", start: screen, startWorld: world, ids };
      return;
    }
    // Dragging inside a multi-selection's box moves it too.
    const box = current.length > 1 ? selectionWorldBounds(resolved, current) : null;
    if (
      box &&
      !mods.shift &&
      world.x >= box.x &&
      world.x <= box.x + box.width &&
      world.y >= box.y &&
      world.y <= box.y + box.height
    ) {
      this.gesture = { kind: "press", start: screen, startWorld: world, ids: current };
      return;
    }
    const base = mods.shift || mods.ctrl ? current : [];
    if (base.length !== current.length) useStudio.getState().select([]);
    this.gesture = {
      kind: "marquee",
      startWorld: world,
      base,
      rect: { x: world.x, y: world.y, width: 0, height: 0 },
    };
  }

  private onPointerMove(e: PointerEvent): void {
    const screen = this.screenPoint(e);
    const world = toWorld(this.camera, screen);
    const mods = this.mods(e);
    this.lastPointer = { screen, mods };
    this.pointerWorld = world;
    if (this.rig.active) {
      this.rig.pointerMove(screen, world, mods);
      return;
    }
    this.applyPointer(screen, world, mods);
  }

  /** Updates the current gesture for a pointer position (also re-run when Shift or Alt changes). */
  private applyPointer(screen: Point, world: Point, mods: Modifiers): void {
    const g = this.gesture;
    const resolved = this.resolved;
    switch (g.kind) {
      case "none": {
        if (this.polygon || this.pen) {
          this.pushOverlay();
          return;
        }
        this.updateHover(screen, world);
        return;
      }
      case "pencil": {
        const last = g.points[g.points.length - 1];
        if (last && Math.hypot(world.x - last.x, world.y - last.y) * this.camera.zoom < PENCIL_STEP) return;
        g.points.push(world);
        this.pushOverlay();
        return;
      }
      case "penHandle": {
        const anchor = this.pen?.[g.index];
        if (!anchor) return;
        const dx = world.x - anchor.x;
        const dy = world.y - anchor.y;
        const dragged = Math.hypot(dx, dy) * this.camera.zoom >= DRAG_THRESHOLD;
        anchor.out = dragged ? { x: world.x, y: world.y } : null;
        anchor.in = dragged ? { x: anchor.x - dx, y: anchor.y - dy } : null;
        this.pushOverlay();
        return;
      }
      case "points": {
        const edit = this.pointEdit;
        const item = edit ? this.resolved?.byId.get(edit.nodeId) : undefined;
        if (!edit || !item) return;
        const local = apply(invert(item.world), world);
        const dx = local.x - g.startLocal.x;
        const dy = local.y - g.startLocal.y;
        if (!g.moved && Math.hypot(dx, dy) * this.camera.zoom < DRAG_THRESHOLD) return;
        g.moved = true;
        const paths = cloneAnchors(g.base);
        for (const key of edit.selected) {
          const [pi, ai] = key.split(":").map(Number);
          const a = paths[pi ?? -1]?.anchors[ai ?? -1];
          if (!a) continue;
          a.x += dx;
          a.y += dy;
          if (a.in) a.in = { x: a.in.x + dx, y: a.in.y + dy };
          if (a.out) a.out = { x: a.out.x + dx, y: a.out.y + dy };
        }
        this.previewPoints(paths);
        return;
      }
      case "pointHandle": {
        const edit = this.pointEdit;
        const item = edit ? this.resolved?.byId.get(edit.nodeId) : undefined;
        if (!edit || !item) return;
        const local = apply(invert(item.world), world);
        const paths = cloneAnchors(g.base);
        const a = paths[g.path]?.anchors[g.index];
        if (!a) return;
        a[g.which] = { x: local.x, y: local.y };
        const other = g.which === "in" ? "out" : "in";
        const opposite = a[other];
        // Smooth points keep their handles in line (each keeps its own length) unless Alt is held.
        if (opposite && !mods.alt) {
          const len = Math.hypot(opposite.x - a.x, opposite.y - a.y);
          const vx = a.x - local.x;
          const vy = a.y - local.y;
          const vl = Math.hypot(vx, vy);
          if (vl > 1e-6) a[other] = { x: a.x + (vx / vl) * len, y: a.y + (vy / vl) * len };
        }
        this.previewPoints(paths);
        return;
      }
      case "pan":
        this.setCamera(
          { ...g.camera, x: g.camera.x + screen.x - g.start.x, y: g.camera.y + screen.y - g.start.y },
          true,
        );
        return;
      case "press": {
        if (Math.hypot(screen.x - g.start.x, screen.y - g.start.y) < DRAG_THRESHOLD || !resolved) return;
        const ids = g.ids.filter((id) => resolved.byId.get(id)?.locked === false);
        const box = selectionWorldBounds(resolved, ids);
        if (ids.length === 0 || !box) {
          this.gesture = { kind: "none" };
          return;
        }
        this.gesture = {
          kind: "move",
          startWorld: g.startWorld,
          ids,
          transforms: new Map(ids.map((id) => [id, resolved.byId.get(id)?.node.transform as Transform])),
          parents: new Map(ids.map((id) => [id, parentWorldOf(resolved, id)])),
          box,
          targets: this.snapTargets(ids),
        };
        this.hoverId = null;
        this.applyPointer(screen, world, mods);
        return;
      }
      case "move": {
        let dx = world.x - g.startWorld.x;
        let dy = world.y - g.startWorld.y;
        if (mods.shift) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        const snapped = mods.ctrl
          ? { dx, dy, guides: [] }
          : snapMove(g.box, dx, dy, g.targets, this.snapSettings());
        if (mods.shift) {
          if (dy === 0) snapped.dy = 0;
          if (dx === 0) snapped.dx = 0;
        }
        this.guides = snapped.guides;
        this.overrides.clear();
        for (const id of g.ids) {
          const t = g.transforms.get(id);
          const parent = g.parents.get(id);
          if (!t || !parent) continue;
          this.overrides.set(id, { transform: movedPosition(t, parent, { x: snapped.dx, y: snapped.dy }) });
        }
        this.refresh();
        return;
      }
      case "marquee": {
        const rect = dragRect(g.startWorld, world, false, false);
        this.gesture = { ...g, rect };
        if (resolved) {
          const hits = marqueeSelect(resolved, rect, useCanvasSession.getState().scope);
          const next = [...g.base, ...hits.filter((id) => !g.base.includes(id))];
          const prev = useStudio.getState().selectedNodeIds;
          if (next.length !== prev.length || next.some((id, i) => id !== prev[i]))
            useStudio.getState().select(next);
        }
        this.pushOverlay();
        return;
      }
      case "resize": {
        let pointer = world;
        this.guides = [];
        if (g.axisAligned && !mods.ctrl) {
          const snapped = snapPoint(world, g.targets, this.snapSettings());
          pointer = snapped.point;
          this.guides = snapped.guides;
        }
        const result = resize({
          item: g.item,
          box: g.box,
          parentWorld: g.parentWorld,
          handle: g.handle,
          pointer,
          keepAspect: mods.shift,
          fromCenter: mods.alt,
        });
        this.overrides.set(g.id, {
          transform: result.transform,
          ...(result.props ? { props: result.props } : {}),
        });
        this.refresh();
        return;
      }
      case "rotate": {
        const rotation = rotated(g.startRotation, g.pivot, g.startWorld, world, g.parentWorld, mods.shift);
        this.overrides.set(g.id, { transform: { rotation } });
        this.refresh();
        return;
      }
      case "draw": {
        const current =
          g.tool === "text" || mods.ctrl ? world : snapPoint(world, g.targets, this.snapSettings()).point;
        this.gesture = { ...g, currentWorld: current };
        this.pushOverlay();
        return;
      }
    }
  }

  private updateHover(screen: Point, world: Point): void {
    const resolved = this.resolved;
    const tool = this.tool();
    let hover: NodeId | null = null;
    let handle: ReturnType<CanvasController["handleAt"]> = null;
    const overBone = !this.spaceDown && !this.pointEdit && this.rig.hover(screen);
    if (overBone) this.pushOverlay();
    const boneCursor = this.spaceDown || this.pointEdit ? null : this.rig.cursor(tool);
    if (boneCursor) {
      if (this.hoverId !== null) {
        this.hoverId = null;
        this.pushOverlay();
      }
      if (this.host.style.cursor !== boneCursor) this.host.style.cursor = boneCursor;
      return;
    }
    if (resolved && tool === "select" && !this.spaceDown) {
      handle = this.handleAt(screen);
      if (!handle) {
        const hit = hitTest(resolved, world, HIT_TOLERANCE / this.camera.zoom);
        hover = hit ? selectionTarget(resolved, hit.node.id, useCanvasSession.getState().scope).id : null;
      }
    }
    if (hover !== this.hoverId) {
      this.hoverId = hover;
      this.pushOverlay();
    }
    this.updateCursor(handle);
  }

  private updateCursor(handle: ReturnType<CanvasController["handleAt"]>): void {
    const tool = this.tool();
    let cursor = "default";
    if (this.gesture.kind === "pan") cursor = "grabbing";
    else if (tool === "hand" || this.spaceDown) cursor = "grab";
    else if (tool === "zoom") cursor = this.lastPointer?.mods.alt ? "zoom-out" : "zoom-in";
    else if (tool === "text") cursor = "text";
    else if (tool === "select" && this.pointEdit) cursor = "default";
    else if (tool !== "select") cursor = "crosshair";
    else if (handle?.kind === "resize") cursor = cursorForAngle(handle.angle);
    else if (handle?.kind === "rotate") cursor = ROTATE_CURSOR;
    if (this.host.style.cursor !== cursor) this.host.style.cursor = cursor;
  }

  private onPointerUp(e: PointerEvent): void {
    if (this.rig.active) {
      try {
        if (this.host.hasPointerCapture(e.pointerId)) this.host.releasePointerCapture(e.pointerId);
      } catch {
        // Already released.
      }
      this.rig.pointerUp();
      this.updateCursor(null);
      return;
    }
    const g = this.gesture;
    this.gesture = { kind: "none" };
    this.guides = [];
    try {
      if (this.host.hasPointerCapture(e.pointerId)) this.host.releasePointerCapture(e.pointerId);
    } catch {
      // Already released.
    }
    switch (g.kind) {
      case "pan":
        this.updateCursor(null);
        return;
      case "press":
        // A click without a drag on an already-selected object in a multi-selection selects just it.
        if (!this.lastPointer?.mods.shift && !this.lastPointer?.mods.ctrl && g.ids.length > 1) {
          const resolved = this.resolved;
          const hit = resolved ? hitTest(resolved, g.startWorld, HIT_TOLERANCE / this.camera.zoom) : null;
          if (hit && resolved) {
            useStudio
              .getState()
              .select([selectionTarget(resolved, hit.node.id, useCanvasSession.getState().scope).id]);
          }
        }
        this.pushOverlay();
        return;
      case "move":
        this.commitOverrides("Move");
        return;
      case "resize":
        this.commitOverrides("Resize");
        return;
      case "rotate":
        this.commitOverrides("Rotate");
        return;
      case "marquee":
        this.pushOverlay();
        return;
      case "draw":
        this.finishDraw(g);
        return;
      case "pencil":
        this.finishPencil(g.points);
        return;
      case "penHandle":
        this.pushOverlay();
        return;
      case "points":
        if (g.moved) this.commitOverrides("Move points");
        else this.pushOverlay();
        return;
      case "pointHandle":
        this.commitOverrides("Edit curve");
        return;
      case "none":
        return;
    }
  }

  private cancelGesture(): void {
    this.rig.cancel();
    this.gesture = { kind: "none" };
    this.guides = [];
    if (this.overrides.size > 0 && !useCanvasSession.getState().textEdit) this.overrides.clear();
    this.syncTextEditOverride();
    this.refresh();
  }

  /** Turns the live preview into one undo step. */
  private commitOverrides(label: string): void {
    const ctx = this.spaceContext();
    const pending = [...this.overrides.entries()];
    this.overrides.clear();
    if (!ctx || pending.length === 0) {
      this.refresh();
      return;
    }
    const result = requireEditor().transaction(label, (tx) => {
      for (const [nodeId, o] of pending) {
        if (o.transform) writeNodeChange(tx, ctx.spaceId, nodeId, { transform: o.transform });
        if (o.props)
          tx.execute("node.setProps", {
            sceneId: ctx.spaceId,
            nodeId,
            props: o.props,
          });
      }
    });
    if (!result.ok) toast("error", result.error.message);
    // A no-op gesture causes no document change, so redraw without the overrides here.
    if (!result.ok || !result.changed) this.refresh();
  }

  // ---------------------------------------------------------------------------------- creating

  private parentForNew(): { parentId: NodeId | null; parentWorld: Mat } {
    const scope = useCanvasSession.getState().scope;
    const resolved = this.resolved;
    const scopeItem = scope && resolved ? resolved.byId.get(scope) : undefined;
    if (scope && scopeItem?.node.type === "group") return { parentId: scope, parentWorld: scopeItem.world };
    return { parentId: null, parentWorld: [1, 0, 0, 1, 0, 0] };
  }

  private createNode(
    shape: PayloadOf<"node.create">["shape"],
    transform: Partial<Transform>,
    backToSelect = true,
  ): void {
    const ctx = this.spaceContext();
    if (!ctx) return;
    const { parentId } = this.parentForNew();
    const result = requireEditor().execute("node.create", {
      sceneId: ctx.spaceId,
      ...(parentId ? { parentId } : {}),
      transform,
      shape,
    });
    if (!result.ok) {
      toast("error", result.error.message);
      return;
    }
    useStudio.getState().select([result.value.nodeId]);
    // Pen and pencil stay active, so the next stroke can start right away.
    if (backToSelect) useTool.getState().setTool("select");
  }

  private finishDraw(g: Extract<Gesture, { kind: "draw" }>): void {
    const mods = this.lastPointer?.mods ?? { shift: false, alt: false, ctrl: false };
    const { parentId, parentWorld } = this.parentForNew();
    const dragged =
      Math.hypot(g.currentWorld.x - g.startWorld.x, g.currentWorld.y - g.startWorld.y) * this.camera.zoom;
    if (g.tool === "text") {
      const toParent = invert(parentWorld);
      const at = apply(
        toParent,
        dragged >= 8
          ? { x: Math.min(g.startWorld.x, g.currentWorld.x), y: Math.min(g.startWorld.y, g.currentWorld.y) }
          : g.startWorld,
      );
      const maxWidth = dragged >= 8 ? Math.max(20, Math.abs(g.currentWorld.x - g.startWorld.x)) : null;
      useCanvasSession.setState({ textEdit: { nodeId: null, at, parentId, maxWidth, value: "" } });
      this.pushOverlay();
      return;
    }
    if (g.tool === "line") {
      if (dragged < 2) {
        this.pushOverlay();
        return;
      }
      const end = mods.shift ? constrainAngle(g.startWorld, g.currentWorld) : g.currentWorld;
      const placed = polylinePlacement([g.startWorld, end], parentWorld);
      this.createNode({ type: "polygon", points: placed.points, closed: false }, placed.transform);
      return;
    }
    // A click without a drag makes a 100 x 100 shape centred on the click.
    const rect =
      dragged < 2
        ? { x: g.startWorld.x - 50, y: g.startWorld.y - 50, width: 100, height: 100 }
        : dragRect(g.startWorld, g.currentWorld, mods.shift, mods.alt);
    if (rect.width < 1 || rect.height < 1) {
      this.pushOverlay();
      return;
    }
    if (g.tool === "rect") {
      const placed = boxPlacement(rect, parentWorld, false);
      this.createNode({ type: "rect", width: placed.width, height: placed.height }, placed.transform);
    } else {
      const placed = boxPlacement(rect, parentWorld, true);
      this.createNode(
        { type: "ellipse", radiusX: placed.width / 2, radiusY: placed.height / 2 },
        placed.transform,
      );
    }
  }

  private addPolygonPoint(world: Point, screen: Point): void {
    const snapped = snapPoint(world, this.snapTargets([]), this.snapSettings()).point;
    if (!this.polygon) {
      this.polygon = [snapped];
      this.pushOverlay();
      return;
    }
    const first = this.polygon[0];
    if (first && this.polygon.length >= 3) {
      const fs = {
        x: first.x * this.camera.zoom + this.camera.x,
        y: first.y * this.camera.zoom + this.camera.y,
      };
      if (Math.hypot(screen.x - fs.x, screen.y - fs.y) <= CLOSE_DISTANCE) {
        this.endPolygon(true);
        return;
      }
    }
    const last = this.polygon[this.polygon.length - 1];
    if (last && Math.hypot(last.x - snapped.x, last.y - snapped.y) * this.camera.zoom < 1) return;
    this.polygon = [...this.polygon, snapped];
    this.pushOverlay();
  }

  /** Finishes (or with `create` false, abandons) the polygon being drawn. */
  private endPolygon(create: boolean): void {
    const points = this.polygon;
    this.polygon = null;
    this.pointerWorld = null;
    if (create && points && points.length >= 2) {
      const { parentWorld } = this.parentForNew();
      const placed = polylinePlacement(points, parentWorld);
      this.createNode(
        { type: "polygon", points: placed.points, closed: points.length >= 3 },
        placed.transform,
      );
      return;
    }
    this.pushOverlay();
  }

  // ------------------------------------------------------------------------------- pen, pencil

  private addPenPoint(world: Point, screen: Point): void {
    const snapped = snapPoint(world, this.snapTargets([]), this.snapSettings()).point;
    const pen = this.pen ?? [];
    const first = pen[0];
    if (first && pen.length >= 2) {
      const fs = {
        x: first.x * this.camera.zoom + this.camera.x,
        y: first.y * this.camera.zoom + this.camera.y,
      };
      if (Math.hypot(screen.x - fs.x, screen.y - fs.y) <= CLOSE_DISTANCE) {
        this.endPen(true, true);
        return;
      }
    }
    pen.push({ x: snapped.x, y: snapped.y, in: null, out: null });
    this.pen = pen;
    this.gesture = { kind: "penHandle", index: pen.length - 1 };
    this.pushOverlay();
  }

  /** Finishes (or with `create` false, abandons) the pen path; `closed` joins it back to its start. */
  private endPen(create: boolean, closed = false): void {
    const anchors = this.pen;
    this.pen = null;
    if (create && anchors && anchors.length >= 2) {
      const style = useDrawStyle.getState();
      const world = segmentsFromAnchors([{ anchors, closed }]);
      const { parentWorld } = this.parentForNew();
      const placed = pathPlacement(world, parentWorld);
      if (placed) {
        this.createNode(
          {
            type: "path",
            segments: placed.segments,
            fill: closed ? style.fillColor : null,
            stroke: { color: style.strokeColor, width: style.strokeWidth },
          },
          placed.transform,
          false,
        );
        return;
      }
    }
    this.pushOverlay();
  }

  private finishPencil(points: Point[]): void {
    if (points.length < 2) {
      this.pushOverlay();
      return;
    }
    const path = smoothFreehand(points, PENCIL_TOLERANCE / this.camera.zoom);
    const style = useDrawStyle.getState();
    const { parentWorld } = this.parentForNew();
    const placed = pathPlacement(segmentsFromAnchors([path]), parentWorld);
    if (!placed) {
      this.pushOverlay();
      return;
    }
    this.createNode(
      {
        type: "path",
        segments: placed.segments,
        fill: null,
        stroke: { color: style.strokeColor, width: style.strokeWidth },
      },
      placed.transform,
      false,
    );
  }

  // ------------------------------------------------------------------------------ point editing

  /** Starts editing the points of a path or polygon. */
  editPoints(nodeId: NodeId): void {
    const item = this.resolved?.byId.get(nodeId);
    if (!item || item.locked || !isPointEditable(item.node)) return;
    useTool.getState().setTool("select");
    useStudio.getState().select([nodeId]);
    this.pointEdit = { nodeId, paths: editableAnchors(item.node), selected: new Set() };
    useCanvasSession.setState({ pointEdit: nodeId });
    this.pushOverlay();
  }

  finishPointEdit(): void {
    if (!this.pointEdit) return;
    this.pointEdit = null;
    if (useCanvasSession.getState().pointEdit !== null) useCanvasSession.setState({ pointEdit: null });
    this.pushOverlay();
  }

  /** Keeps the edited anchors in step with the document (after undo, redo or inspector edits). */
  private syncPointEdit(): void {
    const edit = this.pointEdit;
    if (!edit) return;
    const item = this.resolved?.byId.get(edit.nodeId);
    if (!item || item.locked || !isPointEditable(item.node)) {
      this.finishPointEdit();
      return;
    }
    if (this.gesture.kind === "points" || this.gesture.kind === "pointHandle") return;
    edit.paths = editableAnchors(item.node);
    for (const key of edit.selected) {
      const [pi, ai] = key.split(":").map(Number);
      if (!edit.paths[pi ?? -1]?.anchors[ai ?? -1]) edit.selected.delete(key);
    }
  }

  private previewPoints(paths: SubPath[]): void {
    const edit = this.pointEdit;
    const node = edit ? this.resolved?.byId.get(edit.nodeId)?.node : undefined;
    if (!edit || !node || !isPointEditable(node)) return;
    const props = anchorsToProps(node, paths);
    if (!props) return;
    edit.paths = paths;
    this.overrides.set(edit.nodeId, { props });
    this.refresh();
  }

  private pointsOverlay(): OverlayInput["points"] {
    const edit = this.pointEdit;
    const item = edit ? this.resolved?.byId.get(edit.nodeId) : undefined;
    if (!edit || !item) return null;
    const m = item.world;
    const toWorld = (p: Point) => apply(m, p);
    const showHandles = new Set<string>();
    for (const key of edit.selected) {
      const [pi, ai] = key.split(":").map(Number);
      const path = edit.paths[pi ?? -1];
      if (!path || ai === undefined || pi === undefined) continue;
      const n = path.anchors.length;
      showHandles.add(key);
      if (path.closed || ai > 0) showHandles.add(`${pi}:${(ai - 1 + n) % n}`);
      if (path.closed || ai < n - 1) showHandles.add(`${pi}:${(ai + 1) % n}`);
    }
    return {
      outline: mapSegments(segmentsFromAnchors(edit.paths), toWorld),
      anchors: edit.paths.flatMap((path, pi) =>
        path.anchors.map((a, ai) => {
          const key = `${pi}:${ai}`;
          const shown = showHandles.has(key);
          return {
            ...toWorld(a),
            selected: edit.selected.has(key),
            in: shown && a.in ? toWorld(a.in) : null,
            out: shown && a.out ? toWorld(a.out) : null,
          };
        }),
      ),
    };
  }

  /** What is under a screen point in point editing: a visible handle first, then an anchor. */
  private pointAt(
    screen: Point,
  ):
    | { kind: "handle"; path: number; index: number; which: "in" | "out" }
    | { kind: "anchor"; key: string }
    | null {
    const overlay = this.pointsOverlay();
    if (!overlay) return null;
    const near = (p: Point) =>
      Math.hypot(
        p.x * this.camera.zoom + this.camera.x - screen.x,
        p.y * this.camera.zoom + this.camera.y - screen.y,
      ) <= POINT_HIT;
    const edit = this.pointEdit;
    if (!edit) return null;
    let flat = 0;
    for (let pi = 0; pi < edit.paths.length; pi++) {
      const path = edit.paths[pi];
      for (let ai = 0; ai < (path?.anchors.length ?? 0); ai++) {
        const a = overlay.anchors[flat++];
        if (a?.in && near(a.in)) return { kind: "handle", path: pi, index: ai, which: "in" };
        if (a?.out && near(a.out)) return { kind: "handle", path: pi, index: ai, which: "out" };
      }
    }
    flat = 0;
    for (let pi = 0; pi < edit.paths.length; pi++) {
      for (let ai = 0; ai < (edit.paths[pi]?.anchors.length ?? 0); ai++) {
        const a = overlay.anchors[flat++];
        if (a && near(a)) return { kind: "anchor", key: `${pi}:${ai}` };
      }
    }
    return null;
  }

  /** Pointer down while editing points. Returns false when the press should select normally. */
  private pointPointerDown(screen: Point, mods: Modifiers): boolean {
    const edit = this.pointEdit;
    const item = edit ? this.resolved?.byId.get(edit.nodeId) : undefined;
    if (!edit || !item) return false;
    const hit = this.pointAt(screen);
    const world = toWorld(this.camera, screen);
    if (hit?.kind === "handle") {
      this.gesture = {
        kind: "pointHandle",
        path: hit.path,
        index: hit.index,
        which: hit.which,
        base: cloneAnchors(edit.paths),
      };
      return true;
    }
    if (hit?.kind === "anchor") {
      if (mods.shift) {
        if (edit.selected.has(hit.key)) edit.selected.delete(hit.key);
        else edit.selected.add(hit.key);
      } else if (!edit.selected.has(hit.key)) {
        edit.selected = new Set([hit.key]);
      }
      this.gesture = {
        kind: "points",
        startLocal: apply(invert(item.world), world),
        base: cloneAnchors(edit.paths),
        moved: false,
      };
      this.pushOverlay();
      return true;
    }
    // On the path itself: keep editing (double-click adds a point there); elsewhere: stop editing.
    const onPath = hitTest(this.resolved as ResolvedScene, world, HIT_TOLERANCE / this.camera.zoom);
    if (onPath?.node.id === edit.nodeId) {
      if (!mods.shift && edit.selected.size > 0) {
        edit.selected.clear();
        this.pushOverlay();
      }
      return true;
    }
    this.finishPointEdit();
    return false;
  }

  /** Commits edited anchors (or deletes the object when too few points are left). */
  private commitPoints(label: string, paths: SubPath[], convertFirst = false): void {
    const edit = this.pointEdit;
    const ctx = this.spaceContext();
    const item = edit ? this.resolved?.byId.get(edit.nodeId) : undefined;
    if (!edit || !ctx || !item || !isPointEditable(item.node)) return;
    const node = item.node;
    const asPath = convertFirst && node.type === "polygon";
    const props = asPath
      ? anchorsToProps({ ...node, type: "path", segments: [], fillRule: "nonzero" }, paths)
      : anchorsToProps(node, paths);
    const editor = requireEditor();
    if (!props) {
      const result = editor.execute("node.delete", { sceneId: ctx.spaceId, nodeIds: [edit.nodeId] });
      if (!result.ok) toast("error", result.error.message);
      this.finishPointEdit();
      return;
    }
    const result = editor.transaction(label, (tx) => {
      if (asPath) tx.execute("node.toPath", { sceneId: ctx.spaceId, nodeId: edit.nodeId });
      tx.execute("node.setProps", { sceneId: ctx.spaceId, nodeId: edit.nodeId, props });
    });
    if (!result.ok) toast("error", result.error.message);
  }

  /** Deletes the selected anchors. */
  private deleteSelectedPoints(): void {
    const edit = this.pointEdit;
    if (!edit || edit.selected.size === 0) return;
    const paths = cloneAnchors(edit.paths).map((path, pi) => ({
      closed: path.closed,
      anchors: path.anchors.filter((_, ai) => !edit.selected.has(`${pi}:${ai}`)),
    }));
    edit.selected.clear();
    this.commitPoints(
      "Delete points",
      paths.filter((p) => p.anchors.length >= 2),
    );
  }

  /** Double-click while editing points: on an anchor, toggles corner/smooth; on the path, adds a point. */
  private pointDoubleClick(screen: Point): boolean {
    const edit = this.pointEdit;
    const item = edit ? this.resolved?.byId.get(edit.nodeId) : undefined;
    if (!edit || !item || !isPointEditable(item.node)) return false;
    const hit = this.pointAt(screen);
    if (hit?.kind === "anchor") {
      const [pi, ai] = hit.key.split(":").map(Number);
      const paths = cloneAnchors(edit.paths);
      const path = paths[pi ?? -1];
      const a = path?.anchors[ai ?? -1];
      if (!path || !a || ai === undefined) return true;
      if (a.in || a.out) {
        a.in = null;
        a.out = null;
        this.commitPoints("Make corner", paths);
      } else {
        const n = path.anchors.length;
        const prev = path.anchors[path.closed ? (ai - 1 + n) % n : Math.max(0, ai - 1)] ?? a;
        const next = path.anchors[path.closed ? (ai + 1) % n : Math.min(n - 1, ai + 1)] ?? a;
        const tx = (next.x - prev.x) / 4;
        const ty = (next.y - prev.y) / 4;
        if (Math.hypot(tx, ty) < 1e-6) return true;
        a.in = { x: a.x - tx, y: a.y - ty };
        a.out = { x: a.x + tx, y: a.y + ty };
        this.commitPoints("Make smooth", paths, true);
      }
      return true;
    }
    const local = apply(invert(item.world), toWorld(this.camera, screen));
    const scale = Math.sqrt(Math.abs(item.world[0] * item.world[3] - item.world[1] * item.world[2])) || 1;
    const near = nearestOnPath(edit.paths, local);
    if (near && near.distance * scale * this.camera.zoom <= POINT_HIT + 2) {
      const paths = cloneAnchors(edit.paths);
      const path = paths[near.path];
      if (!path) return true;
      // Polygons have straight sides, so the new point goes exactly on the side.
      const at = insertAnchor(path, near.index, near.t);
      edit.selected = new Set([`${near.path}:${at}`]);
      this.commitPoints("Add point", paths);
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------------------- double-click

  private onDoubleClick(e: MouseEvent): void {
    if (this.polygon) {
      // The double-click's second press already added a point at the same spot; drop it.
      this.polygon = this.polygon.slice(0, -1);
      this.endPolygon(true);
      return;
    }
    if (this.pen) {
      this.pen = this.pen.slice(0, -1);
      this.endPen(true);
      return;
    }
    if (this.tool() !== "select") return;
    const resolved = this.resolved;
    if (!resolved) return;
    const screen = this.screenPoint(e);
    if (this.pointEdit && this.pointDoubleClick(screen)) return;
    const world = toWorld(this.camera, screen);
    const scope = useCanvasSession.getState().scope;
    const hit = hitTest(resolved, world, HIT_TOLERANCE / this.camera.zoom);
    if (!hit) {
      if (this.pointEdit) this.finishPointEdit();
      else deselectOrLeaveGroup();
      return;
    }
    const target = selectionTarget(resolved, hit.node.id, scope);
    const node = resolved.byId.get(target.id)?.node;
    if (node?.type === "group") {
      const inner = selectionTarget(resolved, hit.node.id, target.id);
      useCanvasSession.setState({ scope: target.id });
      useStudio.getState().select([inner.id]);
      return;
    }
    if (node?.type === "text") this.editText(node.id);
    else if (node?.type === "character") {
      const part = hitPart(resolved, world, HIT_TOLERANCE / this.camera.zoom);
      editPlacedCharacter(node.id, part?.owner === node.id ? part.node.id : null);
    } else if (node && isPointEditable(node)) this.editPoints(node.id);
  }

  editText(nodeId: NodeId): void {
    const node = this.resolved?.byId.get(nodeId);
    if (node?.node.type !== "text" || node.locked) return;
    useStudio.getState().select([nodeId]);
    useCanvasSession.setState({
      textEdit: {
        nodeId,
        at: null,
        parentId: node.node.parentId,
        maxWidth: node.node.maxWidth,
        value: node.node.text,
      },
    });
  }

  private syncTextEditOverride(): void {
    const edit = useCanvasSession.getState().textEdit;
    let changed = false;
    for (const [id, o] of this.overrides) {
      if (o.visible === false && id !== edit?.nodeId) {
        this.overrides.delete(id);
        changed = true;
      }
    }
    if (edit?.nodeId && this.overrides.get(edit.nodeId)?.visible !== false) {
      this.overrides.set(edit.nodeId, { visible: false });
      changed = true;
    }
    if (changed) this.refresh();
    else this.pushOverlay();
  }

  /** Where the inline text editor goes: screen-from-local matrix and the text's style. */
  textFrame(): { matrix: Mat; node: TextNodeData | null } | null {
    const edit = useCanvasSession.getState().textEdit;
    const resolved = this.resolved;
    if (!edit || !resolved) return null;
    const screen: Mat = [this.camera.zoom, 0, 0, this.camera.zoom, this.camera.x, this.camera.y];
    if (edit.nodeId) {
      const item = resolved.byId.get(edit.nodeId);
      if (item?.node.type !== "text") return null;
      return { matrix: multiply(screen, item.world), node: item.node };
    }
    const parentWorld = edit.parentId
      ? (resolved.byId.get(edit.parentId)?.world ?? [1, 0, 0, 1, 0, 0])
      : [1, 0, 0, 1, 0, 0];
    const at = edit.at ?? { x: 0, y: 0 };
    return { matrix: multiply(multiply(screen, parentWorld as Mat), [1, 0, 0, 1, at.x, at.y]), node: null };
  }

  /** Ends inline text editing, creating, changing or (when emptied) deleting the text. */
  commitText(value: string): void {
    const edit = useCanvasSession.getState().textEdit;
    const ctx = this.spaceContext();
    useCanvasSession.setState({ textEdit: null });
    if (!edit || !ctx) return;
    const editor = requireEditor();
    if (edit.nodeId) {
      const node = ctx.space.nodes[edit.nodeId];
      if (node?.type !== "text") return;
      if (value.trim() === "") {
        const result = editor.execute("node.delete", { sceneId: ctx.spaceId, nodeIds: [edit.nodeId] });
        if (!result.ok) toast("error", result.error.message);
        else useStudio.getState().select([]);
      } else if (value !== node.text) {
        const result = editor.execute("node.setProps", {
          sceneId: ctx.spaceId,
          nodeId: edit.nodeId,
          props: { text: value },
        });
        if (!result.ok) toast("error", result.error.message);
      }
      return;
    }
    if (value.trim() === "" || !edit.at) return;
    const at = edit.at;
    // Measure the text as it will be created, so its pivot can sit in its middle.
    const preview = createBasicNode({
      id: "nod_00000000" as NodeId,
      name: "Text",
      parentId: null,
      spec: { type: "text", text: value },
    });
    if (preview.type !== "text") return;
    const layout = layoutText({ ...preview, maxWidth: edit.maxWidth }, measureText);
    const result = editor.transaction("Add text", (tx) => {
      const { nodeId } = tx.execute("node.create", {
        sceneId: ctx.spaceId,
        ...(edit.parentId ? { parentId: edit.parentId } : {}),
        transform: {
          x: at.x + layout.width / 2,
          y: at.y + layout.height / 2,
          pivotX: layout.width / 2,
          pivotY: layout.height / 2,
        },
        shape: { type: "text", text: value },
      });
      if (edit.maxWidth !== null) {
        tx.execute("node.setProps", { sceneId: ctx.spaceId, nodeId, props: { maxWidth: edit.maxWidth } });
      }
      return nodeId;
    });
    if (!result.ok) {
      toast("error", result.error.message);
      return;
    }
    useStudio.getState().select([result.value]);
    useTool.getState().setTool("select");
  }

  // ------------------------------------------------------------------------------- wheel, keys

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.size.height : 1;
    const dx = e.deltaX * unit;
    const dy = e.deltaY * unit;
    if (e.ctrlKey || e.metaKey) {
      const factor = Math.exp(-dy * 0.0015);
      this.zoomTo(this.camera.zoom * factor, this.screenPoint(e));
      return;
    }
    const panX = e.shiftKey && dx === 0 ? dy : dx;
    const panY = e.shiftKey && dx === 0 ? 0 : dy;
    this.setCamera({ ...this.camera, x: this.camera.x - panX, y: this.camera.y - panY }, true);
  }

  private onKey(e: KeyboardEvent, down: boolean): void {
    if (isTextInput(e.target) || document.querySelector("[data-modal-open]")) return;
    if (e.key === " ") {
      if (down && !this.pointerInside && !this.spaceDown) return;
      if (down) e.preventDefault();
      if (this.spaceDown !== down) {
        this.spaceDown = down;
        this.updateCursor(null);
      }
      return;
    }
    if (e.key === "Shift" || e.key === "Alt" || e.key === "Control" || e.key === "Meta") {
      if (e.key === "Alt") e.preventDefault();
      const last = this.lastPointer;
      if (last && this.gesture.kind !== "none") {
        const mods = {
          shift: e.key === "Shift" ? down : last.mods.shift,
          alt: e.key === "Alt" ? down : last.mods.alt,
          ctrl: e.key === "Control" || e.key === "Meta" ? down : last.mods.ctrl,
        };
        this.lastPointer = { screen: last.screen, mods };
        this.applyPointer(last.screen, toWorld(this.camera, last.screen), mods);
      } else if (last) {
        this.lastPointer = {
          screen: last.screen,
          mods: { ...last.mods, alt: e.key === "Alt" ? down : last.mods.alt },
        };
        this.updateCursor(null);
      }
      return;
    }
    if (!down) return;
    if (this.polygon && (e.key === "Enter" || e.key === "Escape")) {
      e.preventDefault();
      e.stopPropagation();
      this.endPolygon(e.key === "Enter");
      return;
    }
    if (this.pen) {
      if (e.key === "Enter" || e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.endPen(true);
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        e.stopPropagation();
        this.pen = this.pen.length > 1 ? this.pen.slice(0, -1) : null;
        this.pushOverlay();
        return;
      }
    }
    if (this.pointEdit && this.gesture.kind === "none") {
      if (e.key === "Escape" || (e.key === "Enter" && !e.ctrlKey && !e.metaKey)) {
        e.preventDefault();
        e.stopPropagation();
        this.finishPointEdit();
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && this.pointEdit.selected.size > 0) {
        e.preventDefault();
        e.stopPropagation();
        this.deleteSelectedPoints();
        return;
      }
    }
    if (this.rig.active && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      this.rig.cancel();
      this.updateCursor(null);
      return;
    }
    if (
      !e.ctrlKey &&
      !e.metaKey &&
      this.gesture.kind === "none" &&
      (e.target === document.body || (e.target instanceof Node && this.host.contains(e.target))) &&
      this.rig.keyDown(e)
    ) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape" && this.gesture.kind !== "none") {
      e.preventDefault();
      e.stopPropagation();
      this.cancelGesture();
      return;
    }
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const arrow = arrows[e.key];
    if (
      arrow &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      this.selected.length > 0 &&
      this.tool() === "select"
    ) {
      // Only when the canvas (not a panel list) has the keyboard.
      if (!(e.target instanceof Node) || (e.target !== document.body && !this.host.contains(e.target)))
        return;
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      nudgeSelection(arrow[0] * step, arrow[1] * step);
      return;
    }
    if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && this.selected.length === 1) {
      const id = this.selected[0] as NodeId;
      const node = this.resolved?.byId.get(id)?.node;
      if (node?.type === "text") {
        e.preventDefault();
        this.editText(id);
      } else if (node?.type === "group") {
        e.preventDefault();
        useCanvasSession.setState({ scope: id });
        useStudio.getState().select(node.children.slice(-1));
      } else if (node?.type === "character") {
        e.preventDefault();
        editPlacedCharacter(id, null);
      } else if (node && isPointEditable(node)) {
        e.preventDefault();
        this.editPoints(id);
      }
    }
  }

  private onContextMenu(e: MouseEvent): void {
    e.preventDefault();
    const resolved = this.resolved;
    const ctx = this.spaceContext();
    if (!resolved || !ctx) return;
    const world = toWorld(this.camera, this.screenPoint(e));
    const hit = hitTest(resolved, world, HIT_TOLERANCE / this.camera.zoom);
    if (hit) {
      const target = selectionTarget(resolved, hit.node.id, useCanvasSession.getState().scope);
      if (!this.selected.includes(target.id)) {
        useCanvasSession.setState({ scope: target.scope });
        useStudio.getState().select([target.id]);
      }
      const ids = useStudio.getState().selectedNodeIds;
      const groups = ids.filter((id) => ctx.space.nodes[id]?.type === "group");
      const anyLocked = ids.some((id) => resolved.byId.get(id)?.locked);
      const single = ids.length === 1 ? ctx.space.nodes[ids[0] as NodeId] : undefined;
      const convertible = ids.some((id) => {
        const t = ctx.space.nodes[id]?.type;
        return t === "rect" || t === "ellipse" || t === "polygon";
      });
      openMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          { label: "Cut", shortcut: "Ctrl+X", disabled: anyLocked, onSelect: cutSelection },
          { label: "Copy", shortcut: "Ctrl+C", onSelect: copySelection },
          {
            label: "Paste",
            shortcut: "Ctrl+V",
            disabled: !canPaste(),
            onSelect: () => {
              pasteClipboard();
            },
          },
          { label: "Duplicate", shortcut: "Ctrl+D", onSelect: duplicateSelection },
          { kind: "separator" },
          {
            label: "Group",
            shortcut: "Ctrl+G",
            disabled: !canGroup(ctx.space, ids),
            onSelect: groupSelection,
          },
          {
            label: "Ungroup",
            shortcut: "Ctrl+Shift+G",
            disabled: groups.length === 0,
            onSelect: ungroupSelection,
          },
          ...(ctx.scene
            ? [
                {
                  label: "Make character…",
                  disabled: !canMakeCharacter(),
                  onSelect: makeCharacterFromSelection,
                },
              ]
            : []),
          ...(single?.type === "character"
            ? [
                {
                  label: "Edit character",
                  shortcut: "Enter",
                  onSelect: () => {
                    editPlacedCharacter(single.id, null);
                  },
                },
                { label: "Break apart character", onSelect: detachSelectedCharacter },
              ]
            : []),
          ...(single && isPointEditable(single)
            ? [
                {
                  label: "Edit points",
                  shortcut: "Enter",
                  disabled: anyLocked,
                  onSelect: () => {
                    this.editPoints(single.id);
                  },
                },
              ]
            : []),
          ...(convertible
            ? [{ label: "Convert to path", disabled: anyLocked, onSelect: convertToPaths }]
            : []),
          ...(single?.type === "svg"
            ? [
                {
                  label: "Convert to editable shapes",
                  disabled: anyLocked,
                  onSelect: () => {
                    void convertSvgToShapes(single.id);
                  },
                },
              ]
            : []),
          { kind: "separator" },
          {
            label: "Bring to front",
            shortcut: "Ctrl+Shift+]",
            onSelect: () => {
              arrangeSelection("front");
            },
          },
          {
            label: "Bring forward",
            shortcut: "Ctrl+]",
            onSelect: () => {
              arrangeSelection("forward");
            },
          },
          {
            label: "Send backward",
            shortcut: "Ctrl+[",
            onSelect: () => {
              arrangeSelection("backward");
            },
          },
          {
            label: "Send to back",
            shortcut: "Ctrl+Shift+[",
            onSelect: () => {
              arrangeSelection("back");
            },
          },
          { kind: "separator" },
          {
            label: "Delete",
            shortcut: "Del",
            danger: true,
            disabled: anyLocked,
            onSelect: deleteSelectedObjects,
          },
        ],
      });
      return;
    }
    openMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: "Paste here",
          disabled: !canPaste(),
          onSelect: () => {
            pasteClipboard(world);
          },
        },
        { label: "Select all", shortcut: "Ctrl+A", onSelect: selectAll },
        ...(this.editingCharacter()
          ? [{ label: "Done editing character", onSelect: finishCharacterEditing }]
          : []),
        { kind: "separator" },
        {
          label: "Zoom to fit",
          shortcut: "Shift+1",
          onSelect: () => {
            this.fit();
          },
        },
        {
          label: "Zoom to 100%",
          shortcut: "Shift+0",
          onSelect: () => {
            this.zoomTo(1);
          },
        },
      ],
    });
  }
}
