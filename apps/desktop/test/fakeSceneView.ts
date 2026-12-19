/**
 * Stand-in for the Pixi view in jsdom (which has no WebGL). Records what the canvas controller asks it
 * to draw so tests can check the scene and overlay without pixels.
 */
import type { Camera } from "@toonix/engine";
import type { OverlayInput, SceneInput } from "@toonix/engine/pixi";

export class FakeSceneView {
  static instances: FakeSceneView[] = [];
  scene: SceneInput | null = null;
  overlay: OverlayInput | null = null;
  camera: Camera | null = null;
  size = { width: 0, height: 0 };
  destroyed = false;

  static create(_host: HTMLElement, width: number, height: number): Promise<FakeSceneView> {
    const view = new FakeSceneView();
    view.size = { width, height };
    FakeSceneView.instances.push(view);
    return Promise.resolve(view);
  }

  static get current(): FakeSceneView | undefined {
    return FakeSceneView.instances.filter((v) => !v.destroyed).at(-1);
  }

  setScene(input: SceneInput): void {
    this.scene = input;
  }
  setCamera(camera: Camera): void {
    this.camera = camera;
  }
  setOverlay(input: OverlayInput): void {
    this.overlay = input;
  }
  resize(width: number, height: number): void {
    this.size = { width, height };
  }
  destroy(): void {
    this.destroyed = true;
  }
}
