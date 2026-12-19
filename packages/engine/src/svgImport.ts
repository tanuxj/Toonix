/**
 * Turns an SVG drawing into editable vector paths: every supported shape becomes one path with its
 * transforms baked into the coordinates. Used by "Convert to editable shapes" on placed SVGs.
 *
 * Works on any element-like tree (the browser's DOMParser output, or plain objects in tests). The SVG
 * was already sanitised on import; this code only reads geometry and paint, never scripts or links.
 */
import { apply, multiply, roundSegments, type Mat, type PathSegment, type Point } from "@toonix/core";
import { mapSegments } from "./transforms.js";

export interface SvgElementLike {
  readonly tagName: string;
  getAttribute(name: string): string | null;
  readonly children: ArrayLike<SvgElementLike>;
}

export interface ImportedPath {
  name: string;
  segments: PathSegment[];
  fill: string | null;
  fillRule: "nonzero" | "evenodd";
  stroke: {
    color: string;
    width: number;
    join: "miter" | "round" | "bevel";
    cap: "butt" | "round" | "square";
  } | null;
  opacity: number;
}

export interface SvgImportResult {
  width: number;
  height: number;
  paths: ImportedPath[];
  /** Elements that could not be converted (text, embedded images, gradients drawn as flat colour). */
  skipped: number;
}

const MAX_PATHS = 5000;

// ------------------------------------------------------------------------------------- Path data

/** Parses SVG path data into absolute M/L/C/Q/Z segments. Arcs become cubic curves. */
export function parsePathData(d: string): PathSegment[] {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  const out: PathSegment[] = [];
  let i = 0;
  let cmd = "";
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  // Last control point, for the smooth S/T commands.
  let lastC: Point | null = null;
  let lastQ: Point | null = null;
  const isCmd = (t: string | undefined) => t !== undefined && /^[a-zA-Z]$/.test(t);
  const num = (): number => {
    const t = tokens[i++];
    const v = t === undefined ? NaN : Number(t);
    if (!Number.isFinite(v)) throw new Error("Malformed path data");
    return v;
  };
  // Arc flags may be written without separators ("a1 1 0 011 1"): read a single 0/1.
  const flag = (): number => {
    const t = tokens[i];
    if (t === undefined) throw new Error("Malformed path data");
    if (t === "0" || t === "1") {
      i++;
      return Number(t);
    }
    if (/^[01]/.test(t)) {
      tokens[i] = t.slice(1);
      return Number(t[0]);
    }
    throw new Error("Malformed path data");
  };
  while (i < tokens.length) {
    if (isCmd(tokens[i])) cmd = tokens[i++] ?? "";
    else if (cmd === "") throw new Error("Path data must start with a command");
    const rel = cmd === cmd.toLowerCase();
    const ox = rel ? x : 0;
    const oy = rel ? y : 0;
    switch (cmd.toUpperCase()) {
      case "M": {
        x = ox + num();
        y = oy + num();
        startX = x;
        startY = y;
        out.push({ op: "M", x, y });
        // Further pairs after a move are lines.
        cmd = rel ? "l" : "L";
        lastC = lastQ = null;
        continue;
      }
      case "L":
        x = ox + num();
        y = oy + num();
        out.push({ op: "L", x, y });
        lastC = lastQ = null;
        break;
      case "H":
        x = ox + num();
        out.push({ op: "L", x, y });
        lastC = lastQ = null;
        break;
      case "V":
        y = oy + num();
        out.push({ op: "L", x, y });
        lastC = lastQ = null;
        break;
      case "C": {
        const x1 = ox + num();
        const y1 = oy + num();
        const x2 = ox + num();
        const y2 = oy + num();
        x = ox + num();
        y = oy + num();
        out.push({ op: "C", x1, y1, x2, y2, x, y });
        lastC = { x: x2, y: y2 };
        lastQ = null;
        break;
      }
      case "S": {
        const x1: number = lastC ? 2 * x - lastC.x : x;
        const y1: number = lastC ? 2 * y - lastC.y : y;
        const x2 = ox + num();
        const y2 = oy + num();
        x = ox + num();
        y = oy + num();
        out.push({ op: "C", x1, y1, x2, y2, x, y });
        lastC = { x: x2, y: y2 };
        lastQ = null;
        break;
      }
      case "Q": {
        const x1 = ox + num();
        const y1 = oy + num();
        x = ox + num();
        y = oy + num();
        out.push({ op: "Q", x1, y1, x, y });
        lastQ = { x: x1, y: y1 };
        lastC = null;
        break;
      }
      case "T": {
        const x1: number = lastQ ? 2 * x - lastQ.x : x;
        const y1: number = lastQ ? 2 * y - lastQ.y : y;
        x = ox + num();
        y = oy + num();
        out.push({ op: "Q", x1, y1, x, y });
        lastQ = { x: x1, y: y1 };
        lastC = null;
        break;
      }
      case "A": {
        const rx = num();
        const ry = num();
        const rotation = num();
        const large = flag();
        const sweep = flag();
        const ex = ox + num();
        const ey = oy + num();
        out.push(...arcToCubics(x, y, rx, ry, rotation, large === 1, sweep === 1, ex, ey));
        x = ex;
        y = ey;
        lastC = lastQ = null;
        break;
      }
      case "Z":
        out.push({ op: "Z" });
        x = startX;
        y = startY;
        lastC = lastQ = null;
        // Z takes no arguments; a number after it starts an implicit command, which SVG forbids.
        if (i < tokens.length && !isCmd(tokens[i])) throw new Error("Malformed path data");
        break;
      default:
        throw new Error(`Unsupported path command ${cmd}`);
    }
  }
  return out;
}

