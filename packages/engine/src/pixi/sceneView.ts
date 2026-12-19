/**
 * PixiJS drawing adapter. Pixi is used only to draw: it holds no application state and no animation
 * logic. The view keeps one display object per node ID and redraws a node only when its resolved data
 * changed (the document is immutable, so an unchanged node keeps its identity). Rendering is on
 * demand: nothing is drawn while nothing changes.
 *
 * Layers, bottom to top:
 *   world (camera transform): page, scene content
 *   screen overlay: grid, selection outlines, guides, marquee, drafts, transform box and handles
 */
import "pixi.js/unsafe-eval";
import { Application, Assets, Container, Graphics, Matrix, Sprite, Text, type Texture } from "pixi.js";
import {
  apply,
  flattenPath,
  rectCorners,
  type AssetId,
  type Paint,
  type PathSegment,
  type Point,
  type Rect,
  type SceneNode,
} from "@toonix/core";
import type { Camera } from "../camera.js";
import { toScreen, visibleWorld } from "../camera.js";
import type { ResolvedNode, ResolvedScene } from "../evaluate.js";
import type { Guide } from "../snapping.js";
import { lineOffset } from "../text.js";
import { HANDLE_POSITION, HANDLES } from "../transforms.js";

export interface PageInput {
  width: number;
  height: number;
  /** Solid colour, or null for a transparent background. */
  background: string | null;
}

export interface SceneInput {
  resolved: ResolvedScene;
  /** The scene's page, or null when editing a character (no page; the origin is marked instead). */
  page: PageInput | null;
  /** URL of an asset's file, or null when it is missing. */
  assetUrl: (assetId: AssetId) => string | null;
}

export type Draft =
  | { kind: "rect" | "ellipse"; rect: Rect }
  | { kind: "polyline"; points: Point[]; closed: boolean }
  /** A path being drawn (pen, pencil), in world coordinates, with the anchors to mark. */
  | { kind: "path"; segments: PathSegment[]; anchors: Point[] };

/** A bone drawn over the canvas, in world coordinates. */
export interface BoneOverlayItem {
  start: Point;
  end: Point;
  /** selected: the bone being edited; hover: under the pointer; dim: shown for context only. */
  state: "normal" | "selected" | "hover" | "dim";
}

export interface BonesOverlay {
  items: BoneOverlayItem[];
  /** A bone being drawn with the bone tool. */
  draft: { start: Point; end: Point } | null;
  /** World corners of the parts the selected bone moves. */
  highlight: Point[][];
  /** Marks the selected bone's tip as an IK handle. */
  ikTip: Point | null;
}

/** Point editing of one path or polygon, in world coordinates. */
export interface PointsOverlay {
  outline: PathSegment[];
  anchors: { x: number; y: number; selected: boolean; in: Point | null; out: Point | null }[];
}

export interface OverlayInput {
  /** World corners of each selected object. */
  selection: Point[][];
  hover: Point[] | null;
  /** The transform box: world corners, and whether it has resize/rotate handles. */
  box: { corners: Point[]; handles: boolean } | null;
  pivot: Point | null;
  marquee: Rect | null;
  guides: Guide[];
  draft: Draft | null;
  /** Grid spacing in world units, or null when hidden. */
  grid: number | null;
  /** Action-safe (90%) and title-safe (80%) frames on the page. */
  safeAreas: boolean;
  /** World corners of the scene camera's frame, when it does not simply frame the page. */
  cameraFrame?: Point[] | null;
  points: PointsOverlay | null;
  /** World point marked with a cross (a character's origin). */
  origin: Point | null;
  bones: BonesOverlay | null;
}

export const EMPTY_OVERLAY: OverlayInput = {
  selection: [],
  hover: null,
  box: null,
  pivot: null,
  marquee: null,
  guides: [],
  draft: null,
  grid: null,
  safeAreas: false,
  points: null,
  origin: null,
  bones: null,
};

