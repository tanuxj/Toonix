import { PanelLeftClose, PanelRightClose } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useShortcut } from "../../app/shortcuts";
import { LAYOUT_LIMITS, fitPanels, useLayout } from "../../stores/layout";
import { requireEditor, useDocument } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { IconButton } from "../../ui/Button";
import { Splitter } from "../../ui/Splitter";
import { AssetsPanel } from "../assets/AssetsPanel";
import {
  arrangeSelection,
  deselectOrLeaveGroup,
  duplicateSelection,
  groupSelection,
  selectAll,
  ungroupSelection,
} from "../canvas/canvasActions";
import { useCanvasSession } from "../canvas/canvasState";
import { CanvasViewport } from "../canvas/CanvasViewport";
import { copySelection, cutSelection, pasteClipboard, useClipboard } from "../canvas/clipboard";
import { CharactersPanel } from "../characters/CharactersPanel";
import {
  toggleGrid,
  toggleSnapToObjects,
  zoom100,
  zoomFit,
  zoomIn,
  zoomOut,
  zoomSelection,
} from "../canvas/viewMenu";
import { Inspector } from "./Inspector";
import { LayersPanel } from "./LayersPanel";
import { ScenesPanel } from "./ScenesPanel";
import { addScene, deleteSelectedObjects, stepScene } from "./sceneActions";
import { Timeline } from "../timeline/Timeline";
import "./studio.css";

function useWorkspaceShortcuts() {
  const layout = useLayout();
  const studio = useStudio();
  const duration = useDocument((d) =>
    studio.activeSceneId ? (d.scenes[studio.activeSceneId]?.durationFrames ?? 1) : 1,
  );
  const last = duration - 1;
  useShortcut("view.left", () => {
    layout.toggle("left");
  });
  useShortcut("view.right", () => {
    layout.toggle("right");
  });
  useShortcut("view.timeline", () => {
    layout.toggle("timeline");
  });
  useShortcut("view.focus", layout.toggleAll);
  useShortcut("scene.new", () => {
    addScene(studio.activeSceneId ?? undefined);
  });
  useShortcut("scene.previous", () => {
    stepScene(-1);
  });
  useShortcut("scene.next", () => {
    stepScene(1);
  });
  useShortcut("edit.delete", studio.selectedNodeIds.length > 0 ? deleteSelectedObjects : null);
  const scope = useCanvasSession((s) => s.scope);
  const hasSelection = studio.selectedNodeIds.length > 0;
  useShortcut(
    "edit.deselect",
    hasSelection || scope !== null || studio.editingCharacterId !== null ? deselectOrLeaveGroup : null,
  );
  useShortcut("edit.selectAll", selectAll);
  useShortcut("edit.duplicate", hasSelection ? duplicateSelection : null);
  useShortcut("edit.copy", hasSelection ? copySelection : null);
  useShortcut("edit.cut", hasSelection ? cutSelection : null);
  const clip = useClipboard((s) => s.clip);
  useShortcut(
    "edit.paste",
    clip
      ? () => {
          pasteClipboard();
        }
      : null,
  );
  useShortcut("arrange.group", hasSelection ? groupSelection : null);
  useShortcut("arrange.ungroup", hasSelection ? ungroupSelection : null);
  useShortcut(
    "arrange.front",
    hasSelection
      ? () => {
          arrangeSelection("front");
        }
      : null,
  );
  useShortcut(
    "arrange.forward",
    hasSelection
      ? () => {
          arrangeSelection("forward");
        }
      : null,
  );
  useShortcut(
    "arrange.backward",
    hasSelection
      ? () => {
          arrangeSelection("backward");
        }
      : null,
  );
  useShortcut(
    "arrange.back",
    hasSelection
      ? () => {
          arrangeSelection("back");
        }
      : null,
  );
  useShortcut("view.zoomIn", zoomIn);
  useShortcut("view.zoomOut", zoomOut);
  useShortcut("view.zoomFit", zoomFit);
  useShortcut("view.zoom100", zoom100);
  useShortcut("view.zoomSelection", zoomSelection);
  useShortcut("view.grid", toggleGrid);
  useShortcut("view.snap", toggleSnapToObjects);
  useShortcut("timeline.prevFrame", () => {
    studio.setFrame(Math.max(0, studio.frame - 1));
  });
  useShortcut("timeline.nextFrame", () => {
    studio.setFrame(Math.min(last, studio.frame + 1));
  });
  useShortcut("timeline.start", () => {
    studio.setFrame(0);
  });
  useShortcut("timeline.end", () => {
    studio.setFrame(last);
  });
}

