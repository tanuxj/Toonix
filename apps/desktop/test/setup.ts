import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// jsdom has no WebGL: the canvas draws into a recording stand-in instead of Pixi.
vi.mock("@toonix/engine/pixi", async () => {
  const { FakeSceneView } = await import("./fakeSceneView");
  return { PixiSceneView: FakeSceneView };
});

// jsdom has no ResizeObserver. Report a fixed, realistic size so layout code can run.
class FixedResizeObserver {
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe(target: Element): void {
    const entry = { target, contentRect: { width: 800, height: 500 } } as unknown as ResizeObserverEntry;
    this.callback([entry], this);
  }
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver = FixedResizeObserver;

// jsdom has no hit testing; nothing is "under" a point (drops and track changes need real layout).
if (typeof document.elementFromPoint !== "function") document.elementFromPoint = () => null;

// jsdom has no 2D canvas (it logs "not implemented"); text measurement falls back to estimates.
HTMLCanvasElement.prototype.getContext = () => null;

afterEach(async () => {
  cleanup();
  localStorage.clear();
  const { FakeSceneView } = await import("./fakeSceneView");
  FakeSceneView.instances = [];
});
