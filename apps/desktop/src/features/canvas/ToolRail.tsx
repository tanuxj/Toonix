import {
  Bone,
  Circle,
  Hand,
  Minus,
  MousePointer2,
  Pencil,
  PenTool,
  Pentagon,
  Square,
  Type,
  ZoomIn,
  type LucideIcon,
} from "lucide-react";
import { Fragment } from "react";
import { SHORTCUTS, useShortcut, type ShortcutId } from "../../app/shortcuts";
import { IconButton } from "../../ui/Button";
import { useStudio } from "../../stores/studio";
import { useRig } from "../rig/rigState";
import { useTool, type ToolId } from "./canvasState";

interface ToolDef {
  id: ToolId;
  label: string;
  icon: LucideIcon;
  shortcut: ShortcutId;
  /** Starts a new visual group in the rail. */
  group?: boolean;
  /** Only offered while building a character's skeleton. */
  rigOnly?: boolean;
}

export const TOOLS: readonly ToolDef[] = [
  { id: "select", label: "Select and transform", icon: MousePointer2, shortcut: "tool.select" },
  { id: "hand", label: "Hand (hold Space)", icon: Hand, shortcut: "tool.hand" },
  { id: "zoom", label: "Zoom (Alt+click to zoom out)", icon: ZoomIn, shortcut: "tool.zoom" },
  {
    id: "pen",
    label: "Pen (click for corners, drag for curves; Enter to finish)",
    icon: PenTool,
    shortcut: "tool.pen",
    group: true,
  },
  { id: "pencil", label: "Pencil (freehand)", icon: Pencil, shortcut: "tool.pencil" },
  { id: "rect", label: "Rectangle", icon: Square, shortcut: "tool.rect", group: true },
  { id: "ellipse", label: "Ellipse (Shift for a circle)", icon: Circle, shortcut: "tool.ellipse" },
  { id: "line", label: "Line", icon: Minus, shortcut: "tool.line" },
  {
    id: "polygon",
    label: "Polygon (Enter or double-click to finish)",
    icon: Pentagon,
    shortcut: "tool.polygon",
  },
  { id: "text", label: "Text", icon: Type, shortcut: "tool.text", group: true },
  {
    id: "bone",
    label: "Bone (drag from joint to tip; start on a bone's tip to continue the chain)",
    icon: Bone,
    shortcut: "tool.bone",
    group: true,
    rigOnly: true,
  },
];

/** True while the open character is in Bones mode, where the Bone tool works. */
export function useRigTools(): boolean {
  const editing = useStudio((s) => s.editingCharacterId !== null);
  const mode = useRig((s) => s.mode);
  return editing && mode === "rig";
}

function useToolShortcuts() {
  const setTool = useTool((s) => s.setTool);
  const to = (id: ToolId) => () => {
    setTool(id);
  };
  useShortcut("tool.select", to("select"));
  useShortcut("tool.hand", to("hand"));
  useShortcut("tool.zoom", to("zoom"));
  useShortcut("tool.pen", to("pen"));
  useShortcut("tool.pencil", to("pencil"));
  useShortcut("tool.rect", to("rect"));
  useShortcut("tool.ellipse", to("ellipse"));
  useShortcut("tool.line", to("line"));
  useShortcut("tool.polygon", to("polygon"));
  useShortcut("tool.text", to("text"));
  useShortcut("tool.bone", useRigTools() ? to("bone") : null);
}

/** The vertical tool bar at the left edge of the canvas. */
export function ToolRail() {
  const tool = useTool((s) => s.tool);
  const setTool = useTool((s) => s.setTool);
  const rigTools = useRigTools();
  useToolShortcuts();
  return (
    <div className="tool-rail" role="toolbar" aria-label="Tools" aria-orientation="vertical">
      {TOOLS.filter((def) => !def.rigOnly || rigTools).map((def) => (
        <Fragment key={def.id}>
          {def.group && <span className="tool-rail-divider" aria-hidden />}
          <IconButton
            icon={def.icon}
            label={def.label}
            shortcut={SHORTCUTS[def.shortcut].keys[0]}
            active={tool === def.id}
            className="tool-rail-button"
            onClick={() => {
              setTool(def.id);
            }}
          />
        </Fragment>
      ))}
    </div>
  );
}