export const BONE_STYLE = {
  bone: 0x6d32f0,
  outline: 0x2a1170,
  dim: 0x8a7f73,
  bound: 0x2b9a8f,
  ik: 0xe0503c,
};

const OVERLAY_STYLE = {
  accent: 0x6d32f0,
  guide: 0xf0503c,
  /** Scene camera frame: amber, distinct from selection and guides. */
  camera: 0xd98a1c,
  handleSize: 8,
};

interface Entry {
  holder: Container;
  content: Graphics | Sprite | Text | null;
  node: SceneNode | null;
  url: string | null;
  textResolution: number;
}

function colorOf(paint: Paint): { color: number; alpha: number } | null {
  if (paint.kind === "none") return null;
  const hex = paint.color.slice(1);
  return {
    color: parseInt(hex.slice(0, 6), 16),
    alpha: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
  };
}

function toPixiMatrix(m: readonly number[]): Matrix {
  return new Matrix(m[0], m[1], m[2], m[3], m[4], m[5]);
}

function drawShape(g: Graphics, node: SceneNode): void {
  g.clear();
  const fill = "fill" in node ? colorOf(node.fill) : null;
  const stroke = "stroke" in node ? node.stroke : null;
  const strokeColor = stroke && stroke.width > 0 ? colorOf(stroke.paint) : null;
  switch (node.type) {
    case "rect":
      if (node.cornerRadius > 0) {
        g.roundRect(
          0,
          0,
          node.width,
          node.height,
          Math.min(node.cornerRadius, node.width / 2, node.height / 2),
        );
      } else {
        g.rect(0, 0, node.width, node.height);
      }
      break;
    case "ellipse":
      g.ellipse(0, 0, node.radiusX, node.radiusY);
      break;
    case "polygon": {
      const p = node.points;
      g.moveTo(p[0] ?? 0, p[1] ?? 0);
      for (let i = 2; i + 1 < p.length; i += 2) g.lineTo(p[i] ?? 0, p[i + 1] ?? 0);
      if (node.closed) g.closePath();
      break;
    }
    case "path":
      if (fill && drawPathWithHoles(g, node.segments, fill)) {
        if (strokeColor && stroke) {
          tracePath(g, node.segments);
          g.stroke({
            width: stroke.width,
            color: strokeColor.color,
            alpha: strokeColor.alpha,
            join: stroke.join,
            cap: stroke.cap,
          });
        }
        return;
      }
      tracePath(g, node.segments);
      break;
    default:
      return;
  }
  const closed = node.type !== "polygon" || node.closed;
  if (fill && closed) g.fill(fill);
  if (stroke && strokeColor) {
    g.stroke({
      width: stroke.width,
      color: strokeColor.color,
      alpha: strokeColor.alpha,
      join: stroke.join,
      cap: stroke.cap,
    });
  }
}

function tracePath(g: Graphics, segments: readonly PathSegment[], map: (p: Point) => Point = (p) => p): void {
  for (const s of segments) {
    if (s.op === "Z") {
      g.closePath();
      continue;
    }
    const p = map(s);
    if (s.op === "M") g.moveTo(p.x, p.y);
    else if (s.op === "L") g.lineTo(p.x, p.y);
    else if (s.op === "C") {
      const c1 = map({ x: s.x1, y: s.y1 });
      const c2 = map({ x: s.x2, y: s.y2 });
      g.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p.x, p.y);
    } else {
      const c = map({ x: s.x1, y: s.y1 });
      g.quadraticCurveTo(c.x, c.y, p.x, p.y);
    }
  }
}

