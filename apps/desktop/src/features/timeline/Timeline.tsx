import {
  EASING_LABEL,
  bonesInOrder,
  keyframeAt,
  keyframeFrames,
  type AnimatableProperty,
  type BoneId,
  type Character,
  type ClipPlacement,
  type Easing,
  type NodeId,
  type PlacementId,
  type PropertyTrack,
} from "@toonix/core";
import {
  Bone as BoneIcon,
  ChevronDown,
  ChevronRight,
  Circle,
  Diamond,
  Film,
  Layers2,
  Maximize2,
  Pause,
  PanelBottomClose,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  StepBack,
  StepForward,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useShortcut } from "../../app/shortcuts";
import { formatTimecode } from "../../app/time";
import { useLayout } from "../../stores/layout";
import { requireEditor, useDocument } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { IconButton } from "../../ui/Button";
import { openMenu, toast, type MenuItem } from "../../ui/overlays";
import { useRig } from "../rig/rigState";
import { flattenLayers } from "../studio/LayersPanel";
import { AudioLanes, audioRowHeights } from "../audio/AudioLanes";
import { CurveDialog } from "./CurveDialog";
import "./timeline.css";
import {
  propertiesOf,
  propertyLabel,
  setPlayhead,
  targetLocked,
  targetOf,
  useTimelineContext,
  valueAtPlayhead,
  type TargetRef,
  type TimelineContext,
} from "./context";
import {
  deleteSelectedKeys,
  duplicateKeysAtPlayhead,
  jumpToKeyframe,
  keySelection,
  liveSelectedKeys,
  setKeysEasing,
  shiftKeys,
  stopAnimating,
  toggleKeyframe,
} from "./keyframeActions";
import { pause, togglePlay } from "./playback";
import { INSET_END, INSET_START, rulerTicks } from "./ruler";
import {
  HEAD_WIDTH,
  MAX_PX_PER_FRAME,
  MIN_PX_PER_FRAME,
  ROW_HEIGHT,
  keyOf,
  useTimelineSession,
  useTimelineView,
  type KeyRef,
  type RowSize,
} from "./timelineState";

const RULER_HEIGHT = 26;
const FRAME_RATES = [12, 15, 24, 25, 30, 48, 50, 60];
const EASINGS: Easing["kind"][] = ["linear", "easeIn", "easeOut", "easeInOut", "step"];

interface TargetRow {
  kind: "target";
  key: string;
  ref: TargetRef;
  label: string;
  isBone: boolean;
  depth: number;
  tracks: Partial<Record<AnimatableProperty, PropertyTrack>>;
  locked: boolean;
}
interface PropertyRow {
  kind: "property";
  key: string;
  parent: TargetRow;
  depth: number;
  property: AnimatableProperty;
  track: PropertyTrack | undefined;
}
/** The clips playing on a placed character, as bars. */
interface ClipsRow {
  kind: "clips";
  key: string;
  nodeId: NodeId;
  name: string;
  depth: number;
  character: Character;
  placements: readonly ClipPlacement[];
  locked: boolean;
}
type Row = TargetRow | PropertyRow | ClipsRow;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Keeps pointer events coming during a drag; synthetic events have no active pointer to capture. */
function capture(e: ReactPointerEvent): void {
  try {
    e.currentTarget.setPointerCapture(e.pointerId);
  } catch {
    // Not a live pointer (keyboard-synthesised or test event): the drag still works inside the element.
  }
}

function formatValue(property: AnimatableProperty, value: number): string {
  if (property === "opacity" || property === "scaleX" || property === "scaleY")
    return `${String(Math.round(value * 1000) / 10)}%`;
  if (property === "rotation") return `${String(Math.round(value * 10) / 10)}°`;
  return String(Math.round(value * 10) / 10);
}

/** Tracks of one target in a context, by property. */
function tracksFor(ctx: TimelineContext, ref: TargetRef): Partial<Record<AnimatableProperty, PropertyTrack>> {
  const target = targetOf(ctx, ref);
  const out: Partial<Record<AnimatableProperty, PropertyTrack>> = {};
  if (!target) return out;
  for (const track of Object.values(ctx.tracks)) {
    const t = track.target;
    const same =
      t.kind === target.kind &&
      (t.kind === "node"
        ? target.kind === "node" && t.nodeId === target.nodeId
        : t.kind === "bone"
          ? target.kind === "bone" && t.boneId === target.boneId
          : t.kind === "instanceBone"
            ? target.kind === "instanceBone" && t.nodeId === target.nodeId && t.boneId === target.boneId
            : false);
    if (same) out[track.property] = track;
  }
  return out;
}

function boneDepths(character: Character): Map<BoneId, number> {
  const depth = new Map<BoneId, number>();
  for (const bone of bonesInOrder(character.bones)) {
    depth.set(bone.id, bone.parentId ? (depth.get(bone.parentId) ?? 0) + 1 : 0);
  }
  return depth;
}

type Gesture =
  | { kind: "none" }
  | { kind: "scrub" }
  | {
      kind: "keys";
      startX: number;
      copy: boolean;
      moved: boolean;
      delta: number;
      collapseTo: string[] | null;
    }
  | { kind: "marquee"; x0: number; y0: number; row: string | null; additive: boolean; moved: boolean }
  | { kind: "head"; startX: number; startWidth: number }
  | {
      kind: "clip";
      nodeId: NodeId;
      placement: ClipPlacement;
      edge: "move" | "end";
      startX: number;
      moved: boolean;
      delta: number;
    };

