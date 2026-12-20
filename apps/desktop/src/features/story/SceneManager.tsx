/**
 * The story's scenes in order, as cards: drag the grip (or Alt+Up/Down) to reorder, double-click to
 * open a scene in the Animation workspace, right-click for rename, duplicate and delete.
 */
import { storyTimeline, type SceneId } from "@toonix/core";
import { ArrowRightLeft, Clapperboard, Copy, GripVertical, Plus, Users } from "lucide-react";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { formatTimecode } from "../../app/time";
import { requireEditor, useDocument } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { IconButton } from "../../ui/Button";
import { openMenu, toast } from "../../ui/overlays";
import { addScene, deleteScene, moveScene, renameScene } from "../studio/sceneActions";
import { StoryPlanButton } from "../storyplan/PlanEntry";
import { openScene, pauseStory } from "./storyState";

export function duplicateScene(sceneId: SceneId): void {
  const result = requireEditor().execute("scene.duplicate", { sceneId });
  if (!result.ok) toast("error", result.error.message);
  else useStudio.getState().setActiveScene(result.value.sceneId);
}

function SceneCard({
  sceneId,
  index,
  total,
  onGrip,
  dragging,
  drop,
}: {
  sceneId: SceneId;
  index: number;
  total: number;
  onGrip: (e: ReactPointerEvent<HTMLElement>, index: number) => void;
  dragging: boolean;
  /** Where a dragged scene would land: before or after this card. */
  drop: "before" | "after" | null;
}) {
  const scene = useDocument((d) => d.scenes[sceneId]);
  const fps = useDocument((d) => d.settings.fps);
  const lines = useDocument(
    (d) => d.script.blocks.filter((b) => b.sceneId === sceneId && b.kind !== "heading").length,
  );
  const active = useStudio((s) => s.activeSceneId === sceneId);
  const [editing, setEditing] = useState(false);
  if (!scene) return null;
  const cast = new Set(
    Object.values(scene.nodes).flatMap((n) => (n.type === "character" ? [n.characterId] : [])),
  ).size;
  const background = scene.background.kind === "solid" ? scene.background.color : "#ffffff";

  const menu = (x: number, y: number) => {
    openMenu({
      x,
      y,
      items: [
        {
          label: "Open in Animation",
          onSelect: () => {
            openScene(sceneId);
          },
        },
        {
          label: "Rename",
          shortcut: "F2",
          onSelect: () => {
            setEditing(true);
          },
        },
        {
          label: "Duplicate",
          onSelect: () => {
            duplicateScene(sceneId);
          },
        },
        {
          label: "New scene after",
          onSelect: () => {
            addScene(sceneId);
          },
        },
        { kind: "separator" },
        {
          label: "Move earlier",
          disabled: index === 0,
          onSelect: () => {
            moveScene(sceneId, -1);
          },
        },
        {
          label: "Move later",
          disabled: index === total - 1,
          onSelect: () => {
            moveScene(sceneId, 1);
          },
        },
        { kind: "separator" },
        {
          label: "Delete scene",
          danger: true,
          disabled: total <= 1,
          onSelect: () => void deleteScene(sceneId),
        },
      ],
    });
  };

  return (
    <li
      className={`scene-card${active ? " is-selected" : ""}${dragging ? " is-dragging" : ""}${drop ? ` is-drop-${drop}` : ""}`}
      role="option"
      aria-selected={active}
      aria-label={`Scene ${String(index + 1)}: ${scene.name}`}
      tabIndex={active ? 0 : -1}
      data-scene-index={index}
      onClick={() => {
        pauseStory();
        useStudio.getState().setActiveScene(sceneId);
      }}
      onDoubleClick={() => {
        openScene(sceneId);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        useStudio.getState().setActiveScene(sceneId);
        menu(e.clientX, e.clientY);
      }}
      onKeyDown={(e) => {
        if (editing) return;
        if (e.key === "F2") {
          e.preventDefault();
          setEditing(true);
        } else if (e.key === "Enter") {
          e.preventDefault();
          openScene(sceneId);
        } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
          e.preventDefault();
          moveScene(sceneId, e.key === "ArrowUp" ? -1 : 1);
        }
      }}
    >
      <span
        className="scene-card-grip"
        aria-hidden
        title="Drag to reorder"
        onPointerDown={(e) => {
          onGrip(e, index);
        }}
      >
        <GripVertical className="tx-icon" />
      </span>
      <span className="scene-card-swatch" style={{ background }} aria-hidden>
        {index + 1}
      </span>
      <span className="scene-card-body">
        {editing ? (
          <input
            className="tx-input list-row-input"
            defaultValue={scene.name}
            aria-label="Scene name"
            maxLength={120}
            autoFocus
            onFocus={(e) => {
              e.currentTarget.select();
            }}
            onClick={(e) => {
              e.stopPropagation();
            }}
            onBlur={(e) => {
              const value = e.currentTarget.value.trim();
              if (value && value !== scene.name) renameScene(sceneId, value);
              setEditing(false);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                e.currentTarget.value = scene.name;
                e.currentTarget.blur();
              }
            }}
          />
        ) : (
          <span className="scene-card-name">{scene.name}</span>
        )}
        <span className="scene-card-meta">
          <span className="tabular">{(scene.durationFrames / fps).toFixed(1)}s</span>
          {index > 0 && scene.transitionIn.kind !== "cut" && (
            <span title={`${scene.transitionIn.kind === "fade" ? "Fades" : "Dissolves"} in`}>
              <ArrowRightLeft className="tx-icon" aria-hidden /> {scene.transitionIn.kind}
            </span>
          )}
          {cast > 0 && (
            <span title="Characters placed">
              <Users className="tx-icon" aria-hidden /> {cast}
            </span>
          )}
          {lines > 0 && (
            <span title="Script lines">
              <Clapperboard className="tx-icon" aria-hidden /> {lines}
            </span>
          )}
        </span>
      </span>
      <IconButton
        size="sm"
        icon={Copy}
        label={`Duplicate ${scene.name}`}
        className="scene-card-action"
        onClick={(e) => {
          e.stopPropagation();
          duplicateScene(sceneId);
        }}
      />
    </li>
  );
}

