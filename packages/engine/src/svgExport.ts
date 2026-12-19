/**
 * Draws a node space (a scene or a character) as standalone SVG markup. Used for character library
 * thumbnails, where a WebGL canvas per card would be far too heavy, and reusable for vector export.
 */
import {
  apply,
  rectCorners,
  boundsOfPoints,
  unionRects,
  type AssetId,
  type NodeSpace,
  type Paint,
  type PathSegment,
  type Rect,
} from "@toonix/core";
import { evaluateScene, type EvaluateOptions, type ResolvedNode } from "./evaluate.js";
import { lineOffset } from "./text.js";

export interface SvgExportOptions extends EvaluateOptions {
  /** URL for an image/SVG asset, or null to draw a placeholder box. */
  assetUrl?: (assetId: AssetId) => string | null;
  /** Space around the drawing, in its own units. */
  padding?: number;
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n = (v: number) => String(Math.round(v * 100) / 100);

export function pathData(segments: readonly PathSegment[]): string {
  return segments
    .map((s) => {
      switch (s.op) {
        case "Z":
          return "Z";
        case "M":
        case "L":
          return `${s.op}${n(s.x)} ${n(s.y)}`;
        case "C":
          return `C${n(s.x1)} ${n(s.y1)} ${n(s.x2)} ${n(s.y2)} ${n(s.x)} ${n(s.y)}`;
        case "Q":
          return `Q${n(s.x1)} ${n(s.y1)} ${n(s.x)} ${n(s.y)}`;
      }
    })
    .join("");
}

function paint(p: Paint): string {
  if (p.kind === "none") return "none";
  return p.color.length === 9 ? p.color.slice(0, 7) : p.color;
}

function paintOpacity(p: Paint): number {
  return p.kind === "solid" && p.color.length === 9 ? parseInt(p.color.slice(7), 16) / 255 : 1;
}

function paintAttrs(node: ResolvedNode["node"]): string {
  const parts: string[] = [];
  if ("fill" in node) {
    parts.push(`fill="${paint(node.fill)}"`);
    const a = paintOpacity(node.fill);
    if (a < 1) parts.push(`fill-opacity="${n(a)}"`);
  }
  if ("stroke" in node && node.stroke.paint.kind !== "none" && node.stroke.width > 0) {
    parts.push(
      `stroke="${paint(node.stroke.paint)}"`,
      `stroke-width="${n(node.stroke.width)}"`,
      `stroke-linejoin="${node.stroke.join}"`,
      `stroke-linecap="${node.stroke.cap}"`,
    );
    const a = paintOpacity(node.stroke.paint);
    if (a < 1) parts.push(`stroke-opacity="${n(a)}"`);
  }
  if (node.type === "path") parts.push(`fill-rule="${node.fillRule}"`);
  return parts.join(" ");
}

function element(item: ResolvedNode, assetUrl: SvgExportOptions["assetUrl"]): string {
  const node = item.node;
  const m = item.world.map(n).join(" ");
  const common = `transform="matrix(${m})"${item.opacity < 1 ? ` opacity="${n(item.opacity)}"` : ""}`;
  switch (node.type) {
    case "rect":
      return `<rect ${common} width="${n(node.width)}" height="${n(node.height)}" rx="${n(node.cornerRadius)}" ${paintAttrs(node)}/>`;
    case "ellipse":
      return `<ellipse ${common} rx="${n(node.radiusX)}" ry="${n(node.radiusY)}" ${paintAttrs(node)}/>`;
    case "polygon": {
      const tag = node.closed ? "polygon" : "polyline";
      const fill = node.closed ? paintAttrs(node) : paintAttrs(node).replace(/fill="[^"]*"/, 'fill="none"');
      return `<${tag} ${common} points="${node.points.map(n).join(" ")}" ${fill}/>`;
    }
    case "path":
      return `<path ${common} d="${pathData(node.segments)}" ${paintAttrs(node)}/>`;
    case "text": {
      const layout = item.text;
      if (!layout) return "";
      const lines = layout.lines
        .map(
          (line, i) =>
            `<tspan x="${n(lineOffset(layout, i, node.align))}" y="${n(layout.lineHeightPx * i + node.fontSize)}">${esc(line)}</tspan>`,
        )
        .join("");
      return `<text ${common} font-family="${esc(node.fontFamily)}, Segoe UI, sans-serif" font-size="${n(node.fontSize)}" font-weight="${node.fontWeight}" ${paintAttrs(node)}>${lines}</text>`;
    }
    case "image":
    case "svg": {
      const url = assetUrl?.(node.assetId) ?? null;
      if (url === null) {
        return `<rect ${common} width="${n(node.width)}" height="${n(node.height)}" fill="#efe9e1"/>`;
      }
      return `<image ${common} width="${n(node.width)}" height="${n(node.height)}" href="${esc(url)}" preserveAspectRatio="none"/>`;
    }
    case "group":
    case "character":
      return "";
  }
}

/** World bounds of everything visible in an evaluated space. */
function drawingBounds(items: readonly ResolvedNode[]): Rect | null {
  const rects: Rect[] = [];
  for (const item of items) {
    if (!item.visible || !item.bounds) continue;
    const box = boundsOfPoints(rectCorners(item.bounds).map((p) => apply(item.world, p)));
    if (box) rects.push(box);
  }
  return unionRects(rects);
}

/** SVG markup for a space, cropped to its drawing, or null when it has nothing visible to draw. */
export function spaceToSvg(space: NodeSpace, options: SvgExportOptions = {}): string | null {
  const resolved = evaluateScene(space, options);
  const bounds = drawingBounds(resolved.order);
  if (!bounds) return null;
  const pad = options.padding ?? Math.max(bounds.width, bounds.height) * 0.06;
  const vb = [bounds.x - pad, bounds.y - pad, bounds.width + pad * 2, bounds.height + pad * 2]
    .map(n)
    .join(" ");
  const body = resolved.order
    .filter((item) => item.visible)
    .map((item) => element(item, options.assetUrl))
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${body}</svg>`;
}