/**
 * The animation timeline: transport, ruler and playhead, and tracks for whatever is being animated:
 * the scene's objects (with the clips and bones of placed characters), or the bones and parts of the
 * character clip open in Animate mode. Keyframes can be selected, moved, copied (Alt-drag), eased and
 * deleted; clip bars can be moved and stretched. Every edit is a command, so it can be undone.
 */
export function Timeline() {
  const ctx = useTimelineContext();
  const editingCharacter = useStudio((s) => s.editingCharacterId !== null);
  const rigMode = useRig((s) => s.mode);
  const selectedNodes = useStudio((s) => s.selectedNodeIds);
  const selectedBone = useRig((s) => s.selectedBone);
  const fps = useDocument((d) => d.settings.fps);
  const view = useTimelineView();
  const playing = useTimelineSession((s) => s.playing);
  const selectedKeys = useTimelineSession((s) => s.selectedKeys);
  const expanded = useTimelineSession((s) => s.expanded);
  const toggleLayout = useLayout((s) => s.toggle);
  const scroll = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture>({ kind: "none" });
  const pendingScroll = useRef<number | null>(null);
  const [viewport, setViewport] = useState({ width: 0, left: 0 });
  const [drag, setDrag] = useState<{ delta: number; copy: boolean } | null>(null);
  const [clipDrag, setClipDrag] = useState<{ id: PlacementId; start: number; duration: number } | null>(null);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [curveFor, setCurveFor] = useState<KeyRef[] | null>(null);

  const hasTracks = ctx !== null;
  const frame = ctx?.frame ?? 0;
  const duration = ctx?.duration ?? 1;
  const last = duration - 1;
  const laneViewport = Math.max(0, viewport.width - view.headWidth);
  const fitPpf =
    laneViewport > 0
      ? clamp((laneViewport - INSET_START - INSET_END) / duration, MIN_PX_PER_FRAME, MAX_PX_PER_FRAME)
      : 0;
  const ppf = view.pxPerFrame ?? fitPpf;
  const laneWidth = Math.max(laneViewport, INSET_START + duration * ppf + INSET_END);
  const rowHeight = ROW_HEIGHT[view.rowSize];
  const audioTrackCount = useDocument((d) =>
    ctx?.kind === "scene" ? (d.scenes[ctx.sceneId]?.audioTrackOrder.length ?? 0) : 0,
  );
  const xOf = (f: number) => INSET_START + f * ppf;

  const rows = useMemo<Row[]>(() => {
    if (!ctx) return [];
    const out: Row[] = [];
    const pushTarget = (row: TargetRow) => {
      out.push(row);
      if (!expanded.has(row.key)) return;
      for (const property of propertiesOf(row.ref)) {
        out.push({
          kind: "property",
          key: `${row.key}:${property}`,
          parent: row,
          depth: row.depth + 1,
          property,
          track: row.tracks[property],
        });
      }
    };
    const pushBones = (character: Character, depth: number, owner: NodeId | null, locked: boolean) => {
      const depths = boneDepths(character);
      for (const bone of bonesInOrder(character.bones)) {
        const ref: TargetRef = owner ? { nodeId: owner, boneId: bone.id } : { boneId: bone.id };
        pushTarget({
          kind: "target",
          key: owner ? `${owner}/${bone.id}` : bone.id,
          ref,
          label: bone.name,
          isBone: true,
          depth: depth + (depths.get(bone.id) ?? 0),
          tracks: tracksFor(ctx, ref),
          locked,
        });
      }
    };
    if (ctx.kind === "clip") {
      pushBones(ctx.character, 0, null, false);
      for (const { node, depth } of flattenLayers(ctx.character)) {
        const ref = { nodeId: node.id };
        pushTarget({
          kind: "target",
          key: node.id,
          ref,
          label: node.name,
          isBone: false,
          depth,
          tracks: tracksFor(ctx, ref),
          locked: node.locked,
        });
      }
      return out;
    }
    for (const { node, depth } of flattenLayers(ctx.scene)) {
      const ref = { nodeId: node.id };
      pushTarget({
        kind: "target",
        key: node.id,
        ref,
        label: node.name,
        isBone: false,
        depth,
        tracks: tracksFor(ctx, ref),
        locked: node.locked,
      });
      if (node.type !== "character") continue;
      const character = ctx.characters[node.characterId];
      if (!character) continue;
      if (Object.keys(character.clips).length > 0 || node.clips.length > 0) {
        out.push({
          kind: "clips",
          key: `${node.id}:clips`,
          nodeId: node.id,
          name: node.name,
          depth: depth + 1,
          character,
          placements: node.clips,
          locked: node.locked,
        });
      }
      if (expanded.has(node.id)) pushBones(character, depth + 1, node.id, node.locked);
    }
    return out;
  }, [ctx, expanded]);

  // Size of the scroll area, for fit-to-width zoom.
  useEffect(() => {
    const el = scroll.current;
    if (!el) return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setViewport((v) => ({ ...v, width: entry.contentRect.width }));
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
    // The scroll area only exists while there is something to animate: attach again when it appears.
  }, [hasTracks]);

  // Ctrl+wheel zooms around the cursor (a native listener, so the page zoom can be prevented).
  const zoomState = useRef({ ppf, headWidth: view.headWidth });
  useEffect(() => {
    zoomState.current = { ppf, headWidth: view.headWidth };
  });
  useEffect(() => {
    const el = scroll.current;
    if (!el) return undefined;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const { ppf: current, headWidth } = zoomState.current;
      if (current <= 0) return;
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left - headWidth + el.scrollLeft;
      const f = (x - INSET_START) / current;
      const next = clamp(current * (e.deltaY < 0 ? 1.25 : 0.8), MIN_PX_PER_FRAME, MAX_PX_PER_FRAME);
      pendingScroll.current = el.scrollLeft + f * (next - current);
      useTimelineView.getState().set({ pxPerFrame: next });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
    };
  }, [hasTracks]);
  useLayoutEffect(() => {
    if (pendingScroll.current !== null && scroll.current) {
      scroll.current.scrollLeft = Math.max(0, pendingScroll.current);
      pendingScroll.current = null;
    }
  });

  // Keep the playhead in view while playing.
  useEffect(() => {
    const el = scroll.current;
    if (!playing || !el || ppf <= 0) return;
    const x = xOf(frame);
    const visible = el.clientWidth - view.headWidth;
    if (x < el.scrollLeft || x > el.scrollLeft + visible - 20) el.scrollLeft = Math.max(0, x - 20);
  });

  // Drop selected keyframes that no longer exist (deleted, undone, or another clip opened).
  useEffect(() => {
    if (!ctx) return;
    const live = liveSelectedKeys(ctx).map(keyOf);
    if (live.length !== selectedKeys.size) useTimelineSession.getState().selectKeys(live);
  }, [ctx, selectedKeys]);

  const zoomBy = (factor: number) => {
    useTimelineView.getState().set({ pxPerFrame: clamp(ppf * factor, MIN_PX_PER_FRAME, MAX_PX_PER_FRAME) });
  };
  const frameAt = (clientX: number) => {
    const rect = ruler.current?.getBoundingClientRect();
    if (!rect || ppf <= 0) return frame;
    return clamp(Math.round((clientX - rect.left - INSET_START) / ppf), 0, last);
  };
  const setFrame = (f: number) => {
    setPlayhead(f, ctx);
  };
  const hasSelection = selectedNodes.length > 0 || selectedBone !== null;

  useShortcut("timeline.play", ctx ? togglePlay : null);
  useShortcut(
    "timeline.prevKey",
    ctx
      ? () => {
          jumpToKeyframe(-1);
        }
      : null,
  );
  useShortcut(
    "timeline.nextKey",
    ctx
      ? () => {
          jumpToKeyframe(1);
        }
      : null,
  );
  useShortcut(
    "timeline.addKey",
    ctx && hasSelection
      ? () => {
          keySelection();
        }
      : null,
  );

  // ------------------------------------------------------------------ selection

  const rowSelected = (row: Row): boolean => {
    if (row.kind !== "target") return false;
    if (row.isBone) return selectedBone === row.key;
    return row.ref.nodeId !== undefined && selectedNodes.includes(row.ref.nodeId) && selectedBone === null;
  };

  const selectRow = (row: Row) => {
    const studio = useStudio.getState();
    const rig = useRig.getState();
    if (row.kind === "clips") {
      rig.selectBone(null);
      studio.select([row.nodeId]);
      return;
    }
    const target = row.kind === "property" ? row.parent : row;
    if (target.isBone) {
      studio.select(ctx?.kind === "scene" && target.ref.nodeId ? [target.ref.nodeId] : []);
      rig.selectBone(target.key);
    } else if (target.ref.nodeId) {
      rig.selectBone(null);
      studio.select([target.ref.nodeId]);
    }
  };

  // ------------------------------------------------------------------ pointer: ruler, keys, clips, marquee

  const onRulerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !ctx) return;
    pause();
    capture(e);
    gesture.current = { kind: "scrub" };
    setFrame(frameAt(e.clientX));
  };

  const placementOf = (nodeId: NodeId, id: PlacementId) => {
    if (ctx?.kind !== "scene") return undefined;
    const node = ctx.scene.nodes[nodeId];
    return node?.type === "character" ? node.clips.find((p) => p.id === id) : undefined;
  };

  const onLanesDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !ctx) return;
    const target = e.target as HTMLElement;
    const clipEl = target.closest<HTMLElement>("[data-placement]");
    const keyEl = target.closest<HTMLElement>("[data-keys]");
    const laneEl = target.closest<HTMLElement>("[data-lane]");
    if (!clipEl && !keyEl && !laneEl) return;
    scroll.current?.focus({ preventScroll: true });
    capture(e);
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    if (clipEl) {
      const nodeId = clipEl.dataset.node as NodeId;
      const placement = placementOf(nodeId, clipEl.dataset.placement as PlacementId);
      if (!placement) return;
      useRig.getState().selectBone(null);
      useStudio.getState().select([nodeId]);
      gesture.current = {
        kind: "clip",
        nodeId,
        placement,
        edge: target.closest("[data-edge]") ? "end" : "move",
        startX: e.clientX,
        moved: false,
        delta: 0,
      };
      return;
    }
    if (keyEl) {
      const keys = (keyEl.dataset.keys ?? "").split(" ").filter(Boolean);
      const current = useTimelineSession.getState().selectedKeys;
      const allSelected = keys.every((k) => current.has(k));
      let next: Set<string>;
      if (additive) {
        next = new Set(current);
        if (allSelected && (e.ctrlKey || e.metaKey)) for (const k of keys) next.delete(k);
        else for (const k of keys) next.add(k);
      } else {
        next = allSelected ? new Set(current) : new Set(keys);
      }
      useTimelineSession.getState().selectKeys(next);
      gesture.current = {
        kind: "keys",
        startX: e.clientX,
        copy: e.altKey,
        moved: false,
        delta: 0,
        collapseTo: !additive && allSelected ? keys : null,
      };
      return;
    }
    gesture.current = {
      kind: "marquee",
      x0: e.clientX,
      y0: e.clientY,
      row: laneEl?.dataset.lane ?? null,
      additive,
      moved: false,
    };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (g.kind === "scrub") setFrame(frameAt(e.clientX));
    else if (g.kind === "head") {
      const width = clamp(g.startWidth + e.clientX - g.startX, HEAD_WIDTH.min, HEAD_WIDTH.max);
      useTimelineView.getState().set({ headWidth: width });
    } else if (g.kind === "keys" && ppf > 0) {
      if (Math.abs(e.clientX - g.startX) > 3) g.moved = true;
      if (g.moved) {
        g.delta = Math.round((e.clientX - g.startX) / ppf);
        setDrag({ delta: g.delta, copy: g.copy });
      }
    } else if (g.kind === "clip" && ppf > 0) {
      if (Math.abs(e.clientX - g.startX) > 3) g.moved = true;
      if (!g.moved) return;
      g.delta = Math.round((e.clientX - g.startX) / ppf);
      const p = g.placement;
      setClipDrag(
        g.edge === "move"
          ? { id: p.id, start: Math.max(0, p.startFrame + g.delta), duration: p.durationFrames }
          : { id: p.id, start: p.startFrame, duration: Math.max(1, p.durationFrames + g.delta) },
      );
    } else if (g.kind === "marquee") {
      if (Math.hypot(e.clientX - g.x0, e.clientY - g.y0) > 4) g.moved = true;
      if (g.moved) {
        const box = scroll.current?.getBoundingClientRect();
        if (!box) return;
        setMarquee({
          x: Math.min(g.x0, e.clientX) - box.left + (scroll.current?.scrollLeft ?? 0),
          y: Math.min(g.y0, e.clientY) - box.top + (scroll.current?.scrollTop ?? 0),
          w: Math.abs(e.clientX - g.x0),
          h: Math.abs(e.clientY - g.y0),
        });
      }
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    gesture.current = { kind: "none" };
    if (g.kind === "keys") {
      const delta = g.delta;
      setDrag(null);
      if (g.moved && delta !== 0 && ctx) shiftKeys(liveSelectedKeys(ctx), delta, g.copy);
      else if (!g.moved && g.collapseTo) useTimelineSession.getState().selectKeys(g.collapseTo);
    } else if (g.kind === "clip") {
      setClipDrag(null);
      if (!g.moved || g.delta === 0 || ctx?.kind !== "scene") return;
      const p = g.placement;
      const change =
        g.edge === "move"
          ? { startFrame: Math.max(0, p.startFrame + g.delta) }
          : { durationFrames: Math.max(1, p.durationFrames + g.delta) };
      const result = requireEditor().execute("clip.updatePlacement", {
        sceneId: ctx.sceneId,
        nodeId: g.nodeId,
        placementId: p.id,
        ...change,
      });
      if (!result.ok) toast("error", result.error.message);
    } else if (g.kind === "marquee") {
      setMarquee(null);
      if (g.moved) {
        const left = Math.min(g.x0, e.clientX);
        const right = Math.max(g.x0, e.clientX);
        const top = Math.min(g.y0, e.clientY);
        const bottom = Math.max(g.y0, e.clientY);
        const picked = new Set(g.additive ? useTimelineSession.getState().selectedKeys : []);
        for (const el of scroll.current?.querySelectorAll<HTMLElement>("[data-keys]") ?? []) {
          const r = el.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          if (cx >= left && cx <= right && cy >= top && cy <= bottom) {
            for (const k of (el.dataset.keys ?? "").split(" ").filter(Boolean)) picked.add(k);
          }
        }
        useTimelineSession.getState().selectKeys(picked);
      } else {
        if (!g.additive) useTimelineSession.getState().selectKeys([]);
        pause();
        setFrame(frameAt(e.clientX));
        const row = g.row ? rows.find((r) => r.key === g.row) : undefined;
        if (row) selectRow(row);
      }
    }
  };

  // ------------------------------------------------------------------ keyboard and menus

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!ctx) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      if (liveSelectedKeys(ctx).length > 0) {
        e.preventDefault();
        e.stopPropagation();
        deleteSelectedKeys();
      }
    } else if (e.key === " " && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      togglePlay();
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      const step = (e.shiftKey ? fps : 1) * (e.key === "ArrowLeft" ? -1 : 1);
      setFrame(frame + step);
    } else if (e.key === "Escape" && selectedKeys.size > 0) {
      e.preventDefault();
      e.stopPropagation();
      useTimelineSession.getState().selectKeys([]);
    }
  };

  const keyMenu = (x: number, y: number, keys: string[]) => {
    if (!ctx) return;
    const current = useTimelineSession.getState().selectedKeys;
    if (!keys.every((k) => current.has(k))) useTimelineSession.getState().selectKeys(keys);
    const refs = liveSelectedKeys(ctx);
    const easings = new Set(
      refs.map((r) => ctx.tracks[r.trackId]?.keyframes.find((k) => k.id === r.keyframeId)?.easing.kind),
    );
    const only = easings.size === 1 ? [...easings][0] : undefined;
    const items: MenuItem[] = EASINGS.map((kind) => ({
      label: EASING_LABEL[kind],
      checked: only === kind,
      onSelect: () => {
        setKeysEasing(refs, { kind } as Easing);
      },
    }));
    items.push(
      {
        label: "Custom curve…",
        checked: only === "cubicBezier",
        onSelect: () => {
          setCurveFor(refs);
        },
      },
      { kind: "separator" },
      { label: "Duplicate at playhead", onSelect: duplicateKeysAtPlayhead },
      {
        label: refs.length === 1 ? "Delete keyframe" : `Delete ${String(refs.length)} keyframes`,
        shortcut: "Delete",
        danger: true,
        onSelect: deleteSelectedKeys,
      },
    );
    openMenu({ x, y, items });
  };

  const rowMenu = (x: number, y: number, row: TargetRow | PropertyRow) => {
    const target = row.kind === "property" ? row.parent : row;
    const items: MenuItem[] = [
      {
        label: "Add keyframe at playhead",
        disabled: target.locked,
        onSelect: () => {
          if (row.kind === "property") {
            if (!row.track || !keyframeAt(row.track, frame)) toggleKeyframe(target.ref, row.property);
          } else {
            selectRow(row);
            keySelection();
          }
        },
      },
    ];
    if (row.kind === "property" && row.track) {
      const track = row.track;
      items.push({
        label: `Stop animating ${propertyLabel(target.ref, row.property)}`,
        disabled: target.locked,
        onSelect: () => {
          stopAnimating(track);
        },
      });
    }
    openMenu({ x, y, items });
  };

  const clipsMenu = (
    x: number,
    y: number,
    row: ClipsRow,
    placementId: PlacementId | null,
    atFrame: number,
  ) => {
    if (ctx?.kind !== "scene") return;
    const sceneId = ctx.sceneId;
    const run = (name: string, payload: Record<string, unknown>) => {
      const result = requireEditor().execute(name as "clip.updatePlacement", payload as never);
      if (!result.ok) toast("error", result.error.message);
    };
    const placement = placementId ? row.placements.find((p) => p.id === placementId) : undefined;
    if (placement) {
      const set = (change: Record<string, number>) => {
        run("clip.updatePlacement", { sceneId, nodeId: row.nodeId, placementId: placement.id, ...change });
      };
      openMenu({
        x,
        y,
        items: [
          ...[0, 4, 8, 12].map((b) => ({
            label: b === 0 ? "No blend-in" : `Blend in over ${String(b)} frames`,
            checked: placement.blendFrames === b,
            disabled: row.locked,
            onSelect: () => {
              set({ blendFrames: b });
            },
          })),
          { kind: "separator" as const },
          ...[0.5, 1, 1.5, 2].map((speed) => ({
            label: `Speed ${String(speed)}×`,
            checked: placement.speed === speed,
            disabled: row.locked,
            onSelect: () => {
              set({ speed });
            },
          })),
          { kind: "separator" as const },
          {
            label: "Remove from scene",
            danger: true,
            disabled: row.locked,
            onSelect: () => {
              run("clip.removePlacement", { sceneId, nodeId: row.nodeId, placementIds: [placement.id] });
            },
          },
        ],
      });
      return;
    }
    const clips = Object.values(row.character.clips);
    openMenu({
      x,
      y,
      items:
        clips.length === 0
          ? [{ label: "This character has no clips yet", disabled: true, onSelect: () => undefined }]
          : clips.map((clip) => ({
              label: `Play ${clip.name} from frame ${String(atFrame)}`,
              disabled: row.locked,
              onSelect: () => {
                run("clip.place", { sceneId, nodeId: row.nodeId, clipId: clip.id, startFrame: atFrame });
              },
            })),
    });
  };

  const curveInitial = (() => {
    const first = curveFor?.[0];
    return first
      ? ctx?.tracks[first.trackId]?.keyframes.find((k) => k.id === first.keyframeId)?.easing
      : undefined;
  })();

  // ------------------------------------------------------------------ rendering helpers

  const shownFrame = (key: string, f: number) =>
    drag && !drag.copy && selectedKeys.has(key) ? f + drag.delta : f;

  const propertyDiamonds = (row: PropertyRow) => {
    const track = row.track;
    if (!track) return null;
    const out = [];
    const keys = track.keyframes;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!k) continue;
      const id = keyOf({ trackId: track.id, keyframeId: k.id });
      const next = keys[i + 1];
      if (next) {
        const a = xOf(shownFrame(id, k.frame));
        const b = xOf(shownFrame(keyOf({ trackId: track.id, keyframeId: next.id }), next.frame));
        out.push(
          <span
            key={`seg-${k.id}`}
            className={`tl-seg${k.easing.kind === "step" ? " is-step" : ""}`}
            style={{ left: Math.min(a, b), width: Math.abs(b - a) }}
          />,
        );
      }
    }
    for (const k of keys) {
      const id = keyOf({ trackId: track.id, keyframeId: k.id });
      const selected = selectedKeys.has(id);
      const f = shownFrame(id, k.frame);
      out.push(
        <span
          key={k.id}
          role="button"
          tabIndex={-1}
          aria-label={`${propertyLabel(row.parent.ref, row.property)} keyframe at frame ${String(k.frame)}`}
          aria-pressed={selected}
          className={`tl-key tl-key--${k.easing.kind}${selected ? " is-selected" : ""}`}
          data-keys={id}
          data-frame={k.frame}
          style={{ left: xOf(f) }}
        />,
      );
      if (drag?.copy && selected) {
        out.push(
          <span
            key={`${k.id}-copy`}
            className="tl-key is-ghost"
            style={{ left: xOf(k.frame + drag.delta) }}
          />,
        );
      }
    }
    return out;
  };

  const summaryDiamonds = (row: TargetRow) => {
    const tracks = Object.values(row.tracks);
    if (tracks.length === 0) return null;
    return keyframeFrames(tracks).map((f) => {
      const keys = tracks.flatMap((t) =>
        t.keyframes.filter((k) => k.frame === f).map((k) => keyOf({ trackId: t.id, keyframeId: k.id })),
      );
      const selected = keys.every((k) => selectedKeys.has(k));
      const shown = keys[0] ? shownFrame(keys[0], f) : f;
      return (
        <span
          key={f}
          role="button"
          tabIndex={-1}
          aria-label={`${row.label} keyframes at frame ${String(f)}`}
          aria-pressed={selected}
          className={`tl-key tl-key--summary${row.isBone ? " tl-key--bone" : ""}${selected ? " is-selected" : ""}`}
          data-keys={keys.join(" ")}
          data-frame={f}
          style={{ left: xOf(shown) }}
        />
      );
    });
  };

  const clipBars = (row: ClipsRow) =>
    row.placements.map((p) => {
      const clip = row.character.clips[p.clipId];
      const live = clipDrag?.id === p.id ? clipDrag : null;
      const start = live?.start ?? p.startFrame;
      const length = live?.duration ?? p.durationFrames;
      const name = clip?.name ?? "Missing clip";
      return (
        <div
          key={p.id}
          role="button"
          tabIndex={-1}
          className={`tl-clipbar${row.locked ? " is-locked" : ""}`}
          aria-label={`${name} clip on ${row.name}, frames ${String(start)} to ${String(start + length - 1)}`}
          data-placement={p.id}
          data-node={row.nodeId}
          style={{ left: xOf(start), width: Math.max(4, length * ppf) }}
          title={`${name} · ${String(length)} frames${p.speed !== 1 ? ` · ${String(p.speed)}×` : ""}${p.blendFrames > 0 ? ` · blends in over ${String(p.blendFrames)}` : ""}`}
        >
          {p.blendFrames > 0 && <span className="tl-clipbar-blend" style={{ width: p.blendFrames * ppf }} />}
          <span className="tl-clipbar-label">
            {clip?.loop && <Repeat className="tl-clipbar-loop" aria-hidden />}
            {name}
          </span>
          <span className="tl-clipbar-end" data-edge="end" aria-hidden />
        </div>
      );
    });

  const head = (row: Row) => {
    const isSelected = rowSelected(row);
    if (row.kind === "clips") {
      return (
        <div
          key={`h-${row.key}`}
          className="tl-head tl-head--clips"
          style={{ paddingLeft: 6 + row.depth * 12 }}
        >
          <Film className="tx-icon tl-row-icon" aria-hidden />
          <span className="tl-prop-label">Clips</span>
          <span className="tl-prop-value">
            {row.placements.length === 0 ? "right-click to add" : String(row.placements.length)}
          </span>
        </div>
      );
    }
    if (row.kind === "target") {
      const open = expanded.has(row.key);
      const animated = Object.keys(row.tracks).length > 0;
      return (
        <div
          key={`h-${row.key}`}
          className={`tl-head${isSelected ? " is-selected" : ""}${row.isBone ? " tl-head--bone" : ""}`}
          style={{ paddingLeft: 6 + row.depth * 12 }}
          onContextMenu={(e) => {
            e.preventDefault();
            rowMenu(e.clientX, e.clientY, row);
          }}
        >
          <button
            type="button"
            className="tl-disclosure"
            aria-label={`${open ? "Hide" : "Show"} ${row.isBone ? "pose" : "properties"} of ${row.label}`}
            aria-expanded={open}
            onClick={() => {
              useTimelineSession.getState().toggleExpanded(row.key);
            }}
          >
            {open ? (
              <ChevronDown className="tx-icon" aria-hidden />
            ) : (
              <ChevronRight className="tx-icon" aria-hidden />
            )}
          </button>
          {row.isBone && <BoneIcon className="tx-icon tl-row-icon" aria-hidden />}
          <button
            type="button"
            className="tl-name"
            onClick={() => {
              selectRow(row);
            }}
          >
            {row.label}
          </button>
          {animated && <Diamond className="tl-animated tx-icon" aria-label="Animated" />}
        </div>
      );
    }
    const target = row.parent;
    const track = row.track;
    const onKey = track ? keyframeAt(track, frame) !== undefined : false;
    const label = propertyLabel(target.ref, row.property);
    const value = ctx ? valueAtPlayhead(ctx, target.ref, row.property) : 0;
    return (
      <div
        key={`h-${row.key}`}
        className="tl-head tl-head--property"
        style={{ paddingLeft: 6 + row.depth * 12 }}
        onContextMenu={(e) => {
          e.preventDefault();
          rowMenu(e.clientX, e.clientY, row);
        }}
      >
        <span className="tl-prop-label">{label}</span>
        <span className="tl-prop-value tabular">{formatValue(row.property, value)}</span>
        <button
          type="button"
          className={`tl-keytoggle${onKey ? " is-on" : track ? " is-animated" : ""}`}
          aria-label={`${onKey ? "Remove" : "Add"} ${label} keyframe for ${target.label}`}
          aria-pressed={onKey}
          disabled={ctx ? targetLocked(ctx, target.ref) : true}
          onClick={() => {
            toggleKeyframe(target.ref, row.property);
          }}
        >
          <Diamond className="tx-icon" aria-hidden />
        </button>
      </div>
    );
  };

  // ------------------------------------------------------------------ layout

  // Audio rows (scenes only) sit under the animation rows; an empty animation list keeps one row for
  // its hint.
  const audioHeights = ctx?.kind === "scene" ? audioRowHeights(audioTrackCount) : [];
  const animationRows = Math.max(1, rows.length);
  const gridStyle: CSSProperties = {
    gridTemplateColumns: `${String(view.headWidth)}px ${String(laneWidth)}px`,
    gridTemplateRows: [
      `${String(RULER_HEIGHT)}px`,
      `repeat(${String(animationRows)}, ${String(rowHeight)}px)`,
      ...audioHeights.map((h) => `${String(h)}px`),
    ].join(" "),
    gridAutoRows: `${String(rowHeight)}px`,
  };
  const tracksHeight = RULER_HEIGHT + animationRows * rowHeight + audioHeights.reduce((sum, h) => sum + h, 0);
  const playheadLeft = view.headWidth + xOf(frame);
  const title = ctx?.kind === "clip" ? `Clip: ${ctx.clip.name}` : "Timeline";

  return (
    <div className="timeline">
      <header className="panel-header timeline-toolbar">
        <h2 className="panel-title">{title}</h2>
        <div className="tl-transport" role="group" aria-label="Playback">
          <IconButton
            size="sm"
            icon={SkipBack}
            label="Go to first frame"
            shortcut="Home"
            disabled={!ctx}
            onClick={() => {
              setFrame(0);
            }}
          />
          <IconButton
            size="sm"
            icon={StepBack}
            label="Previous keyframe"
            shortcut="Shift+,"
            disabled={!ctx}
            onClick={() => {
              jumpToKeyframe(-1);
            }}
          />
          <IconButton
            size="sm"
            icon={playing ? Pause : Play}
            label={playing ? "Pause" : "Play"}
            shortcut="Shift+Space"
            disabled={!ctx}
            className="tl-play"
            onClick={togglePlay}
          />
          <IconButton
            size="sm"
            icon={StepForward}
            label="Next keyframe"
            shortcut="Shift+."
            disabled={!ctx}
            onClick={() => {
              jumpToKeyframe(1);
            }}
          />
          <IconButton
            size="sm"
            icon={SkipForward}
            label="Go to last frame"
            shortcut="End"
            disabled={!ctx}
            onClick={() => {
              setFrame(last);
            }}
          />
        </div>
        <span className="timeline-timecode tabular" aria-live="off">
          {formatTimecode(frame, fps)}
        </span>
        <FrameInput frame={frame} last={last} disabled={!ctx} onCommit={setFrame} />
        <IconButton
          size="sm"
          icon={Repeat}
          label="Loop playback"
          active={view.loop}
          onClick={() => {
            view.set({ loop: !view.loop });
          }}
        />
        <IconButton
          size="sm"
          icon={Circle}
          label="Auto-key: changes at the playhead add keyframes"
          active={view.autoKey}
          className={view.autoKey ? "tl-autokey is-on" : "tl-autokey"}
          onClick={() => {
            view.set({ autoKey: !view.autoKey });
          }}
        />
        <IconButton
          size="sm"
          icon={Layers2}
          label="Onion skin"
          active={view.onion}
          onClick={() => {
            view.set({ onion: !view.onion });
          }}
        />
        <IconButton
          size="sm"
          icon={Diamond}
          label="Add keyframes for the selection"
          shortcut="K"
          disabled={!ctx || !hasSelection}
          onClick={() => {
            keySelection();
          }}
        />
        <span className="panel-header-spacer" />
        <div className="tl-fps">
          <select
            className="tx-select tx-select--sm"
            aria-label="Frame rate"
            value={fps}
            onChange={(e) => {
              const next = Number(e.target.value);
              const result = requireEditor().execute("project.updateSettings", { fps: next });
              if (!result.ok) toast("error", result.error.message);
              else
                toast(
                  "success",
                  `Frame rate is now ${String(next)} fps`,
                  "Keyframes keep their timing in seconds.",
                );
            }}
          >
            {[...new Set([...FRAME_RATES, fps])]
              .sort((a, b) => a - b)
              .map((r) => (
                <option key={r} value={r}>
                  {r} fps
                </option>
              ))}
          </select>
        </div>
        <div className="tl-zoom" role="group" aria-label="Timeline zoom">
          <IconButton
            size="sm"
            icon={ZoomOut}
            label="Zoom out timeline"
            onClick={() => {
              zoomBy(0.8);
            }}
          />
          <IconButton
            size="sm"
            icon={Maximize2}
            label={ctx?.kind === "clip" ? "Fit clip in timeline" : "Fit scene in timeline"}
            active={view.pxPerFrame === null}
            onClick={() => {
              view.set({ pxPerFrame: null });
            }}
          />
          <IconButton
            size="sm"
            icon={ZoomIn}
            label="Zoom in timeline"
            onClick={() => {
              zoomBy(1.25);
            }}
          />
        </div>
        <IconButton
          size="sm"
          icon={SlidersHorizontal}
          label="Timeline options"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const sizes: [RowSize, string][] = [
              ["compact", "Compact rows"],
              ["normal", "Normal rows"],
              ["tall", "Tall rows"],
            ];
            openMenu({
              x: rect.left,
              y: rect.bottom,
              anchor: rect,
              items: [
                ...sizes.map(([size, label]) => ({
                  label,
                  checked: view.rowSize === size,
                  onSelect: () => {
                    view.set({ rowSize: size });
                  },
                })),
                { kind: "separator" as const },
                ...[1, 2, 4].map((step) => ({
                  label: `Onion skin every ${String(step)} frame${step === 1 ? "" : "s"}`,
                  checked: view.onionStep === step,
                  onSelect: () => {
                    view.set({ onionStep: step, onion: true });
                  },
                })),
              ],
            });
          }}
        />
        <IconButton
          size="sm"
          icon={PanelBottomClose}
          label="Hide timeline"
          shortcut="Mod+Shift+T"
          onClick={() => {
            toggleLayout("timeline");
          }}
        />
      </header>
      {!ctx ? (
        <p className="timeline-empty">
          {!editingCharacter
            ? "Open a scene to animate it."
            : rigMode === "animate"
              ? "Pick or create a clip in the bar above the canvas to animate this character."
              : "Switch to Animate in the bar above the canvas to make this character's clips (walk, wave, blink…). Click Done to get back to the scene's timeline."}
        </p>
      ) : (
        <div
          ref={scroll}
          className="tl-scroll"
          role="region"
          aria-label="Tracks"
          tabIndex={0}
          onKeyDown={onKeyDown}
          onScroll={(e) => {
            const left = e.currentTarget.scrollLeft;
            setViewport((v) => (v.left === left ? v : { ...v, left }));
          }}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            gesture.current = { kind: "none" };
            setDrag(null);
            setClipDrag(null);
            setMarquee(null);
          }}
        >
          <div className="tl-grid" style={gridStyle}>
            <div className="tl-corner">
              <span className="tl-corner-label">
                {ctx.duration} frames · {String(Math.round((ctx.duration / fps) * 10) / 10)}s
              </span>
              <div
                className="tl-head-splitter"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize track names"
                aria-valuenow={view.headWidth}
                aria-valuemin={HEAD_WIDTH.min}
                aria-valuemax={HEAD_WIDTH.max}
                tabIndex={0}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  capture(e);
                  gesture.current = { kind: "head", startX: e.clientX, startWidth: view.headWidth };
                }}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                  e.preventDefault();
                  e.stopPropagation();
                  const width = clamp(
                    view.headWidth + (e.key === "ArrowLeft" ? -16 : 16),
                    HEAD_WIDTH.min,
                    HEAD_WIDTH.max,
                  );
                  view.set({ headWidth: width });
                }}
              />
            </div>
            <div
              ref={ruler}
              className="tl-ruler"
              role="slider"
              aria-label="Playhead"
              aria-valuemin={0}
              aria-valuemax={last}
              aria-valuenow={frame}
              aria-valuetext={`Frame ${String(frame)}`}
              onPointerDown={onRulerDown}
            >
              {rulerTicks(duration, fps, ppf).map((tick) => (
                <div
                  key={tick.frame}
                  className={`ruler-tick${tick.major ? " is-major" : ""}`}
                  style={{ left: xOf(tick.frame) }}
                >
                  {tick.label && <span className="ruler-label tabular">{tick.label}</span>}
                </div>
              ))}
              <div className="tl-ruler-end" style={{ left: xOf(duration) }} />
              <div className="timeline-playhead-handle" style={{ left: xOf(frame) - 5 }} />
            </div>
            {rows.map((row) => [
              head(row),
              <div
                key={`l-${row.key}`}
                className={`tl-lane${row.kind === "property" ? " tl-lane--property" : ""}${row.kind === "clips" ? " tl-lane--clips" : ""}${rowSelected(row) ? " is-selected" : ""}`}
                data-lane={row.key}
                onPointerDown={onLanesDown}
                onDoubleClick={(e) => {
                  const keyEl = (e.target as HTMLElement).closest<HTMLElement>("[data-frame]");
                  if (keyEl) setFrame(Number(keyEl.dataset.frame));
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (row.kind === "clips") {
                    const bar = (e.target as HTMLElement).closest<HTMLElement>("[data-placement]");
                    clipsMenu(
                      e.clientX,
                      e.clientY,
                      row,
                      (bar?.dataset.placement as PlacementId | undefined) ?? null,
                      frameAt(e.clientX),
                    );
                    return;
                  }
                  const keyEl = (e.target as HTMLElement).closest<HTMLElement>("[data-keys]");
                  if (keyEl)
                    keyMenu(e.clientX, e.clientY, (keyEl.dataset.keys ?? "").split(" ").filter(Boolean));
                  else rowMenu(e.clientX, e.clientY, row);
                }}
              >
                <div className="tl-lane-end" style={{ left: xOf(duration) }} />
                {row.kind === "property"
                  ? propertyDiamonds(row)
                  : row.kind === "target"
                    ? summaryDiamonds(row)
                    : clipBars(row)}
              </div>,
            ])}
            {rows.length === 0 && (
              <p className="timeline-empty tl-empty-row">
                {ctx.kind === "clip"
                  ? "Draw parts or add a skeleton in Bones mode, then pose it here."
                  : "Draw something on the canvas, select it and press K to add its first keyframe."}
              </p>
            )}
            {ctx.kind === "scene" && (
              <AudioLanes
                sceneId={ctx.sceneId}
                frame={frame}
                duration={duration}
                ppf={ppf}
                xOf={xOf}
                frameAt={frameAt}
                setFrame={setFrame}
              />
            )}
          </div>
          <div className="timeline-playhead" style={{ left: playheadLeft, height: tracksHeight }} />
          {marquee && (
            <div
              className="tl-marquee"
              style={{
                left: marquee.x,
                top: marquee.y,
                width: marquee.w,
                height: marquee.h,
              }}
            />
          )}
        </div>
      )}
      {curveFor && (
        <CurveDialog
          initial={curveInitial}
          count={curveFor.length}
          onApply={(easing) => {
            setKeysEasing(curveFor, easing);
          }}
          onClose={() => {
            setCurveFor(null);
          }}
        />
      )}
    </div>
  );
}

function FrameInput({
  frame,
  last,
  disabled,
  onCommit,
}: {
  frame: number;
  last: number;
  disabled: boolean;
  onCommit: (frame: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null) {
      const n = Number(draft);
      if (Number.isFinite(n)) onCommit(Math.round(n));
    }
    setDraft(null);
  };
  return (
    <label className="tl-frame">
      <span className="tl-frame-label">Frame</span>
      <input
        className="tx-input tx-input--sm tabular"
        aria-label="Current frame"
        inputMode="numeric"
        value={draft ?? String(frame)}
        disabled={disabled}
        onChange={(e) => {
          setDraft(e.target.value);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setDraft(null);
        }}
      />
      <span className="tl-frame-of tabular">/ {last}</span>
    </label>
  );
}