export function SceneManager() {
  const order = useDocument((d) => d.sceneOrder);
  const total = useDocument((d) => storyTimeline(d).totalFrames);
  const fps = useDocument((d) => d.settings.fps);
  const list = useRef<HTMLOListElement>(null);
  /** `at` is the gap the scene would be dropped into (0 = before the first card). */
  const [drag, setDrag] = useState<{ from: number; at: number } | null>(null);

  const onGrip = (e: ReactPointerEvent<HTMLElement>, from: number) => {
    e.preventDefault();
    e.stopPropagation();
    const el = list.current;
    if (!el) return;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    let at = from;
    setDrag({ from, at });
    const move = (ev: PointerEvent) => {
      const cards = [...el.querySelectorAll<HTMLElement>("[data-scene-index]")];
      at = cards.length;
      for (const [i, card] of cards.entries()) {
        const r = card.getBoundingClientRect();
        if (ev.clientY < r.top + r.height / 2) {
          at = i;
          break;
        }
      }
      setDrag({ from, at });
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      setDrag(null);
      const sceneId = requireEditor().document.sceneOrder[from];
      const to = at > from ? at - 1 : at;
      if (sceneId && to !== from) {
        const result = requireEditor().execute("scene.reorder", { sceneId, toIndex: to });
        if (!result.ok) toast("error", result.error.message);
      }
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  return (
    <section className="scene-manager" aria-labelledby="story-scenes-title">
      <header className="panel-header">
        <h2 id="story-scenes-title" className="panel-title">
          Scenes
        </h2>
        <span className="panel-meta tabular" title="Length of the whole story">
          {order.length} · {formatTimecode(total, fps)}
        </span>
        <StoryPlanButton />
        <IconButton
          size="sm"
          icon={Plus}
          label="New scene"
          shortcut="Mod+Shift+N"
          onClick={() => {
            addScene(useStudio.getState().activeSceneId ?? undefined);
          }}
        />
      </header>
      <ol className="scene-cards" role="listbox" aria-label="Story scenes" ref={list}>
        {order.map((id, i) => (
          <SceneCard
            key={id}
            sceneId={id}
            index={i}
            total={order.length}
            onGrip={onGrip}
            dragging={drag?.from === i}
            drop={
              !drag || drag.at === drag.from || drag.at === drag.from + 1
                ? null
                : drag.at === i
                  ? "before"
                  : drag.at === order.length && i === order.length - 1
                    ? "after"
                    : null
            }
          />
        ))}
      </ol>
    </section>
  );
}