/** SVG elliptical arc to cubic Béziers (endpoint to centre parameterisation, SVG spec F.6). */
function arcToCubics(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  angle: number,
  large: boolean,
  sweep: boolean,
  x2: number,
  y2: number,
): PathSegment[] {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0 || (x1 === x2 && y1 === y2)) return [{ op: "L", x: x2, y: y2 }];
  const phi = (angle * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy;
  const y1p = -sin * dx + cos * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const coef = (large !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, num / den));
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const vecAngle = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const theta1 = vecAngle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let delta = vecAngle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  const parts = Math.ceil(Math.abs(delta) / (Math.PI / 2));
  const step = delta / parts;
  const k = (4 / 3) * Math.tan(step / 4);
  const out: PathSegment[] = [];
  const point = (t: number) => {
    const ex = rx * Math.cos(t);
    const ey = ry * Math.sin(t);
    return { x: cx + cos * ex - sin * ey, y: cy + sin * ex + cos * ey };
  };
  const deriv = (t: number) => {
    const ex = -rx * Math.sin(t);
    const ey = ry * Math.cos(t);
    return { x: cos * ex - sin * ey, y: sin * ex + cos * ey };
  };
  for (let n = 0; n < parts; n++) {
    const a = theta1 + n * step;
    const b = a + step;
    const p0 = point(a);
    const p3 = n === parts - 1 ? { x: x2, y: y2 } : point(b);
    const d0 = deriv(a);
    const d1 = deriv(b);
    out.push({
      op: "C",
      x1: p0.x + k * d0.x,
      y1: p0.y + k * d0.y,
      x2: p3.x - k * d1.x,
      y2: p3.y - k * d1.y,
      x: p3.x,
      y: p3.y,
    });
  }
  return out;
}

// ------------------------------------------------------------------------------------ Transforms

/** Parses an SVG `transform` attribute into a matrix. */
export function parseTransform(value: string | null): Mat {
  let m: Mat = [1, 0, 0, 1, 0, 0];
  if (!value) return m;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  for (const match of value.matchAll(re)) {
    const args = (match[2] ?? "")
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number);
    if (args.some((a) => !Number.isFinite(a))) continue;
    const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = args;
    let t: Mat;
    switch (match[1]) {
      case "matrix":
        t = [a, b, c, d, e, f];
        break;
      case "translate":
        t = [1, 0, 0, 1, a, args.length > 1 ? b : 0];
        break;
      case "scale":
        t = [a, 0, 0, args.length > 1 ? b : a, 0, 0];
        break;
      case "rotate": {
        const r = (a * Math.PI) / 180;
        const rot: Mat = [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
        t = args.length > 2 ? multiply(multiply([1, 0, 0, 1, b, c], rot), [1, 0, 0, 1, -b, -c]) : rot;
        break;
      }
      case "skewX":
        t = [1, 0, Math.tan((a * Math.PI) / 180), 1, 0, 0];
        break;
      default:
        t = [1, Math.tan((a * Math.PI) / 180), 0, 1, 0, 0];
    }
    m = multiply(m, t);
  }
  return m;
}

function transformSegments(segments: readonly PathSegment[], m: Mat): PathSegment[] {
  return mapSegments(segments, (p) => apply(m, p));
}

// ----------------------------------------------------------------------------------------- Paint

