import { ChevronDown, Redo2, Settings, Sparkles, Undo2 } from "lucide-react";
import mark from "../assets/toonix-mark.png";
import { useDialogs } from "../app/dialogs";
import { redo, undo } from "../app/projectActions";
import { WORKSPACES, useWorkspace } from "../app/workspaces";
import { useDocument, useSession, type SaveState } from "../stores/session";
import { IconButton } from "../ui/Button";
import { Tooltip } from "../ui/Tooltip";
import { openMenu } from "../ui/overlays";
import { toggleAssistant, useAssistant } from "../features/assistant/assistantSession";
import { appMenuItems } from "./appMenu";
import { WindowControls } from "./WindowControls";

const SAVE_TEXT: Record<SaveState, string> = {
  saved: "Saved",
  dirty: "Unsaved changes",
  saving: "Saving…",
  error: "Save failed",
};

function LogoMenuButton() {
  return (
    <Tooltip label="Menu">
      <button
        type="button"
        className="titlebar-logo"
        aria-label="Main menu"
        aria-haspopup="menu"
        onClick={(e) => {
          openMenu({ items: appMenuItems(), x: 0, y: 0, anchor: e.currentTarget.getBoundingClientRect() });
        }}
      >
        <img src={mark} alt="" width={22} height={22} draggable={false} />
        <ChevronDown className="titlebar-logo-chevron" aria-hidden />
      </button>
    </Tooltip>
  );
}

function ProjectTitle() {
  const name = useDocument((d) => d.meta.name);
  const saveState = useSession((s) => s.saveState);
  const saveError = useSession((s) => s.saveError);
  const autosavedAt = useSession((s) => s.autosavedAt);
  const show = useDialogs((s) => s.show);
  const autosaveNote =
    saveState === "dirty" && autosavedAt !== null
      ? `Autosaved at ${new Date(autosavedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. Save to update the project file.`
      : undefined;
  return (
    <div className="titlebar-project" data-tauri-drag-region>
      <Tooltip label="Project settings" shortcut="Mod+Shift+,">
        <button
          type="button"
          className="titlebar-project-name"
          onClick={() => {
            show("projectSettings");
          }}
        >
          {name}
        </button>
      </Tooltip>
      <span
        className={`save-status save-status--${saveState}`}
        title={saveError ?? autosaveNote}
        role="status"
        data-tauri-drag-region
      >
        <span className="save-status-dot" aria-hidden />
        {SAVE_TEXT[saveState]}
        {autosaveNote && <span className="save-status-note"> · autosaved</span>}
      </span>
    </div>
  );
}

function UndoRedo() {
  // Re-render on every document change so labels and enabled states stay current.
  useSession((s) => s.revision);
  const editor = useSession((s) => s.project?.editor);
  if (!editor) return null;
  return (
    <div className="titlebar-group">
      <IconButton
        icon={Undo2}
        label={editor.undoLabel ? `Undo ${editor.undoLabel}` : "Undo"}
        shortcut="Mod+Z"
        disabled={!editor.canUndo}
        onClick={undo}
      />
      <IconButton
        icon={Redo2}
        label={editor.redoLabel ? `Redo ${editor.redoLabel}` : "Redo"}
        shortcut="Mod+Shift+Z"
        disabled={!editor.canRedo}
        onClick={redo}
      />
    </div>
  );
}

function WorkspaceTabs() {
  const current = useWorkspace((s) => s.current);
  const setCurrent = useWorkspace((s) => s.setCurrent);
  return (
    <nav className="workspace-tabs" aria-label="Workspaces" data-tauri-drag-region>
      {WORKSPACES.map((w) => (
        <button
          key={w.id}
          type="button"
          className={`workspace-tab${current === w.id ? " is-active" : ""}`}
          aria-current={current === w.id ? "page" : undefined}
          onClick={() => {
            setCurrent(w.id);
          }}
        >
          {w.label}
        </button>
      ))}
    </nav>
  );
}

function AssistantButton() {
  const open = useAssistant((s) => s.open);
  return (
    <IconButton
      icon={Sparkles}
      label={open ? "Hide the assistant" : "Assistant"}
      shortcut="Mod+J"
      active={open}
      onClick={() => {
        toggleAssistant();
      }}
    />
  );
}

export function TitleBar() {
  const hasProject = useSession((s) => s.project !== null);
  const show = useDialogs((s) => s.show);
  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar-left" data-tauri-drag-region>
        <LogoMenuButton />
        {hasProject ? (
          <ProjectTitle />
        ) : (
          <span className="titlebar-appname" data-tauri-drag-region>
            Toonix
          </span>
        )}
      </div>
      <div className="titlebar-center" data-tauri-drag-region>
        {hasProject && <WorkspaceTabs />}
      </div>
      <div className="titlebar-right" data-tauri-drag-region>
        {hasProject && <UndoRedo />}
        {hasProject && <AssistantButton />}
        <IconButton
          icon={Settings}
          label="Settings"
          shortcut="Mod+,"
          onClick={() => {
            show("settings");
          }}
        />
        <span className="titlebar-divider" aria-hidden />
        <WindowControls />
      </div>
    </header>
  );
}
