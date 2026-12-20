/**
 * The simple characters a story plan makes: a person or a four-legged animal drawn from plain shapes
 * (head, face, body, limbs), then rigged with a ready-made skeleton so walk, run, wave and the other
 * motions work. They are ordinary library characters: the user can redraw any part or add their own.
 *
 * Character space: the origin is between the feet, y grows downward, so the body stands at negative y.
 * A person is about 300 units tall, facing the viewer; an animal faces right.
 */
import type { PayloadOf } from "./commands/registry.js";
import type { SkeletonTemplate } from "./rig.js";
import type { PlanLook } from "./schema.js";

type Shape = PayloadOf<"node.create">["shape"];

export interface CastPart {
  name: string;
  x: number;
  y: number;
  rotation?: number;
  shape: Shape;
}

const rect = (
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
  fill: string,
  cornerRadius: number,
): CastPart => ({ name, x, y, shape: { type: "rect", width, height, cornerRadius, fill } });

const ellipse = (name: string, cx: number, cy: number, rx: number, ry: number, fill: string): CastPart => ({
  name,
  x: cx,
  y: cy,
  shape: { type: "ellipse", radiusX: rx, radiusY: ry, fill },
});

const INK = "#1f1f24";
const MOUTH = "#8b3a3a";

export function castParts(kind: "person" | "animal", look: PlanLook): CastPart[] {
  const skin = look.skin ?? (kind === "person" ? "#f2c9a0" : "#c9925a");
  const hair = look.hair ?? "#4a3326";
  const top = look.top ?? "#4f8fe0";
  const bottom = look.bottom ?? "#3b4a6b";
  if (kind === "animal") {
    return [
      rect("Leg back L", -64, -96, 18, 96, skin, 8),
      rect("Leg back R", -40, -96, 18, 96, skin, 8),
      {
        name: "Tail",
        x: -92,
        y: -128,
        rotation: 25,
        shape: { type: "ellipse", radiusX: 9, radiusY: 30, fill: top },
      },
      ellipse("Body", 0, -112, 84, 48, skin),
      rect("Leg front L", 36, -96, 18, 96, skin, 8),
      rect("Leg front R", 60, -96, 18, 96, skin, 8),
      ellipse("Head", 98, -152, 40, 36, skin),
      ellipse("Ear", 84, -184, 11, 20, top),
      ellipse("Eye", 112, -160, 5, 6, INK),
      ellipse("Mouth", 130, -142, 8, 4, MOUTH),
    ];
  }
  return [
    rect("Leg L", -27, -118, 24, 116, bottom, 10),
    rect("Leg R", 3, -118, 24, 116, bottom, 10),
    ellipse("Foot L", -15, -4, 19, 8, INK),
    ellipse("Foot R", 15, -4, 19, 8, INK),
    rect("Body", -34, -216, 68, 112, top, 22),
    rect("Arm L", -58, -208, 22, 94, top, 11),
    rect("Arm R", 36, -208, 22, 94, top, 11),
    ellipse("Hand L", -47, -108, 11, 11, skin),
    ellipse("Hand R", 47, -108, 11, 11, skin),
    ellipse("Head", 0, -258, 40, 44, skin),
    ellipse("Hair", 0, -283, 42, 24, hair),
    ellipse("Eye L", -14, -262, 5, 6, INK),
    ellipse("Eye R", 14, -262, 5, 6, INK),
    ellipse("Mouth", 0, -240, 9, 4, MOUTH),
  ];
}

export const CAST_SKELETON: Record<"person" | "animal", SkeletonTemplate> = {
  person: "person",
  animal: "fourLegged",
};

/** How tall a cast member stands at scale 1, in character units, for placing it in a scene. */
export const CAST_HEIGHT: Record<"person" | "animal", number> = { person: 300, animal: 200 };
