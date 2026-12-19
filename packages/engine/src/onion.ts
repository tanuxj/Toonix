/**
 * Onion skinning: the scene as it is at nearby frames, drawn faintly under the current frame so the
 * animator can see where things come from and go to.
 */
import type { NodeId } from "@toonix/core";
import type { ResolvedNode, ResolvedScene } from "./evaluate.js";

export interface OnionFrame {
  frame: number;
  /** Multiplies the item's opacity. */
  alpha: number;
  /** Colour tint (0xRRGGBB): conventionally warm for the past, cool for the future. */
  tint: number;
}

function sameMatrix(a: readonly number[], b: readonly number[]): boolean {
  return a.every((v, i) => Math.abs(v - (b[i] ?? 0)) < 1e-6);
}

/**
 * Ghost items for each onion frame, keyed `onion:<frame>:<key>` so they never collide with the real
 * ones. Only objects in `include` (and everything inside them) are ghosted; null ghosts everything.
 * Items that sit exactly where they are now are left out, so still objects add no clutter.
 */
export function onionItems(
  evaluateAt: (frame: number) => ResolvedScene,
  current: ResolvedScene,
  frames: readonly OnionFrame[],
  include: ReadonlySet<NodeId> | null,
): ResolvedNode[] {
  const nodes = current.scene.nodes;
  const included = (item: ResolvedNode): boolean => {
    if (!include) return true;
    let id: NodeId | null = item.owner ?? item.node.id;
    while (id !== null) {
      if (include.has(id)) return true;
      id = nodes[id]?.parentId ?? null;
    }
    return false;
  };
  const now = new Map(current.order.map((item) => [item.key, item]));
  const out: ResolvedNode[] = [];
  for (const { frame, alpha, tint } of frames) {
    for (const item of evaluateAt(frame).order) {
      if (item.node.type === "group" || item.node.type === "character" || !item.visible) continue;
      if (!included(item)) continue;
      const present = now.get(item.key);
      if (present && sameMatrix(present.world, item.world) && present.opacity === item.opacity) continue;
      out.push({ ...item, key: `onion:${String(frame)}:${item.key}`, opacity: item.opacity * alpha, tint });
    }
  }
  return out;
}
