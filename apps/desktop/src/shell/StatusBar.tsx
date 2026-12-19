import { ChevronUp, PanelBottom, PanelLeft, PanelRight } from "lucide-react";
import { useLayout } from "../stores/layout";
import { useDocument } from "../stores/session";
import { useStudio } from "../stores/studio";
import { useCanvasSession } from "../features/canvas/canvasState";
import { openViewMenu } from "../features/canvas/viewMenu";
import { IconButton } from "../ui/Button";
import { formatTimecode } from "../app/time";
import { useWorkspace } from "../app/workspaces";
import { storyStartOf, storyTimeline } from "@toonix/core";

export { formatTimecode };

/** Bottom bar for the open project: scene, playhead, canvas size, zoom and panel toggles. */
export function StatusBar() {
  const activeSceneId = useStudio((s) => s.activeSceneId);
  const frame = useStudio((s) => s.frame);
  const selected = useStudio((s) => s.selectedNodeIds.length);
  const settings = useDocument((d) => d.settings);
  const scene = useDocument((d) => (activeSceneId ? d.scenes[activeSceneId] : undefined));
  const zoom = useCanvasSession((s) => s.zoom);
  const layout = useLayout();
  const workspace = useWorkspace((w) => w.current);
  const position = useDocument((d) => (activeSceneId ? d.sceneOrder.indexOf(activeSceneId) : -1));
  const sceneCount = useDocument((d) => d.sceneOrder.length);
  const storyStart = useDocument((d) =>
    activeSceneId ? (storyStartOf(storyTimeline(d), activeSceneId) ?? 0) : 0,
  );

  return (
    <footer className="statusbar">
      <div className="statusbar-group">
        {scene && (
          <span>
            {scene.name} · {(scene.durationFrames / settings.fps).toFixed(1)} s
            {sceneCount > 1 && ` · scene ${String(position + 1)} of ${String(sceneCount)}`}
          </span>
        )}
        {selected > 0 && <span>{selected === 1 ? "1 object selected" : `${selected} objects selected`}</span>}
      </div>
      <div className="statusbar-group">
        <span className="tabular" title="Playhead (minutes:seconds:frames)">
          {formatTimecode(frame, settings.fps)} · frame {frame}
        </span>
        {sceneCount > 1 && (
          <span className="tabular" title="Where the playhead is in the whole story">
            story {formatTimecode(storyStart + frame, settings.fps)}
          </span>
        )}
        <span>
          {settings.width} × {settings.height} · {settings.fps} fps
        </span>
        {workspace === "animation" && (
          <>
            <button
              type="button"
              className="statusbar-zoom tabular"
              aria-label={`Zoom ${Math.round(zoom * 100)}%. View options`}
              aria-haspopup="menu"
              onClick={(e) => {
                openViewMenu(e.currentTarget);
              }}
            >
              {Math.round(zoom * 100)}%
              <ChevronUp className="tx-icon" aria-hidden />
            </button>
            <span className="statusbar-divider" aria-hidden />
            <IconButton
              size="sm"
              icon={PanelLeft}
              label={layout.leftOpen ? "Hide scenes and layers" : "Show scenes and layers"}
              shortcut="Mod+Shift+L"
              active={layout.leftOpen}
              onClick={() => {
                layout.toggle("left");
              }}
            />
            <IconButton
              size="sm"
              icon={PanelBottom}
              label={layout.timelineOpen ? "Hide timeline" : "Show timeline"}
              shortcut="Mod+Shift+T"
              active={layout.timelineOpen}
              onClick={() => {
                layout.toggle("timeline");
              }}
            />
            <IconButton
              size="sm"
              icon={PanelRight}
              label={layout.rightOpen ? "Hide inspector" : "Show inspector"}
              shortcut="Mod+Shift+P"
              active={layout.rightOpen}
              onClick={() => {
                layout.toggle("right");
              }}
            />
          </>
        )}
      </div>
    </footer>
  );
}
