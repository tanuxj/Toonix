import { instancesOf } from "@toonix/core";
import type { Camera } from "@toonix/engine";
import { Check, PersonStanding } from "lucide-react";
import { PixiSceneView } from "@toonix/engine/pixi";
import { useEffect, useRef } from "react";
import { useDocument, useEditor } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { useAssetDrag } from "../assets/assetDrag";
import { useCanvasSession } from "./canvasState";
import { CanvasController, activeCanvas } from "./controller";
import { TextEditorOverlay } from "./TextEditor";
import { useTimelineView } from "../timeline/timelineState";
import { ToolRail } from "./ToolRail";
import { finishCharacterEditing } from "./canvasActions";
import { Button } from "../../ui/Button";
import { CharacterModeBar } from "../rig/CharacterModeBar";
import { useRig } from "../rig/rigState";
import "../characters/characters.css";

/** Shown over the canvas while a library character is open: what is being edited, and the way back. */
function CharacterEditBar() {
  const characterId = useStudio((s) => s.editingCharacterId);
  const name = useDocument((d) => (characterId ? d.characters[characterId]?.name : undefined));
  const uses = useDocument((d) => (characterId ? instancesOf(d, characterId).length : 0));
  const mode = useRig((s) => s.mode);
  if (!characterId || name === undefined) return null;
  return (
    <div className="character-edit-bar" role="region" aria-label="Character editing" data-canvas-ui>
      <PersonStanding className="tx-icon" aria-hidden />
      <span className="character-edit-title">Editing {name}</span>
      {mode === "parts" && (
        <span className="character-edit-note">
          {uses === 0
            ? "Not placed in any scene yet"
            : uses === 1
              ? "Changes show where it is placed"
              : `Changes show in all ${String(uses)} places it is used`}
        </span>
      )}
      <span className="character-edit-divider" aria-hidden />
      <CharacterModeBar characterId={characterId} />
      <span className="character-edit-divider" aria-hidden />
      <Button size="sm" variant="primary" icon={Check} onClick={finishCharacterEditing}>
        Done
      </Button>
    </div>
  );
}

function placeLabel(el: HTMLElement | null, camera: Camera, pageWidth: number): void {
  if (!el) return;
  el.style.transform = `translate(${camera.x}px, ${camera.y - 26}px)`;
  el.style.width = `${Math.max(0, pageWidth * camera.zoom)}px`;
}

/**
 * The stage: tool rail plus the canvas region that hosts the Pixi view. The canvas controller owns
 * all interaction; React only mounts it and renders the page label and inline text editor.
 */
export function CanvasViewport() {
  const region = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLDivElement>(null);
  const editor = useEditor();
  const sceneId = useStudio((s) => s.activeSceneId);
  const settings = useDocument((d) => d.settings);
  const sceneName = useDocument((d) => (sceneId ? d.scenes[sceneId]?.name : undefined));
  const dropping = useAssetDrag((s) => s.active && s.overCanvas);
  const rendererError = useCanvasSession((s) => s.rendererError);
  const pointEdit = useCanvasSession((s) => s.pointEdit !== null);
  const editingCharacter = useStudio((s) => s.editingCharacterId !== null);
  const autoKey = useTimelineView((s) => s.autoKey);
  const pageWidth = settings.width;
  const pageWidthRef = useRef(pageWidth);

  useEffect(() => {
    const host = region.current;
    if (!host) return undefined;
    const controller = new CanvasController(host);
    let disposed = false;
    const rect = host.getBoundingClientRect();
    controller.setSize(rect.width, rect.height);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) controller.setSize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(host);
    const offCamera = controller.onCameraChange((camera) => {
      placeLabel(label.current, camera, pageWidthRef.current);
    });
    useCanvasSession.setState({ rendererError: null });
    PixiSceneView.create(host, rect.width, rect.height)
      .then((view) => {
        if (disposed) view.destroy();
        else controller.attachView(view);
      })
      .catch((error: unknown) => {
        console.error("Canvas renderer failed to start:", error);
        if (!disposed) {
          useCanvasSession.setState({
            rendererError:
              "The canvas could not start because this computer's graphics (WebGL) are unavailable.",
          });
        }
      });
    return () => {
      disposed = true;
      observer.disconnect();
      offCamera();
      controller.destroy();
    };
  }, [editor]);

  // The page label follows the page as the camera moves, without re-rendering React.
  useEffect(() => {
    pageWidthRef.current = pageWidth;
    const camera = activeCanvas()?.getCamera();
    if (camera) placeLabel(label.current, camera, pageWidth);
  });

  return (
    <div className="canvas-area">
      <ToolRail />
      <div
        ref={region}
        className={`canvas-region${dropping ? " is-drop-target" : ""}${autoKey && !editingCharacter ? " is-autokey" : ""}`}
        aria-label="Canvas"
        tabIndex={-1}
        data-drop-target="canvas"
        data-testid="canvas"
      >
        <div ref={label} className="canvas-page-label" aria-hidden hidden={editingCharacter}>
          <span>{sceneName}</span>
          <span className="canvas-page-size tabular">
            {settings.width} × {settings.height}
          </span>
        </div>
        <TextEditorOverlay />
        <CharacterEditBar />
        {pointEdit && (
          <div className="point-edit-hint" role="status">
            Drag points and handles · Double-click the path to add a point, a point to curve it · Delete
            removes · Esc when done
          </div>
        )}
        {rendererError && (
          <div className="canvas-error" role="alert">
            {rendererError}
          </div>
        )}
      </div>
    </div>
  );
}