/**
 * The Animation Studio layout: scenes/layers on the left, canvas in the middle, inspector on the right,
 * timeline below. Every region except the canvas can be resized and hidden; sizes persist per user.
 */
function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, []);
  return [ref, size] as const;
}

export function AnimationWorkspace() {
  const layout = useLayout();
  useWorkspaceShortcuts();
  // Keep the editor reference alive for this render tree (throws if no project, by design).
  requireEditor();
  const [workspaceRef, area] = useElementSize<HTMLDivElement>();
  const fit = fitPanels({ ...layout, width: area.width, height: area.height });

  return (
    <div className="workspace" ref={workspaceRef}>
      <div className="workspace-main">
        {layout.leftOpen && (
          <>
            <aside className="side-panel" style={{ width: fit.left }} aria-label="Scenes and layers">
              <header className="panel-header panel-header--tabs">
                <div className="panel-tabs" role="tablist" aria-label="Left panel">
                  {(
                    [
                      ["story", "Scenes"],
                      ["assets", "Assets"],
                      ["characters", "Characters"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      id={`left-tab-${id}`}
                      aria-selected={layout.leftTab === id}
                      aria-controls="left-tab-panel"
                      className={`panel-tab${layout.leftTab === id ? " is-active" : ""}`}
                      onClick={() => {
                        layout.setLeftTab(id);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <span className="panel-header-spacer" />
                <IconButton
                  size="sm"
                  icon={PanelLeftClose}
                  label="Hide panel"
                  shortcut="Mod+Shift+L"
                  onClick={() => {
                    layout.toggle("left");
                  }}
                />
              </header>
              <div
                className="side-panel-body"
                id="left-tab-panel"
                role="tabpanel"
                aria-labelledby={`left-tab-${layout.leftTab}`}
              >
                {layout.leftTab === "story" ? (
                  <>
                    <ScenesPanel />
                    <LayersPanel />
                  </>
                ) : layout.leftTab === "assets" ? (
                  <AssetsPanel />
                ) : (
                  <CharactersPanel />
                )}
              </div>
            </aside>
            <Splitter
              orientation="vertical"
              label="Resize scenes and layers panel"
              size={fit.left}
              min={LAYOUT_LIMITS.left.min}
              max={LAYOUT_LIMITS.left.max}
              direction={1}
              onResize={(size) => {
                layout.setSize("left", size);
              }}
              onReset={() => {
                layout.resetSize("left");
              }}
            />
          </>
        )}
        <CanvasViewport />
        {layout.rightOpen && (
          <>
            <Splitter
              orientation="vertical"
              label="Resize inspector"
              size={fit.right}
              min={LAYOUT_LIMITS.right.min}
              max={LAYOUT_LIMITS.right.max}
              direction={-1}
              onResize={(size) => {
                layout.setSize("right", size);
              }}
              onReset={() => {
                layout.resetSize("right");
              }}
            />
            <aside className="side-panel" style={{ width: fit.right }} aria-label="Inspector">
              <header className="panel-header">
                <h2 className="panel-title">Inspector</h2>
                <span className="panel-header-spacer" />
                <IconButton
                  size="sm"
                  icon={PanelRightClose}
                  label="Hide inspector"
                  shortcut="Mod+Shift+P"
                  onClick={() => {
                    layout.toggle("right");
                  }}
                />
              </header>
              <div className="side-panel-body">
                <Inspector />
              </div>
            </aside>
          </>
        )}
      </div>
      {layout.timelineOpen && (
        <>
          <Splitter
            orientation="horizontal"
            label="Resize timeline"
            size={fit.timeline}
            min={LAYOUT_LIMITS.timeline.min}
            max={LAYOUT_LIMITS.timeline.max}
            direction={-1}
            onResize={(size) => {
              layout.setSize("timeline", size);
            }}
            onReset={() => {
              layout.resetSize("timeline");
            }}
          />
          <section className="timeline-region" style={{ height: fit.timeline }} aria-label="Timeline">
            <Timeline />
          </section>
        </>
      )}
    </div>
  );
}
