/**
 * The finished story at the story playhead: each scene seen through its camera, with fades and
 * dissolves between scenes. Read-only; drawn with the same engine as the canvas.
 */
import { storyMomentAt, storyTimeline, type AssetId } from "@toonix/core";
import { fitRect, storyPicture } from "@toonix/engine";
import { PixiSceneView } from "@toonix/engine/pixi";
import { useEffect, useRef, useState } from "react";
import { projectFileUrl } from "../../platform/backend";
import { useAssetFiles } from "../../stores/assets";
import { useDocument, useSession } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { measureText } from "../canvas/measure";
import { storyFrameNow, useStoryView } from "./storyState";

export function StoryPreview() {
  const host = useRef<HTMLDivElement>(null);
  const editor = useSession((s) => s.project?.editor);
  const [failed, setFailed] = useState(false);
  const width = useDocument((d) => d.settings.width);
  const height = useDocument((d) => d.settings.height);

  useEffect(() => {
    const el = host.current;
    if (!el || !editor) return undefined;
    let view: PixiSceneView | null = null;
    let disposed = false;
    let size = { width: el.clientWidth, height: el.clientHeight };

    const assetUrl = (assetId: AssetId): string | null => {
      const asset = editor.document.assets[assetId];
      if (!asset || useAssetFiles.getState().missing.has(asset.file)) return null;
      return projectFileUrl(asset.file);
    };
    const draw = () => {
      if (!view) return;
      const doc = editor.document;
      const { width, height } = doc.settings;
      view.setCamera(fitRect({ x: 0, y: 0, width, height }, size.width, size.height, 0));
      const moment = storyMomentAt(storyTimeline(doc), storyFrameNow(doc));
      const picture = moment ? storyPicture(doc, moment, measureText) : null;
      if (!picture) return;
      view.setScene({
        resolved: picture.resolved,
        page: { width, height, background: picture.background },
        assetUrl,
      });
    };

    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      size = { width: entry.contentRect.width, height: entry.contentRect.height };
      view?.resize(size.width, size.height);
      draw();
    });
    observer.observe(el);
    PixiSceneView.create(el, size.width, size.height)
      .then((v) => {
        if (disposed) {
          v.destroy();
          return;
        }
        view = v;
        draw();
      })
      .catch((error: unknown) => {
        console.error("Story preview failed to start:", error);
        if (!disposed) setFailed(true);
      });
    const offs = [
      editor.subscribe(draw),
      useStoryView.subscribe((s, p) => {
        if (s.playFrame !== p.playFrame || s.playing !== p.playing) draw();
      }),
      useStudio.subscribe((s, p) => {
        if (s.frame !== p.frame || s.activeSceneId !== p.activeSceneId) draw();
      }),
      useAssetFiles.subscribe(draw),
    ];
    return () => {
      disposed = true;
      observer.disconnect();
      for (const off of offs) off();
      view?.destroy();
    };
  }, [editor]);

  return (
    <div
      className="story-preview"
      aria-label="Story preview"
      role="img"
      style={{ aspectRatio: `${String(width)} / ${String(height)}` }}
    >
      <div className="story-preview-stage" ref={host} data-testid="story-preview" />
      {failed && <p className="story-preview-error">The preview needs WebGL, which is unavailable here.</p>}
    </div>
  );
}