const NAMED: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#ffff00",
  orange: "#ffa500",
  purple: "#800080",
  pink: "#ffc0cb",
  brown: "#a52a2a",
  gray: "#808080",
  grey: "#808080",
  silver: "#c0c0c0",
  navy: "#000080",
  teal: "#008080",
  maroon: "#800000",
  olive: "#808000",
  lime: "#00ff00",
  aqua: "#00ffff",
  cyan: "#00ffff",
  fuchsia: "#ff00ff",
  magenta: "#ff00ff",
  gold: "#ffd700",
  skyblue: "#87ceeb",
  tomato: "#ff6347",
  salmon: "#fa8072",
  tan: "#d2b48c",
  beige: "#f5f5dc",
  ivory: "#fffff0",
  coral: "#ff7f50",
  crimson: "#dc143c",
  indigo: "#4b0082",
  violet: "#ee82ee",
  khaki: "#f0e68c",
  lightgray: "#d3d3d3",
  lightgrey: "#d3d3d3",
  darkgray: "#a9a9a9",
  darkgrey: "#a9a9a9",
};

const hex2 = (v: number) =>
  Math.round(Math.max(0, Math.min(255, v)))
    .toString(16)
    .padStart(2, "0");

/** A colour as #rrggbb (or #rrggbbaa with alpha), "none", or "gradient" for url(...) paints. */
export function parseColor(value: string): string | null {
  const v = value.trim().toLowerCase();
  if (v === "none" || v === "transparent") return "none";
  if (v.startsWith("url(")) return "gradient";
  if (v === "currentcolor") return "#000000";
  if (NAMED[v]) return NAMED[v];
  if (/^#[0-9a-f]{3}$/.test(v))
    return `#${v.slice(1, 2).repeat(2)}${v.slice(2, 3).repeat(2)}${v.slice(3, 4).repeat(2)}`;
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(v)) return v;
  const rgb = /^rgba?\(([^)]*)\)$/.exec(v);
  if (rgb) {
    const parts = (rgb[1] ?? "").split(/[\s,/]+/).filter(Boolean);
    const channel = (s: string | undefined) =>
      s === undefined ? 0 : s.endsWith("%") ? (parseFloat(s) / 100) * 255 : parseFloat(s);
    const [r, g, b, a] = parts;
    const alpha = a === undefined ? 1 : a.endsWith("%") ? parseFloat(a) / 100 : parseFloat(a);
    const base = `#${hex2(channel(r))}${hex2(channel(g))}${hex2(channel(b))}`;
    return alpha >= 1 ? base : `${base}${hex2(alpha * 255)}`;
  }
  return null;
}

interface Style {
  fill: string;
  stroke: string;
  strokeWidth: number;
  fillRule: "nonzero" | "evenodd";
  opacity: number;
  fillOpacity: number;
  strokeOpacity: number;
  join: "miter" | "round" | "bevel";
  cap: "butt" | "round" | "square";
  hidden: boolean;
}

const ROOT_STYLE: Style = {
  fill: "#000000",
  stroke: "none",
  strokeWidth: 1,
  fillRule: "nonzero",
  opacity: 1,
  fillOpacity: 1,
  strokeOpacity: 1,
  join: "miter",
  cap: "butt",
  hidden: false,
};

function readStyle(el: SvgElementLike, parent: Style): Style {
  const props: Record<string, string> = {};
  for (const name of [
    "fill",
    "stroke",
    "stroke-width",
    "fill-rule",
    "opacity",
    "fill-opacity",
    "stroke-opacity",
    "stroke-linejoin",
    "stroke-linecap",
    "display",
    "visibility",
  ]) {
    const v = el.getAttribute(name);
    if (v !== null) props[name] = v;
  }
  // Inline style wins over presentation attributes.
  for (const decl of (el.getAttribute("style") ?? "").split(";")) {
    const at = decl.indexOf(":");
    if (at > 0) props[decl.slice(0, at).trim().toLowerCase()] = decl.slice(at + 1).trim();
  }
  const num = (v: string | undefined, fallback: number) => {
    const n = v === undefined ? NaN : parseFloat(v);
    return Number.isFinite(n) ? n : fallback;
  };
  const enumOf = <T extends string>(v: string | undefined, allowed: readonly T[], fallback: T): T =>
    allowed.includes(v as T) ? (v as T) : fallback;
  return {
    fill: props.fill ?? parent.fill,
    stroke: props.stroke ?? parent.stroke,
    strokeWidth: num(props["stroke-width"], parent.strokeWidth),
    fillRule: enumOf(props["fill-rule"], ["nonzero", "evenodd"] as const, parent.fillRule),
    // Opacity multiplies down the tree; fill/stroke opacity inherit.
    opacity: parent.opacity * Math.max(0, Math.min(1, num(props.opacity, 1))),
    fillOpacity: Math.max(0, Math.min(1, num(props["fill-opacity"], parent.fillOpacity))),
    strokeOpacity: Math.max(0, Math.min(1, num(props["stroke-opacity"], parent.strokeOpacity))),
    join: enumOf(props["stroke-linejoin"], ["miter", "round", "bevel"] as const, parent.join),
    cap: enumOf(props["stroke-linecap"], ["butt", "round", "square"] as const, parent.cap),
    hidden: parent.hidden || props.display === "none" || props.visibility === "hidden",
  };
}

