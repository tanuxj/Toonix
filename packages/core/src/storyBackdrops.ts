/**
 * Ready-made backdrops for story plans: a handful of settings drawn from plain shapes (sky, ground,
 * walls, windows, trees, buildings), so a generated scene is not an empty white frame. Everything is
 * made of ordinary scene objects the user can recolour, move or delete.
 */
import type { PayloadOf } from "./commands/registry.js";
import type { PlanScene } from "./schema.js";

type Shape = PayloadOf<"node.create">["shape"];

export interface BackdropPiece {
  name: string;
  /** Position in the scene: top-left for rectangles, centre for ellipses and polygons. */
  x: number;
  y: number;
  shape: Shape;
}

export interface Backdrop {
  background: string;
  pieces: BackdropPiece[];
}

const rect = (
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
  fill: string,
  cornerRadius = 0,
): BackdropPiece => ({
  name,
  x: Math.round(x),
  y: Math.round(y),
  shape: { type: "rect", width: Math.round(width), height: Math.round(height), fill, cornerRadius },
});

const ellipse = (
  name: string,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  fill: string,
): BackdropPiece => ({
  name,
  x: Math.round(cx),
  y: Math.round(cy),
  shape: { type: "ellipse", radiusX: Math.round(rx), radiusY: Math.round(ry), fill },
});

function cloud(name: string, cx: number, cy: number, size: number): BackdropPiece[] {
  return [
    ellipse(`${name} puff`, cx, cy, size, size * 0.5, "#ffffff"),
    ellipse(`${name} puff`, cx - size * 0.6, cy + size * 0.1, size * 0.6, size * 0.38, "#ffffff"),
    ellipse(`${name} puff`, cx + size * 0.65, cy + size * 0.12, size * 0.55, size * 0.36, "#ffffff"),
  ];
}

function tree(name: string, x: number, groundY: number, h: number, leaves: string): BackdropPiece[] {
  const trunkW = h * 0.12;
  return [
    rect(`${name} trunk`, x - trunkW / 2, groundY - h * 0.45, trunkW, h * 0.45, "#7a5230", 3),
    ellipse(`${name} leaves`, x, groundY - h * 0.65, h * 0.3, h * 0.36, leaves),
  ];
}

/** A tiny deterministic scatter (no randomness, so a plan always draws the same stars). */
const scatter = (i: number, salt: number) => {
  const v = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

export function backdropFor(setting: PlanScene["setting"], W: number, H: number): Backdrop {
  switch (setting) {
    case "plain":
      return { background: "#f6f1e8", pieces: [] };
    case "room":
      return {
        background: "#f3e6d3",
        pieces: [
          rect("Floor", 0, H * 0.74, W, H * 0.26, "#c9a37a"),
          rect("Skirting board", 0, H * 0.72, W, H * 0.025, "#e6d3b8"),
          rect("Window frame", W * 0.62, H * 0.14, W * 0.22, H * 0.32, "#8a6a4f", 6),
          rect("Window glass", W * 0.63, H * 0.16, W * 0.2, H * 0.28, "#bfe3f5"),
          rect("Window bar", W * 0.725, H * 0.16, W * 0.01, H * 0.28, "#8a6a4f"),
          rect("Window bar", W * 0.63, H * 0.295, W * 0.2, H * 0.012, "#8a6a4f"),
          rect("Picture frame", W * 0.15, H * 0.16, W * 0.12, H * 0.17, "#6a4f3a", 4),
          rect("Picture", W * 0.16, H * 0.18, W * 0.1, H * 0.13, "#f1c27d"),
          ellipse("Rug", W * 0.45, H * 0.9, W * 0.26, H * 0.05, "#d98c7a"),
        ],
      };
    case "outdoors_day":
      return {
        background: "#bfe3f5",
        pieces: [
          ellipse("Sun", W * 0.86, H * 0.16, H * 0.07, H * 0.07, "#ffd54a"),
          ...cloud("Cloud", W * 0.2, H * 0.17, H * 0.1),
          ...cloud("Cloud", W * 0.58, H * 0.1, H * 0.08),
          ellipse("Hill", W * 0.28, H * 0.78, W * 0.45, H * 0.14, "#8cc277"),
          ellipse("Hill", W * 0.82, H * 0.8, W * 0.4, H * 0.12, "#80b86c"),
          rect("Ground", 0, H * 0.74, W, H * 0.26, "#7bb661"),
          ...tree("Tree", W * 0.1, H * 0.76, H * 0.42, "#3f8f4a"),
          ...tree("Tree", W * 0.92, H * 0.76, H * 0.36, "#3f8f4a"),
        ],
      };
    case "outdoors_night":
      return {
        background: "#16213e",
        pieces: [
          ellipse("Moon", W * 0.84, H * 0.17, H * 0.07, H * 0.07, "#f4efd0"),
          ...Array.from({ length: 16 }, (_, i) =>
            ellipse(
              "Star",
              W * (0.04 + scatter(i, 1) * 0.92),
              H * (0.04 + scatter(i, 2) * 0.42),
              2 + scatter(i, 3) * 3,
              2 + scatter(i, 3) * 3,
              "#fff6c8",
            ),
          ),
          ellipse("Hill", W * 0.3, H * 0.8, W * 0.5, H * 0.14, "#223a52"),
          rect("Ground", 0, H * 0.75, W, H * 0.25, "#2d4a3e"),
          ...tree("Tree", W * 0.09, H * 0.77, H * 0.42, "#1d3b2f"),
          ...tree("Tree", W * 0.93, H * 0.77, H * 0.36, "#1d3b2f"),
        ],
      };
    case "street": {
      const colors = ["#d9a38b", "#a7b8c9", "#e0c88f", "#b5a2c4"];
      return {
        background: "#bcd9ea",
        pieces: [
          ...[0, 1, 2, 3].flatMap((i) => {
            const bw = W * 0.22;
            const bh = H * (0.34 + scatter(i, 4) * 0.22);
            const bx = i * W * 0.25 + W * 0.01;
            const top = H * 0.7 - bh;
            return [
              rect("Building", bx, top, bw, bh, colors[i] ?? "#d9a38b"),
              ...[0, 1, 2].flatMap((c) =>
                [0, 1, 2].map((r) =>
                  rect(
                    "Window",
                    bx + bw * (0.12 + c * 0.3),
                    top + bh * (0.1 + r * 0.28),
                    bw * 0.2,
                    bh * 0.16,
                    "#f6e7a6",
                  ),
                ),
              ),
            ];
          }),
          rect("Pavement", 0, H * 0.7, W, H * 0.05, "#b9b4ab"),
          rect("Road", 0, H * 0.75, W, H * 0.25, "#4a4d55"),
          ...Array.from({ length: 6 }, (_, i) =>
            rect("Lane mark", W * (0.03 + i * 0.17), H * 0.87, W * 0.09, H * 0.014, "#f4e8a1"),
          ),
        ],
      };
    }
  }
}
