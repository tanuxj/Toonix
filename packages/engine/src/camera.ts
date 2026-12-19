/**
 * The editor camera: how world (scene) units map to screen pixels in the canvas element.
 *   screen = world * zoom + (x, y)
 * Everything that deals with pointer positions converts through here; nothing else knows about
 * screen pixels.
 */
import type { Mat, Point, Rect } from "@toonix/core";

export interface Camera {
  zoom: number;
  x: number;
  y: number;
}

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 64;
/** Steps used by zoom in / zoom out, like most design tools. */
export const ZOOM_STEPS = [
  0.02, 0.05, 0.1, 0.125, 0.25, 0.333, 0.5, 0.667, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64,
];

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function screenFromWorld(camera: Camera): Mat {
  return [camera.zoom, 0, 0, camera.zoom, camera.x, camera.y];
}

export function toScreen(camera: Camera, p: Point): Point {
  return { x: p.x * camera.zoom + camera.x, y: p.y * camera.zoom + camera.y };
}

export function toWorld(camera: Camera, p: Point): Point {
  return { x: (p.x - camera.x) / camera.zoom, y: (p.y - camera.y) / camera.zoom };
}

/** Zooms to `zoom` keeping the world point under `screenPoint` where it is. */
export function zoomAround(camera: Camera, screenPoint: Point, zoom: number): Camera {
  const z = clampZoom(zoom);
  const world = toWorld(camera, screenPoint);
  return { zoom: z, x: screenPoint.x - world.x * z, y: screenPoint.y - world.y * z };
}

export function nextZoomStep(zoom: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_STEPS.find((s) => s > zoom * 1.001) ?? MAX_ZOOM;
  return [...ZOOM_STEPS].reverse().find((s) => s < zoom * 0.999) ?? MIN_ZOOM;
}

/** A camera that shows `rect` centred in a `width` x `height` view with `padding` px around it. */
export function fitRect(
  rect: Rect,
  width: number,
  height: number,
  padding: number,
  maxZoom = MAX_ZOOM,
): Camera {
  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  const zoom = clampZoom(
    Math.min(maxZoom, Math.max(1, width - padding * 2) / w, Math.max(1, height - padding * 2) / h),
  );
  return {
    zoom,
    x: width / 2 - (rect.x + w / 2) * zoom,
    y: height / 2 - (rect.y + h / 2) * zoom,
  };
}

/** The world rectangle visible in a `width` x `height` view. */
export function visibleWorld(camera: Camera, width: number, height: number): Rect {
  const a = toWorld(camera, { x: 0, y: 0 });
  return { x: a.x, y: a.y, width: width / camera.zoom, height: height / camera.zoom };
}
