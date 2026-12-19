/**
 * Point editing model for paths and polygons: the node's geometry as editable anchors, and the
 * properties to write back after an edit.
 */
import {
  anchorsFromSegments,
  roundSegments,
  segmentsFromAnchors,
  type SceneNode,
  type SubPath,
} from "@toonix/core";

export type PointEditable = Extract<SceneNode, { type: "path" | "polygon" }>;

export function isPointEditable(node: SceneNode): node is PointEditable {
  return node.type === "path" || node.type === "polygon";
}

/** The node's points as anchors (polygons have no curve handles). */
export function editableAnchors(node: PointEditable): SubPath[] {
  if (node.type === "path") return anchorsFromSegments(node.segments);
  const anchors = [];
  for (let i = 0; i + 1 < node.points.length; i += 2) {
    anchors.push({ x: node.points[i] ?? 0, y: node.points[i + 1] ?? 0, in: null, out: null });
  }
  return [{ anchors, closed: node.closed }];
}

/**
 * Properties that store edited anchors back on the node, or null when too few points are left to
 * keep the object (the caller deletes it instead).
 */
export function anchorsToProps(
  node: PointEditable,
  paths: readonly SubPath[],
): Record<string, unknown> | null {
  if (node.type === "path") {
    const segments = roundSegments(segmentsFromAnchors(paths));
    return segments.length >= 2 ? { segments } : null;
  }
  const path = paths[0];
  if (!path || path.anchors.length < 2) return null;
  const round = (v: number) => Math.round(v * 100) / 100 || 0;
  return {
    points: path.anchors.flatMap((a) => [round(a.x), round(a.y)]),
    closed: path.closed && path.anchors.length >= 3,
  };
}

export function cloneAnchors(paths: readonly SubPath[]): SubPath[] {
  return paths.map((p) => ({
    closed: p.closed,
    anchors: p.anchors.map((a) => ({ ...a, in: a.in && { ...a.in }, out: a.out && { ...a.out } })),
  }));
}
