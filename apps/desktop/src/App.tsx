import { useEffect } from "react";
import { useAppInfo } from "./app/appInfo";
import { importAssetsWithPicker } from "./app/assetActions";
import { useDialogs } from "./app/dialogs";
import {
  closeProject,
  openProjectWithPicker,
  redo,
  resolveUnsavedChanges,
  saveProject,
  undo,
} from "./app/projectActions";
import { installShortcutListener, useShortcut } from "./app/shortcuts";
import { AssistantPanel } from "./features/assistant/AssistantPanel";
import { toggleAssistant, useAssistant } from "./features/assistant/assistantSession";
import { startMcpBridge } from "./features/assistant/mcpBridge";
import { AssetDragGhost } from "./features/assets/AssetDragGhost";
import { FileDropOverlay } from "./features/assets/FileDropOverlay";
import { useFileDrop } from "./features/assets/useFileDrop";
import { HistoryDialog } from "./features/history/HistoryDialog";
import { HomeScreen } from "./features/home/HomeScreen";
import { NewProjectDialog } from "./features/home/NewProjectDialog";
import { SettingsDialog } from "./features/settings/SettingsDialog";
import { AnimationWorkspace } from "./features/studio/AnimationWorkspace";
import { StoryWorkspace } from "./features/story/StoryWorkspace";
import { PlanReviewHost } from "./features/storyplan/PlanReview";
import { useAudioSync } from "./features/audio/audioSync";
import { useWorkspace } from "./app/workspaces";
import { useRigSync } from "./features/rig/rigSync";
import { ProjectSettingsDialog } from "./features/studio/ProjectSettingsDialog";
import { appWindow } from "./platform/appWindow";
import { usePreferences } from "./stores/preferences";
import { useSession } from "./stores/session";
import { StatusBar } from "./shell/StatusBar";
import { TitleBar } from "./shell/TitleBar";
import { AskHost, MenuHost, ToastHost } from "./ui/OverlayHosts";

function useGlobalShortcuts() {
  const hasProject = useSession((s) => s.project !== null);
  const show = useDialogs((s) => s.show);
  useShortcut("file.new", () => {
    show("newProject");
  });
  useShortcut("file.open", () => void openProjectWithPicker());
  useShortcut("app.preferences", () => {
    show("settings");
  });
  useShortcut("app.shortcuts", () => {
    show("shortcuts");
  });
  useShortcut("file.save", hasProject ? () => void saveProject() : null);
  useShortcut("file.close", hasProject ? () => void closeProject() : null);
  useShortcut(
    "file.settings",
    hasProject
      ? () => {
          show("projectSettings");
        }
      : null,
  );
  useShortcut("file.importAssets", hasProject ? () => void importAssetsWithPicker() : null);
  useShortcut(
    "file.history",
    hasProject
      ? () => {
          show("history");
        }
      : null,
  );
  useShortcut(
    "app.assistant",
    hasProject
      ? () => {
          toggleAssistant();
        }
      : null,
  );
  useShortcut("edit.undo", hasProject ? undo : null);
  useShortcut("edit.redo", hasProject ? redo : null);
}

/** Keeps the OS window title in step with the project name and unsaved state. */
function useWindowTitle() {
  const project = useSession((s) => s.project);
  const dirty = useSession((s) => s.saveState === "dirty" || s.saveState === "error");
  const revision = useSession((s) => s.revision);
  const name = project?.editor.document.meta.name;
  useEffect(() => {
    void appWindow.setTitle(name ? `${dirty ? "• " : ""}${name} — Toonix` : "Toonix");
  }, [name, dirty, revision]);
}

function AppDialogs() {
  const open = useDialogs((s) => s.open);
  const close = useDialogs((s) => s.close);
  const hasProject = useSession((s) => s.project !== null);
  switch (open) {
    case "newProject":
      return <NewProjectDialog onClose={close} />;
    case "projectSettings":
      return hasProject ? <ProjectSettingsDialog onClose={close} /> : null;
    case "history":
      return hasProject ? <HistoryDialog onClose={close} /> : null;
    case "settings":
      return <SettingsDialog initialTab="general" onClose={close} />;
    case "voiceSettings":
      return <SettingsDialog initialTab="voices" onClose={close} />;
    case "assistantSettings":
      return <SettingsDialog initialTab="assistant" onClose={close} />;
    case "shortcuts":
      return <SettingsDialog initialTab="shortcuts" onClose={close} />;
    default:
      return null;
  }
}

/** The open project's workspace (Story or Animation) and state that outlives switching between them. */
function ProjectWorkspace() {
  useRigSync();
  useAudioSync();
  const current = useWorkspace((w) => w.current);
  const assistantOpen = useAssistant((s) => s.open);
  return (
    <div className="project-body">
      {current === "story" ? <StoryWorkspace /> : <AnimationWorkspace />}
      {assistantOpen && <AssistantPanel />}
      <PlanReviewHost />
    </div>
  );
}

export function App() {
  const hasProject = useSession((s) => s.project !== null);
  const theme = usePreferences((s) => s.theme);
  useGlobalShortcuts();
  useWindowTitle();
  useFileDrop();

  useEffect(() => {
    void useAppInfo.getState().load();
    const removeShortcuts = installShortcutListener();
    const stopMcp = startMcpBridge();
    // Desktop apps do not show the browser's context menu; inputs and selectable text keep it.
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest("input, textarea, .selectable")) e.preventDefault();
    };
    window.addEventListener("contextmenu", onContextMenu);
    let removeCloseGuard: (() => void) | undefined;
    let disposed = false;
    void appWindow.onCloseRequested(resolveUnsavedChanges).then((fn) => {
      if (disposed) fn();
      else removeCloseGuard = fn;
    });
    return () => {
      disposed = true;
      removeShortcuts();
      stopMcp();
      window.removeEventListener("contextmenu", onContextMenu);
      removeCloseGuard?.();
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return (
    <div className="app-frame">
      <TitleBar />
      {hasProject ? (
        <>
          <ProjectWorkspace />
          <StatusBar />
        </>
      ) : (
        <HomeScreen />
      )}
      <AppDialogs />
      <AssetDragGhost />
      <FileDropOverlay />
      <AskHost />
      <MenuHost />
      <ToastHost />
    </div>
  );
}
