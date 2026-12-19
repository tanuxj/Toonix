import type { SceneId } from "@toonix/core";
import { Plus } from "lucide-react";
import { useState } from "react";
import { useDocument } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { IconButton } from "../../ui/Button";
import { openMenu } from "../../ui/overlays";
import { addScene, deleteScene, moveScene, renameScene } from "./sceneActions";

function SceneRow({ sceneId, index, total }: { sceneId: SceneId; index: number; total: number }) {
  const scene = useDocument((d) => d.scenes[sceneId]);
  const fps = useDocument((d) => d.settings.fps);
  const active = useStudio((s) => s.activeSceneId === sceneId);
  const setActive = useStudio((s) => s.setActiveScene);
  const [editing, setEditing] = useState(false);
  if (!scene) return null;

  const menu = (x: number, y: number) => {
    openMenu({
      x,
      y,
      items: [
        {
          label: "Rename",
          shortcut: "F2",
          onSelect: () => {
            setEditing(true);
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
          label: "Move up",
          disabled: index === 0,
          onSelect: () => {
            moveScene(sceneId, -1);
          },
        },
        {
          label: "Move down",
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
      className={`list-row scene-row${active ? " is-selected" : ""}`}
      aria-selected={active}
      role="option"
      tabIndex={active ? 0 : -1}
      onClick={() => {
        setActive(sceneId);
      }}
      onDoubleClick={() => {
        setEditing(true);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        setActive(sceneId);
        menu(e.clientX, e.clientY);
      }}
      onKeyDown={(e) => {
        if (editing) return;
        if (e.key === "F2") {
          e.preventDefault();
          setEditing(true);
        } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
          e.preventDefault();
          moveScene(sceneId, e.key === "ArrowUp" ? -1 : 1);
        }
      }}
    >
      <span className="scene-index tabular">{index + 1}</span>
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
        <span className="list-row-label">{scene.name}</span>
      )}
      <span className="list-row-meta tabular">{(scene.durationFrames / fps).toFixed(1)}s</span>
    </li>
  );
}

export function ScenesPanel() {
  const order = useDocument((d) => d.sceneOrder);
  return (
    <section className="panel-section" aria-labelledby="scenes-title">
      <header className="panel-section-header">
        <h2 id="scenes-title" className="panel-section-title">
          Scenes
        </h2>
        <IconButton
          size="sm"
          icon={Plus}
          label="New scene"
          shortcut="Mod+Shift+N"
          onClick={() => {
            addScene();
          }}
        />
      </header>
      <ul className="list" role="listbox" aria-label="Scenes">
        {order.map((id, i) => (
          <SceneRow key={id} sceneId={id} index={i} total={order.length} />
        ))}
      </ul>
    </section>
  );
}