function insidePolygon(p: Point, pts: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (!a || !b) continue;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * Fills a path whose sub-paths nest (letters, rings) with the inner ones cut out, as SVG's even-odd
 * rule does. Returns false, drawing nothing, when no sub-path lies inside another.
 */
function drawPathWithHoles(
  g: Graphics,
  segments: readonly PathSegment[],
  fill: { color: number; alpha: number },
): boolean {
  const subpaths: PathSegment[][] = [];
  for (const seg of segments) {
    if (seg.op === "M" || subpaths.length === 0) subpaths.push([]);
    subpaths[subpaths.length - 1]?.push(seg);
  }
  if (subpaths.length < 2) return false;
  const lines = subpaths.map((sp) => flattenPath(sp, 8)[0]?.points ?? []);
  const isHole = lines.map((line, i) => {
    const probe = line[0];
    if (!probe) return false;
    let depth = 0;
    lines.forEach((other, j) => {
      if (j !== i && other.length > 2 && insidePolygon(probe, other)) depth++;
    });
    return depth % 2 === 1;
  });
  if (!isHole.some(Boolean)) return false;
  subpaths.forEach((sp, i) => {
    if (!isHole[i]) tracePath(g, sp);
  });
  g.fill(fill);
  subpaths.forEach((sp, i) => {
    if (isHole[i]) tracePath(g, sp);
  });
  g.cut();
  return true;
}

/** Grey box with a cross, shown while an image loads or when its file is missing. */
function drawPlaceholder(g: Graphics, width: number, height: number, missing: boolean): void {
  g.clear();
  g.rect(0, 0, width, height).fill({ color: missing ? 0xfbe3df : 0xefe9e1 });
  g.moveTo(0, 0).lineTo(width, height).moveTo(width, 0).lineTo(0, height);
  g.rect(0, 0, width, height).stroke({ width: 2, color: missing ? 0xd4513a : 0xc9bfb3, pixelLine: true });
}

export class PixiSceneView {
  private readonly app: Application;
  private readonly world = new Container();
  private readonly page = new Graphics();
  private readonly content = new Container();
  private readonly overlay = new Graphics();
  private readonly entries = new Map<string, Entry>();
  private order: string[] = [];
  private camera: Camera = { zoom: 1, x: 0, y: 0 };
  private pageInput: PageInput | null = null;
  private overlayInput: OverlayInput = EMPTY_OVERLAY;
  private frame = 0;
  private destroyed = false;
  private textResolutionTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly loading = new Map<string, Promise<Texture | null>>();
  private lastScene: SceneInput | null = null;
  /** Called after each drawn frame (used by tests and diagnostics). */
  onRender: (() => void) | null = null;

  private constructor(app: Application) {
    this.app = app;
    this.world.addChild(this.page, this.content);
    app.stage.addChild(this.world, this.overlay);
  }

  /** Creates the view inside `host`. Rejects when the machine cannot run WebGL. */
  static async create(host: HTMLElement, width: number, height: number): Promise<PixiSceneView> {
    // Load images on the main thread: blob-URL workers are blocked by the app's content security policy.
    Assets.setPreferences({ preferWorkers: false, crossOrigin: "anonymous" });
    const app = new Application();
    await app.init({
      width: Math.max(1, width),
      height: Math.max(1, height),
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: window.devicePixelRatio || 1,
      autoStart: false,
      preference: "webgl",
    });
    app.ticker.stop();
    app.canvas.classList.add("scene-canvas");
    app.canvas.setAttribute("aria-hidden", "true");
    host.appendChild(app.canvas);
    return new PixiSceneView(app);
  }

  get canvas(): HTMLCanvasElement {
    return this.app.canvas;
  }

  resize(width: number, height: number): void {
    this.app.renderer.resize(Math.max(1, width), Math.max(1, height));
    this.invalidate();
  }

  setCamera(camera: Camera): void {
    const zoomChanged = camera.zoom !== this.camera.zoom;
    this.camera = camera;
    this.world.position.set(camera.x, camera.y);
    this.world.scale.set(camera.zoom);
    if (zoomChanged) this.scheduleTextResolution();
    this.invalidate();
  }

  setScene(input: SceneInput): void {
    this.lastScene = input;
    this.drawPage(input.page);
    const seen = new Set<string>();
    const order: string[] = [];
    for (const item of input.resolved.order) {
      if (item.node.type === "group" || item.node.type === "character") continue;
      seen.add(item.key);
      order.push(item.key);
      this.updateEntry(item, input);
    }
    for (const [id, entry] of this.entries) {
      if (!seen.has(id)) {
        entry.holder.destroy({ children: true });
        this.entries.delete(id);
      }
    }
    if (order.length !== this.order.length || order.some((id, i) => id !== this.order[i])) {
      order.forEach((id, i) => {
        const holder = this.entries.get(id)?.holder;
        if (holder) this.content.addChildAt(holder, i);
      });
      this.order = order;
    }
    this.invalidate();
  }

  setOverlay(input: OverlayInput): void {
    this.overlayInput = input;
    this.invalidate();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.frame) cancelAnimationFrame(this.frame);
    if (this.textResolutionTimer) clearTimeout(this.textResolutionTimer);
    this.app.destroy({ removeView: true }, { children: true });
  }

  /** Draws now instead of on the next animation frame. */
  renderNow(): void {
    if (this.destroyed) return;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.drawOverlay();
    this.app.render();
    this.onRender?.();
  }

  private invalidate(): void {
    if (this.destroyed || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.renderNow();
    });
  }

  private drawPage(page: PageInput | null): void {
    const prev = this.pageInput;
    if (page === null) {
      this.pageInput = null;
      this.page.clear();
      return;
    }
    if (
      prev &&
      prev.width === page.width &&
      prev.height === page.height &&
      prev.background === page.background
    )
      return;
    this.pageInput = page;
    const g = this.page;
    g.clear();
    // Soft shadow, then the page.
    g.rect(0, 4, page.width, page.height).fill({ color: 0x2b2118, alpha: 0.08 });
    if (page.background === null) {
      g.rect(0, 0, page.width, page.height).fill({ color: 0xffffff });
      const size = 24;
      for (let y = 0; y < page.height; y += size) {
        for (let x = (y / size) % 2 === 0 ? 0 : size; x < page.width; x += size * 2) {
          g.rect(x, y, Math.min(size, page.width - x), Math.min(size, page.height - y));
        }
      }
      g.fill({ color: 0xeeeae4 });
    } else {
      g.rect(0, 0, page.width, page.height).fill(
        colorOf({ kind: "solid", color: page.background }) ?? { color: 0xffffff },
      );
    }
  }

  private updateEntry(item: ResolvedNode, input: SceneInput): void {
    const id = item.key;
    let entry = this.entries.get(id);
    if (!entry) {
      entry = { holder: new Container(), content: null, node: null, url: null, textResolution: 0 };
      entry.holder.label = id;
      this.entries.set(id, entry);
      this.content.addChild(entry.holder);
    }
    entry.holder.setFromMatrix(toPixiMatrix(item.world));
    entry.holder.alpha = item.opacity;
    entry.holder.tint = item.tint ?? 0xffffff;
    entry.holder.visible = item.visible;
    if (entry.node === item.node) return;
    const previous = entry.node;
    entry.node = item.node;
    const node = item.node;
    if (node.type === "image" || node.type === "svg") {
      this.updateImage(entry, node, input);
      return;
    }
    if (node.type === "text") {
      this.updateText(entry, item);
      return;
    }
    if (!(entry.content instanceof Graphics) || previous?.type !== node.type) {
      this.replaceContent(entry, new Graphics());
    }
    drawShape(entry.content as Graphics, node);
  }

  private replaceContent(entry: Entry, content: Graphics | Sprite | Text): void {
    entry.content?.destroy();
    entry.content = content;
    entry.holder.addChild(content);
  }

  private textResolution(): number {
    const dpr = window.devicePixelRatio || 1;
    return Math.min(8, Math.max(1, Math.ceil(dpr * this.camera.zoom * 2) / 2));
  }

  private updateText(entry: Entry, item: ResolvedNode): void {
    const node = item.node;
    const layout = item.text;
    if (node.type !== "text" || !layout) return;
    const fill = colorOf(node.fill);
    const style = {
      fontFamily: [node.fontFamily, "Segoe UI", "system-ui", "sans-serif"],
      fontSize: node.fontSize,
      fontWeight: String(node.fontWeight) as "400",
      fill: fill ? fill.color : 0x000000,
      align: node.align,
      lineHeight: layout.lineHeightPx,
    };
    let text = entry.content instanceof Text ? entry.content : null;
    if (!text) {
      text = new Text({ text: "", style });
      this.replaceContent(entry, text);
    }
    text.style = style;
    text.text = layout.lines.join("\n");
    text.alpha = fill ? fill.alpha : 0;
    // Pixi aligns lines against the widest one; shift so they align inside our box instead.
    const widest = layout.lineWidths.indexOf(Math.max(0, ...layout.lineWidths));
    text.x = lineOffset(layout, Math.max(0, widest), node.align);
    text.y = 0;
    entry.textResolution = this.textResolution();
    text.resolution = entry.textResolution;
  }

  private scheduleTextResolution(): void {
    if (this.textResolutionTimer) clearTimeout(this.textResolutionTimer);
    // Re-rasterise text for the new zoom once zooming settles, so it stays sharp without stutter.
    this.textResolutionTimer = setTimeout(() => {
      this.textResolutionTimer = null;
      const res = this.textResolution();
      for (const entry of this.entries.values()) {
        if (entry.content instanceof Text && entry.textResolution !== res) {
          entry.textResolution = res;
          entry.content.resolution = res;
        }
      }
      this.invalidate();
    }, 150);
  }

  private updateImage(
    entry: Entry,
    node: Extract<SceneNode, { type: "image" | "svg" }>,
    input: SceneInput,
  ): void {
    const url = input.assetUrl(node.assetId);
    if (entry.content instanceof Sprite && entry.url === url && url !== null) {
      entry.content.width = node.width;
      entry.content.height = node.height;
      return;
    }
    entry.url = url;
    const placeholder = entry.content instanceof Graphics ? entry.content : new Graphics();
    if (placeholder !== entry.content) this.replaceContent(entry, placeholder);
    drawPlaceholder(placeholder, node.width, node.height, url === null);
    if (url === null) return;
    void this.loadTexture(url, node.type === "svg").then((texture) => {
      if (this.destroyed || entry.url !== url || entry.node?.type !== node.type) return;
      const current = entry.node;
      if (!texture) {
        if (entry.content instanceof Graphics)
          drawPlaceholder(entry.content, current.width, current.height, true);
        this.invalidate();
        return;
      }
      const sprite = new Sprite(texture);
      sprite.width = current.width;
      sprite.height = current.height;
      this.replaceContent(entry, sprite);
      this.invalidate();
    });
  }

  private loadTexture(url: string, svg: boolean): Promise<Texture | null> {
    let pending = this.loading.get(url);
    if (!pending) {
      // SVGs are rasterised; twice their size keeps them sharp at common zoom levels.
      pending = Assets.load<Texture>(svg ? { src: url, data: { resolution: 2 } } : url).then(
        (t) => t,
        () => null,
      );
      this.loading.set(url, pending);
    }
    return pending;
  }

  private drawOverlay(): void {
    const g = this.overlay;
    const o = this.overlayInput;
    const cam = this.camera;
    const s = (p: Point) => toScreen(cam, p);
    g.clear();

    if (o.grid !== null) this.drawGrid(g, o.grid, this.pageInput);
    if (o.safeAreas && this.pageInput) {
      const { width, height } = this.pageInput;
      for (const inset of [0.05, 0.1]) {
        const a = s({ x: width * inset, y: height * inset });
        const b = s({ x: width * (1 - inset), y: height * (1 - inset) });
        g.rect(a.x, a.y, b.x - a.x, b.y - a.y).stroke({
          width: 1,
          color: 0x2b9a8f,
          alpha: 0.7,
          pixelLine: true,
        });
      }
    }

    if (o.cameraFrame && o.cameraFrame.length === 4) {
      // Dashed: what the finished video shows.
      const pts = o.cameraFrame.map(s);
      for (let i = 0; i < 4; i++) {
        const a = pts[i] as Point;
        const b = pts[(i + 1) % 4] as Point;
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        for (let d = 0; d < len; d += 12) {
          const t0 = d / len;
          const t1 = Math.min(1, (d + 7) / len);
          g.moveTo(a.x + (b.x - a.x) * t0, a.y + (b.y - a.y) * t0).lineTo(
            a.x + (b.x - a.x) * t1,
            a.y + (b.y - a.y) * t1,
          );
        }
      }
      g.stroke({ width: 1.5, color: OVERLAY_STYLE.camera, alpha: 0.9 });
    }

    const outline = (corners: Point[], width: number, color: number, alpha = 1) => {
      const pts = corners.map(s);
      const first = pts[0];
      if (!first) return;
      g.moveTo(first.x, first.y);
      for (const p of pts.slice(1)) g.lineTo(p.x, p.y);
      g.closePath();
      g.stroke({ width, color, alpha, pixelLine: width === 1 });
    };

    if (o.hover) outline(o.hover, 1, OVERLAY_STYLE.accent, 0.7);
    for (const corners of o.selection) outline(corners, 1, OVERLAY_STYLE.accent);

    for (const guide of o.guides) {
      const a = guide.axis === "x" ? { x: guide.value, y: guide.from } : { x: guide.from, y: guide.value };
      const b = guide.axis === "x" ? { x: guide.value, y: guide.to } : { x: guide.to, y: guide.value };
      const sa = s(a);
      const sb = s(b);
      // Extend a little past the objects so short guides are still visible.
      const ext = 6;
      if (guide.axis === "x") g.moveTo(sa.x, sa.y - ext).lineTo(sb.x, sb.y + ext);
      else g.moveTo(sa.x - ext, sa.y).lineTo(sb.x + ext, sb.y);
      g.stroke({ width: 1, color: OVERLAY_STYLE.guide, pixelLine: true });
    }

    if (o.marquee) {
      const a = s({ x: o.marquee.x, y: o.marquee.y });
      g.rect(a.x, a.y, o.marquee.width * cam.zoom, o.marquee.height * cam.zoom)
        .fill({ color: OVERLAY_STYLE.accent, alpha: 0.08 })
        .stroke({ width: 1, color: OVERLAY_STYLE.accent, pixelLine: true });
    }

    if (o.origin) {
      const p = s(o.origin);
      g.moveTo(p.x - 10, p.y)
        .lineTo(p.x + 10, p.y)
        .moveTo(p.x, p.y - 10)
        .lineTo(p.x, p.y + 10);
      g.stroke({ width: 1, color: 0x8a7f73, pixelLine: true });
    }

    if (o.bones) this.drawBones(g, o.bones);

    if (o.points) {
      tracePath(g, o.points.outline, s);
      g.stroke({ width: 1, color: OVERLAY_STYLE.accent, pixelLine: true });
      for (const a of o.points.anchors) {
        const p = s(a);
        for (const h of [a.in, a.out]) {
          if (!h) continue;
          const q = s(h);
          g.moveTo(p.x, p.y).lineTo(q.x, q.y).stroke({ width: 1, color: OVERLAY_STYLE.accent, alpha: 0.8 });
          g.circle(q.x, q.y, 3.5)
            .fill({ color: 0xffffff })
            .stroke({ width: 1.5, color: OVERLAY_STYLE.accent });
        }
      }
      for (const a of o.points.anchors) {
        const p = s(a);
        g.rect(p.x - 3.5, p.y - 3.5, 7, 7)
          .fill({ color: a.selected ? OVERLAY_STYLE.accent : 0xffffff })
          .stroke({ width: 1.5, color: OVERLAY_STYLE.accent });
      }
    }

    if (o.draft) {
      if (o.draft.kind === "path") {
        tracePath(g, o.draft.segments, s);
        g.stroke({ width: 1.5, color: OVERLAY_STYLE.accent });
        for (const a of o.draft.anchors) {
          const p = s(a);
          g.circle(p.x, p.y, 3).fill({ color: 0xffffff }).stroke({ width: 1.5, color: OVERLAY_STYLE.accent });
        }
      } else if (o.draft.kind === "polyline") {
        const pts = o.draft.points.map(s);
        const first = pts[0];
        if (first) {
          g.moveTo(first.x, first.y);
          for (const p of pts.slice(1)) g.lineTo(p.x, p.y);
          if (o.draft.closed) g.closePath();
          g.stroke({ width: 1.5, color: OVERLAY_STYLE.accent });
          for (const p of pts)
            g.circle(p.x, p.y, 3)
              .fill({ color: 0xffffff })
              .stroke({ width: 1.5, color: OVERLAY_STYLE.accent });
        }
      } else {
        const r = o.draft.rect;
        const a = s({ x: r.x, y: r.y });
        const w = r.width * cam.zoom;
        const h = r.height * cam.zoom;
        if (o.draft.kind === "rect") g.rect(a.x, a.y, w, h);
        else g.ellipse(a.x + w / 2, a.y + h / 2, w / 2, h / 2);
        g.fill({ color: OVERLAY_STYLE.accent, alpha: 0.12 }).stroke({
          width: 1.5,
          color: OVERLAY_STYLE.accent,
        });
      }
    }

    if (o.box) {
      outline(o.box.corners, 1.5, OVERLAY_STYLE.accent);
      if (o.box.handles) {
        const [tl, tr, br, bl] = o.box.corners.map(s);
        if (tl && tr && br && bl) {
          const half = OVERLAY_STYLE.handleSize / 2;
          for (const handle of HANDLES) {
            const { fx, fy } = HANDLE_POSITION[handle];
            const top = { x: tl.x + (tr.x - tl.x) * fx, y: tl.y + (tr.y - tl.y) * fx };
            const bottom = { x: bl.x + (br.x - bl.x) * fx, y: bl.y + (br.y - bl.y) * fx };
            const p = { x: top.x + (bottom.x - top.x) * fy, y: top.y + (bottom.y - top.y) * fy };
            g.rect(p.x - half, p.y - half, half * 2, half * 2)
              .fill({ color: 0xffffff })
              .stroke({ width: 1.5, color: OVERLAY_STYLE.accent });
          }
        }
      }
    }

    if (o.pivot) {
      const p = s(o.pivot);
      g.circle(p.x, p.y, 4).fill({ color: 0xffffff }).stroke({ width: 1.5, color: OVERLAY_STYLE.accent });
      g.circle(p.x, p.y, 1).fill({ color: OVERLAY_STYLE.accent });
    }
  }

  /**
   * Bones as tapered diamonds with a joint at the base: the shape points from parent to child, so the
   * direction of a chain reads at a glance.
   */
  private drawBones(g: Graphics, bones: BonesOverlay): void {
    const s = (p: Point) => toScreen(this.camera, p);
    for (const corners of bones.highlight) {
      const pts = corners.map(s);
      const first = pts[0];
      if (!first) continue;
      g.moveTo(first.x, first.y);
      for (const p of pts.slice(1)) g.lineTo(p.x, p.y);
      g.closePath();
      g.stroke({ width: 1.5, color: BONE_STYLE.bound, alpha: 0.9 });
    }
    const shape = (start: Point, end: Point, state: BoneOverlayItem["state"]) => {
      const a = s(start);
      const b = s(end);
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const color = state === "dim" ? BONE_STYLE.dim : BONE_STYLE.bone;
      const fillAlpha = state === "selected" ? 0.85 : state === "hover" ? 0.5 : state === "dim" ? 0.25 : 0.35;
      if (len >= 2) {
        const ux = (b.x - a.x) / len;
        const uy = (b.y - a.y) / len;
        const w = Math.min(9, Math.max(3, len * 0.12));
        const m = { x: a.x + ux * Math.min(len * 0.18, 18), y: a.y + uy * Math.min(len * 0.18, 18) };
        g.moveTo(a.x, a.y)
          .lineTo(m.x - uy * w, m.y + ux * w)
          .lineTo(b.x, b.y)
          .lineTo(m.x + uy * w, m.y - ux * w)
          .closePath()
          .fill({ color, alpha: fillAlpha })
          .stroke({
            width: state === "selected" ? 2 : 1.25,
            color: state === "selected" ? BONE_STYLE.outline : color,
          });
      }
      g.circle(a.x, a.y, state === "selected" ? 4.5 : 3.5)
        .fill({ color: 0xffffff })
        .stroke({ width: 1.5, color });
    };
    for (const item of bones.items) if (item.state !== "selected") shape(item.start, item.end, item.state);
    for (const item of bones.items) if (item.state === "selected") shape(item.start, item.end, item.state);
    if (bones.ikTip) {
      const p = s(bones.ikTip);
      g.circle(p.x, p.y, 7).stroke({ width: 2, color: BONE_STYLE.ik });
      g.circle(p.x, p.y, 2).fill({ color: BONE_STYLE.ik });
    }
    if (bones.draft) shape(bones.draft.start, bones.draft.end, "selected");
  }

  /** Grid lines over the page, thinned out so they never get closer than 8 px on screen. */
  private drawGrid(g: Graphics, spacing: number, page: PageInput | null): void {
    const cam = this.camera;
    let step = spacing;
    while (step * cam.zoom < 8) step *= 2;
    const screen = this.app.screen;
    const view = visibleWorld(cam, screen.width, screen.height);
    // Over the page in a scene; everywhere when there is no page (character editing).
    const area = page
      ? { x: 0, y: 0, width: page.width, height: page.height }
      : { x: -Infinity, y: -Infinity, width: Infinity, height: Infinity };
    const minX = Math.max(area.x, view.x);
    const minY = Math.max(area.y, view.y);
    const x0 = Math.ceil(minX / step) * step;
    const x1 = Math.min(area.x + area.width, view.x + view.width);
    const y0 = Math.ceil(minY / step) * step;
    const y1 = Math.min(area.y + area.height, view.y + view.height);
    const top = toScreen(cam, { x: 0, y: minY }).y;
    const bottom = toScreen(cam, { x: 0, y: y1 }).y;
    const left = toScreen(cam, { x: minX, y: 0 }).x;
    const right = toScreen(cam, { x: x1, y: 0 }).x;
    for (let x = x0; x <= x1; x += step) {
      const sx = toScreen(cam, { x, y: 0 }).x;
      g.moveTo(sx, top).lineTo(sx, bottom);
    }
    for (let y = y0; y <= y1; y += step) {
      const sy = toScreen(cam, { x: 0, y }).y;
      g.moveTo(left, sy).lineTo(right, sy);
    }
    g.stroke({ width: 1, color: 0x6d32f0, alpha: 0.12, pixelLine: true });
  }

  /** Page corners on screen (for DOM labels that follow the page). */
  pageCorners(): Point[] | null {
    if (!this.pageInput) return null;
    return rectCorners({ x: 0, y: 0, width: this.pageInput.width, height: this.pageInput.height }).map((p) =>
      apply([this.camera.zoom, 0, 0, this.camera.zoom, this.camera.x, this.camera.y], p),
    );
  }

  /** The last scene input (for re-rendering after asset files change). */
  get scene(): SceneInput | null {
    return this.lastScene;
  }

  /** Forgets loaded textures so changed or relinked files are loaded again. */
  reloadAssets(): void {
    this.loading.clear();
    for (const entry of this.entries.values()) {
      entry.node = null;
      entry.url = null;
    }
    if (this.lastScene) this.setScene(this.lastScene);
  }
}