function withAlpha(color: string, alpha: number): string {
  if (alpha >= 1) return color;
  const base = color.slice(0, 7);
  const existing = color.length === 9 ? parseInt(color.slice(7), 16) / 255 : 1;
  return `${base}${hex2(existing * alpha * 255)}`;
}

// -------------------------------------------------------------------------------------- Elements

const num = (el: SvgElementLike, name: string, fallback = 0): number => {
  const n = parseFloat(el.getAttribute(name) ?? "");
  return Number.isFinite(n) ? n : fallback;
};

function pointsAttr(el: SvgElementLike): number[] {
  return (el.getAttribute("points") ?? "")
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number)
    .filter(Number.isFinite);
}

function shapeSegments(el: SvgElementLike): PathSegment[] | null {
  const tag = el.tagName.toLowerCase().replace(/^svg:/, "");
  const K = 0.5522847498;
  switch (tag) {
    case "path":
      return parsePathData(el.getAttribute("d") ?? "");
    case "rect": {
      const x = num(el, "x");
      const y = num(el, "y");
      const w = num(el, "width");
      const h = num(el, "height");
      if (w <= 0 || h <= 0) return null;
      let rx = num(el, "rx", NaN);
      let ry = num(el, "ry", NaN);
      if (!Number.isFinite(rx)) rx = Number.isFinite(ry) ? ry : 0;
      if (!Number.isFinite(ry)) ry = rx;
      rx = Math.min(rx, w / 2);
      ry = Math.min(ry, h / 2);
      if (rx <= 0 || ry <= 0) {
        return [
          { op: "M", x, y },
          { op: "L", x: x + w, y },
          { op: "L", x: x + w, y: y + h },
          { op: "L", x, y: y + h },
          { op: "Z" },
        ];
      }
      const kx = rx * K;
      const ky = ry * K;
      const r = x + w;
      const b = y + h;
      return [
        { op: "M", x: x + rx, y },
        { op: "L", x: r - rx, y },
        { op: "C", x1: r - rx + kx, y1: y, x2: r, y2: y + ry - ky, x: r, y: y + ry },
        { op: "L", x: r, y: b - ry },
        { op: "C", x1: r, y1: b - ry + ky, x2: r - rx + kx, y2: b, x: r - rx, y: b },
        { op: "L", x: x + rx, y: b },
        { op: "C", x1: x + rx - kx, y1: b, x2: x, y2: b - ry + ky, x, y: b - ry },
        { op: "L", x, y: y + ry },
        { op: "C", x1: x, y1: y + ry - ky, x2: x + rx - kx, y2: y, x: x + rx, y },
        { op: "Z" },
      ];
    }
    case "circle":
    case "ellipse": {
      const cx = num(el, "cx");
      const cy = num(el, "cy");
      const rx = tag === "circle" ? num(el, "r") : num(el, "rx");
      const ry = tag === "circle" ? num(el, "r") : num(el, "ry");
      if (rx <= 0 || ry <= 0) return null;
      const kx = rx * K;
      const ky = ry * K;
      return [
        { op: "M", x: cx + rx, y: cy },
        { op: "C", x1: cx + rx, y1: cy + ky, x2: cx + kx, y2: cy + ry, x: cx, y: cy + ry },
        { op: "C", x1: cx - kx, y1: cy + ry, x2: cx - rx, y2: cy + ky, x: cx - rx, y: cy },
        { op: "C", x1: cx - rx, y1: cy - ky, x2: cx - kx, y2: cy - ry, x: cx, y: cy - ry },
        { op: "C", x1: cx + kx, y1: cy - ry, x2: cx + rx, y2: cy - ky, x: cx + rx, y: cy },
        { op: "Z" },
      ];
    }
    case "line":
      return [
        { op: "M", x: num(el, "x1"), y: num(el, "y1") },
        { op: "L", x: num(el, "x2"), y: num(el, "y2") },
      ];
    case "polyline":
    case "polygon": {
      const p = pointsAttr(el);
      if (p.length < 4) return null;
      const out: PathSegment[] = [];
      for (let i = 0; i + 1 < p.length; i += 2)
        out.push({ op: i === 0 ? "M" : "L", x: p[i] ?? 0, y: p[i + 1] ?? 0 });
      if (tag === "polygon") out.push({ op: "Z" });
      return out;
    }
    default:
      return null;
  }
}

