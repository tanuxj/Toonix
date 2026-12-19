import { spaceOf, type NodeId, type NodeSpace, type SceneNode, type SpaceId } from "@toonix/core";
import {
  ChevronDown,
  ChevronRight,
  Circle,
  Eye,
  EyeOff,
  Folder,
  Image,
  Lock,
  LockOpen,
  Pentagon,
  PersonStanding,
  Spline,
  Square,
  Type,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { create } from "zustand";
import { requireEditor, useDocument } from "../../stores/session";
import { spaceIdOf, useStudio } from "../../stores/studio";
import { EmptyState } from "../../ui/fields";
import { openMenu, toast } from "../../ui/overlays";
import {
  arrangeSelection,
  canGroup,
  duplicateSelection,
  groupSelection,
  selectNodes,
  ungroupSelection,
} from "../canvas/canvasActions";
import { detachSelectedCharacter, editPlacedCharacter } from "../canvas/characterActions";
import { deleteSelectedObjects, updateObject } from "./sceneActions";

const TYPE_ICON: Record<SceneNode["type"], LucideIcon> = {
  group: Folder,
  rect: Square,
  ellipse: Circle,
  polygon: Pentagon,
  path: Spline,
  text: Type,
  image: Image,
  svg: Image,
  character: PersonStanding,
};

/** Layers panel view state (not saved in the project): collapsed groups and the row being renamed. */
const useLayerUi = create<{
  collapsed: ReadonlySet<NodeId>;
  renaming: NodeId | null;
  toggle: (id: NodeId) => void;
  rename: (id: NodeId | null) => void;
}>()((set, get) => ({
  collapsed: new Set(),
  renaming: null,
  toggle: (id) => {
    const next = new Set(get().collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    set({ collapsed: next });
  },
  rename: (id) => {
    set({ renaming: id });
  },
}));

interface Row {
  node: SceneNode;
  depth: number;
}

/** Flattens the tree top-most first (the reverse of drawing order), like every layers panel. */
export function flattenLayers(scene: NodeSpace, collapsed: ReadonlySet<NodeId> = new Set()): Row[] {
  const rows: Row[] = [];
  const visit = (ids: readonly NodeId[], depth: number) => {
    for (const id of [...ids].reverse()) {
      const node = scene.nodes[id];
      if (!node) continue;
      rows.push({ node, depth });
      if (node.type === "group" && !collapsed.has(id)) visit(node.children, depth + 1);
    }
  };
  visit(scene.rootIds, 0);
  return rows;
}

type DropPlace = "above" | "below" | "inside";
interface DropTarget {
  id: NodeId;
  place: DropPlace;
}

/**
 * Where dropping `moving` at `target` puts it: a parent and an index in drawing order (0 = bottom),
 * counted after the moving objects are taken out (as `node.move` expects). Null when it is not allowed.
 */
export function dropDestination(
  scene: NodeSpace,
  moving: readonly NodeId[],
  target: DropTarget,
): { parentId: NodeId | null; index: number } | null {
  const node = scene.nodes[target.id];
  if (!node || moving.includes(target.id)) return null;
  // Not into its own contents.
  for (let p: NodeId | null = target.place === "inside" ? target.id : node.parentId; p !== null;) {
    if (moving.includes(p)) return null;
    p = scene.nodes[p]?.parentId ?? null;
  }
  if (target.place === "inside") {
    if (node.type !== "group") return null;
    const remaining = node.children.filter((id) => !moving.includes(id));
    return { parentId: node.id, index: remaining.length };
  }
  const parent = node.parentId ? scene.nodes[node.parentId] : undefined;
  const siblings = parent?.type === "group" ? parent.children : scene.rootIds;
  const remaining = siblings.filter((id) => !moving.includes(id));
  const at = remaining.indexOf(target.id);
  // The list shows the top of the stack first, so "above" a row is in front of it.
  return { parentId: node.parentId, index: target.place === "above" ? at + 1 : at };
}

function moveLayers(sceneId: SpaceId, moving: NodeId[], target: DropTarget): void {
  const editor = requireEditor();
  const scene = spaceOf(editor.document, sceneId);
  if (!scene) return;
  const dest = dropDestination(scene, moving, target);
  if (!dest) return;
  // Keep the moving objects in their current stacking order.
  const order = flattenLayers(scene).map((r) => r.node.id);
  const ids = [...moving].sort((a, b) => order.indexOf(b) - order.indexOf(a));
  const result = editor.execute("node.move", {
    sceneId,
    nodeIds: ids,
    parentId: dest.parentId,
    index: dest.index,
  });
  if (!result.ok) toast("error", result.error.message);
}

function rowMenu(sceneId: SpaceId, scene: NodeSpace, node: SceneNode, x: number, y: number) {
  const ids = useStudio.getState().selectedNodeIds;
  const groups = ids.filter((id) => scene.nodes[id]?.type === "group");
  openMenu({
    x,
    y,
    items: [
      {
        label: "Rename",
        shortcut: "F2",
        onSelect: () => {
          useLayerUi.getState().rename(node.id);
        },
      },
      { label: "Duplicate", shortcut: "Mod+D", onSelect: duplicateSelection },
      { label: "Group", shortcut: "Mod+G", disabled: !canGroup(scene, ids), onSelect: groupSelection },
      {
        label: "Ungroup",
        shortcut: "Mod+Shift+G",
        disabled: groups.length === 0,
        onSelect: ungroupSelection,
      },
      ...(node.type === "character"
        ? [
            {
              label: "Edit character",
              onSelect: () => {
                editPlacedCharacter(node.id, null);
              },
            },
            { label: "Break apart character", disabled: node.locked, onSelect: detachSelectedCharacter },
          ]
        : []),
      { kind: "separator" },
      {
        label: "Bring to front",
        shortcut: "Mod+Shift+]",
        onSelect: () => {
          arrangeSelection("front");
        },
      },
      {
        label: "Send to back",
        shortcut: "Mod+Shift+[",
        onSelect: () => {
          arrangeSelection("back");
        },
      },
      { kind: "separator" },
      {
        label: node.visible ? "Hide" : "Show",
        onSelect: () => {
          updateObject(sceneId, node.id, { visible: !node.visible });
        },
      },
      {
        label: node.locked ? "Unlock" : "Lock",
        onSelect: () => {
          updateObject(sceneId, node.id, { locked: !node.locked });
        },
      },
      { kind: "separator" },
      {
        label: "Delete",
        shortcut: "Delete",
        danger: true,
        disabled: node.locked,
        onSelect: deleteSelectedObjects,
      },
    ],
  });
}

interface RowProps {
  spaceId: SpaceId;
  scene: NodeSpace;
  row: Row;
  drop: DropTarget | null;
  onDragStart: (e: ReactPointerEvent<HTMLLIElement>, id: NodeId) => void;
}

function LayerRow({ spaceId, scene, row, drop, onDragStart }: RowProps) {
  const { node, depth } = row;
  const selected = useStudio((s) => s.selectedNodeIds.includes(node.id));
  const collapsed = useLayerUi((s) => s.collapsed.has(node.id));
  const toggle = useLayerUi((s) => s.toggle);
  const renaming = useLayerUi((s) => s.renaming === node.id);
  const setRenaming = (on: boolean) => {
    useLayerUi.getState().rename(on ? node.id : null);
  };
  const Icon = TYPE_ICON[node.type];
  const sceneId = spaceId;

  const choose = (e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
    const current = useStudio.getState().selectedNodeIds;
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      // Additive selection only within one level, so the canvas can work on them together.
      const sameLevel = current.filter((id) => scene.nodes[id]?.parentId === node.parentId);
      useStudio
        .getState()
        .select(selected ? sameLevel.filter((id) => id !== node.id) : [...sameLevel, node.id]);
    } else {
      selectNodes(scene, [node.id]);
    }
  };

  return (
    <li
      className={`list-row layer-row${selected ? " is-selected" : ""}${node.visible ? "" : " is-hidden"}${
        drop?.id === node.id ? ` is-drop-${drop.place}` : ""
      }`}
      role="option"
      aria-selected={selected}
      aria-level={depth + 1}
      aria-expanded={node.type === "group" ? !collapsed : undefined}
      data-layer-id={node.id}
      tabIndex={-1}
      style={{ paddingLeft: 4 + depth * 14 }}
      onPointerDown={(e) => {
        if (e.button === 0 && !renaming) onDragStart(e, node.id);
      }}
      onClick={(e) => {
        if (!renaming) choose(e);
      }}
      onDoubleClick={() => {
        setRenaming(true);
      }}
      onKeyDown={(e) => {
        if (e.key === "F2") {
          e.preventDefault();
          setRenaming(true);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (!selected) selectNodes(scene, [node.id]);
        rowMenu(sceneId, scene, node, e.clientX, e.clientY);
      }}
    >
      {node.type === "group" ? (
        <button
          type="button"
          className="layer-disclosure"
          aria-label={collapsed ? `Expand ${node.name}` : `Collapse ${node.name}`}
          onPointerDown={(e) => {
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            toggle(node.id);
          }}
        >
          {collapsed ? (
            <ChevronRight className="tx-icon" aria-hidden />
          ) : (
            <ChevronDown className="tx-icon" aria-hidden />
          )}
        </button>
      ) : (
        <span className="layer-disclosure" aria-hidden />
      )}
      <Icon className="tx-icon layer-icon" aria-hidden />
      {renaming ? (
        <input
          className="tx-input layer-rename"
          aria-label="Layer name"
          defaultValue={node.name}
          maxLength={120}
          autoFocus
          onFocus={(e) => {
            e.currentTarget.select();
          }}
          onPointerDown={(e) => {
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
          }}
          onBlur={(e) => {
            const name = e.currentTarget.value.trim();
            setRenaming(false);
            if (name && name !== node.name) updateObject(sceneId, node.id, { name });
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              e.currentTarget.value = node.name;
              e.currentTarget.blur();
            }
          }}
        />
      ) : (
        <span className="list-row-label">{node.name}</span>
      )}
      <button
        type="button"
        className={`layer-toggle${node.locked ? " is-on" : ""}`}
        aria-label={node.locked ? `Unlock ${node.name}` : `Lock ${node.name}`}
        onPointerDown={(e) => {
          e.stopPropagation();
        }}
        onClick={(e) => {
          e.stopPropagation();
          updateObject(sceneId, node.id, { locked: !node.locked });
        }}
      >
        {node.locked ? (
          <Lock className="tx-icon" aria-hidden />
        ) : (
          <LockOpen className="tx-icon" aria-hidden />
        )}
      </button>
      <button
        type="button"
        className={`layer-toggle${node.visible ? "" : " is-on"}`}
        aria-label={node.visible ? `Hide ${node.name}` : `Show ${node.name}`}
        onPointerDown={(e) => {
          e.stopPropagation();
        }}
        onClick={(e) => {
          e.stopPropagation();
          updateObject(sceneId, node.id, { visible: !node.visible });
        }}
      >
        {node.visible ? <Eye className="tx-icon" aria-hidden /> : <EyeOff className="tx-icon" aria-hidden />}
      </button>
    </li>
  );
}

const DRAG_THRESHOLD = 4;

export function LayersPanel() {
  const sceneId = useStudio(spaceIdOf);
  const scene = useDocument((d) => (sceneId ? spaceOf(d, sceneId) : undefined));
  const editingId = useStudio((s) => s.editingCharacterId);
  const editingName = useDocument((d) => (editingId ? d.characters[editingId]?.name : undefined));
  const collapsed = useLayerUi((s) => s.collapsed);
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const rows = scene ? flattenLayers(scene, collapsed) : [];

  const targetAt = (clientY: number): DropTarget | null => {
    const items = list.current?.querySelectorAll<HTMLElement>("[data-layer-id]") ?? [];
    for (const el of items) {
      const r = el.getBoundingClientRect();
      if (clientY < r.top || clientY > r.bottom) continue;
      const id = el.dataset.layerId as NodeId;
      const isGroup = scene?.nodes[id]?.type === "group";
      const f = (clientY - r.top) / Math.max(1, r.height);
      const place: DropPlace = isGroup && f > 0.3 && f < 0.7 ? "inside" : f < 0.5 ? "above" : "below";
      return { id, place };
    }
    return null;
  };

  const onDragStart = (e: ReactPointerEvent<HTMLLIElement>, id: NodeId) => {
    if (!scene) return;
    const startY = e.clientY;
    let dragging = false;
    let target: DropTarget | null = null;
    const moving = () => {
      const selected = useStudio.getState().selectedNodeIds;
      return selected.includes(id) ? selected : [id];
    };
    const move = (ev: PointerEvent) => {
      if (!dragging && Math.abs(ev.clientY - startY) < DRAG_THRESHOLD) return;
      dragging = true;
      const next = targetAt(ev.clientY);
      target = next && scene.nodes[next.id] && dropDestination(scene, moving(), next) ? next : null;
      setDrop(target);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDrop(null);
      if (dragging && target && sceneId) moveLayers(sceneId, moving(), target);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <section className="panel-section panel-section--grow" aria-labelledby="layers-title">
      <header className="panel-section-header">
        <h2 id="layers-title" className="panel-section-title">
          {editingName === undefined ? "Layers" : `Parts of ${editingName}`}
        </h2>
      </header>
      {scene && sceneId && rows.length > 0 ? (
        <ul ref={list} className="list" role="listbox" aria-multiselectable="true" aria-label="Layers">
          {rows.map((row) => (
            <LayerRow
              key={row.node.id}
              spaceId={sceneId}
              scene={scene}
              row={row}
              drop={drop}
              onDragStart={onDragStart}
            />
          ))}
        </ul>
      ) : editingName !== undefined ? (
        <EmptyState title="No parts yet">
          Draw the character&apos;s parts (head, eyes, arms…) with the pen, pencil and shape tools. Each part
          is listed here and stays selectable on its own.
        </EmptyState>
      ) : (
        <EmptyState title="No objects yet">
          Draw shapes and text with the tools on the left of the canvas, or drag images in from Assets. They
          are listed here, top layer first.
        </EmptyState>
      )}
    </section>
  );
}