const NAMES: Record<string, string> = {
  path: "Path",
  rect: "Rectangle",
  circle: "Circle",
  ellipse: "Ellipse",
  line: "Line",
  polyline: "Line",
  polygon: "Shape",
};

/** Reads the root `<svg>` element: size, viewBox mapping, then every drawable descendant. */
export function svgToPaths(root: SvgElementLike): SvgImportResult {
  const viewBox = (root.getAttribute("viewBox") ?? "")
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number);
  const hasViewBox =
    viewBox.length === 4 && viewBox.every(Number.isFinite) && (viewBox[2] ?? 0) > 0 && (viewBox[3] ?? 0) > 0;
  const [vx = 0, vy = 0, vw = 0, vh = 0] = hasViewBox ? viewBox : [];
  const width = num(root, "width", hasViewBox ? vw : 300) || 300;
  const height = num(root, "height", hasViewBox ? vh : 150) || 150;
  let base: Mat = [1, 0, 0, 1, 0, 0];
  if (hasViewBox) {
    // preserveAspectRatio defaults to xMidYMid meet.
    const scale = Math.min(width / vw, height / vh);
    base = [
      scale,
      0,
      0,
      scale,
      (width - vw * scale) / 2 - vx * scale,
      (height - vh * scale) / 2 - vy * scale,
    ];
  }
  const paths: ImportedPath[] = [];
  let skipped = 0;
  const visit = (el: SvgElementLike, parentMatrix: Mat, parentStyle: Style, inDefs: boolean) => {
    const tag = el.tagName.toLowerCase().replace(/^svg:/, "");
    if (
      [
        "defs",
        "clippath",
        "mask",
        "symbol",
        "pattern",
        "lineargradient",
        "radialgradient",
        "filter",
        "style",
        "title",
        "desc",
        "metadata",
      ].includes(tag)
    ) {
      return;
    }
    const style = readStyle(el, parentStyle);
    if (style.hidden || inDefs) return;
    const matrix =
      el === root ? parentMatrix : multiply(parentMatrix, parseTransform(el.getAttribute("transform")));
    if (tag === "g" || tag === "svg" || tag === "a") {
      for (let i = 0; i < el.children.length; i++) {
        const child = el.children[i];
        if (child) visit(child, matrix, style, inDefs);
      }
      return;
    }
    if (paths.length >= MAX_PATHS) {
      skipped++;
      return;
    }
    let segments: PathSegment[] | null;
    try {
      segments = shapeSegments(el);
    } catch {
      segments = null;
    }
    if (!segments || segments.length < 2) {
      skipped++;
      return;
    }
    const fillColor = parseColor(style.fill);
    const strokeColor = parseColor(style.stroke);
    const flatFill = fillColor === "gradient" ? "#9a8f84" : fillColor;
    const flatStroke = strokeColor === "gradient" ? "#9a8f84" : strokeColor;
    if (fillColor === "gradient" || strokeColor === "gradient") skipped++;
    const scale = Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]));
    const isLine = tag === "line" || tag === "polyline";
    const fill = !isLine && flatFill && flatFill !== "none" ? withAlpha(flatFill, style.fillOpacity) : null;
    const stroke =
      flatStroke && flatStroke !== "none" && style.strokeWidth > 0
        ? {
            color: withAlpha(flatStroke, style.strokeOpacity),
            width: Math.round(style.strokeWidth * scale * 100) / 100,
            join: style.join,
            cap: style.cap,
          }
        : null;
    if (!fill && !stroke) return;
    paths.push({
      name: el.getAttribute("id")?.slice(0, 120) || NAMES[tag] || "Path",
      segments: roundSegments(transformSegments(segments, matrix)),
      fill,
      fillRule: style.fillRule,
      stroke,
      opacity: Math.round(style.opacity * 1000) / 1000,
    });
  };
  visit(root, base, ROOT_STYLE, false);
  return { width, height, paths, skipped };
}
