/**
 * Project lifecycle: create, open, import, save, close. Plain async functions (not hooks) so shortcuts,
 * menus, Home and the window close guard all share one implementation.
 *
 * Every path that would drop unsaved work goes through `resolveUnsavedChanges` first.
 */
import {
  ProjectEditor,
  createProject,
  parseProject,
  randomIds,
  serializeProject,
  type LoadError,
  type ProjectDocument,
} from "@toonix/core";
import { createElement } from "react";
import { backend, errorMessage, type ProjectPreview, type Recovery } from "../platform/backend";
import { useAssetFiles } from "../stores/assets";
import { useSession } from "../stores/session";
import { useStudio } from "../stores/studio";
import { ask, toast } from "../ui/overlays";
import { projectsDir, useAppInfo } from "./appInfo";
import { startAutosave } from "./autosave";
import { useRecent } from "./recent";

let detachEditor: (() => void) | null = null;

export function previewOf(doc: ProjectDocument): ProjectPreview {
  const firstId = doc.sceneOrder[0];
  const first = firstId ? doc.scenes[firstId] : undefined;
  const background =
    first?.background.kind === "solid" ? first.background.color : doc.settings.backgroundColor;
  return {
    width: doc.settings.width,
    height: doc.settings.height,
    background,
    sceneCount: doc.sceneOrder.length,
  };
}

async function remember(path: string, doc: ProjectDocument): Promise<void> {
  try {
    await backend.recentTouch({
      path,
      name: doc.meta.name,
      openedAt: new Date().toISOString(),
      preview: previewOf(doc),
    });
    await useRecent.getState().refresh();
  } catch (error) {
    // The project itself is fine; only the Home list could not be updated.
    console.warn("Could not update recent projects:", error);
  }
}

/** Makes `doc` the open project. `unsaved`: the document differs from project.json (recovered). */
function attach(path: string, doc: ProjectDocument, options: { unsaved?: boolean } = {}): void {
  detachEditor?.();
  const editor = new ProjectEditor(doc, {
    checkIntegrity: import.meta.env.DEV,
    unsaved: options.unsaved === true,
  });
  const unsubscribe = editor.subscribe((change) => {
    useStudio.getState().reconcile(change.document);
    useSession.setState((s) => ({
      revision: s.revision + 1,
      saveState: s.saveState === "saving" ? "saving" : editor.isDirty ? "dirty" : "saved",
      autosavedAt: editor.isDirty ? s.autosavedAt : null,
    }));
    if (change.kind === "replace") void useAssetFiles.getState().check(path, change.document);
  });
  const stopAutosave = startAutosave(path, editor);
  detachEditor = () => {
    unsubscribe();
    stopAutosave();
  };
  useStudio.getState().reset(doc);
  useSession.setState({
    project: { path, editor },
    saveState: editor.isDirty ? "dirty" : "saved",
    saveError: null,
    revision: 0,
    autosavedAt: null,
  });
  void useAssetFiles.getState().check(path, doc);
}

/** Drops the open project without asking. Callers must have resolved unsaved changes first. */
export function detach(): void {
  detachEditor?.();
  detachEditor = null;
  useStudio.getState().reset(null);
  useAssetFiles.getState().reset();
  useSession.setState({ project: null, saveState: "saved", saveError: null, revision: 0, autosavedAt: null });
}

/** Replaces the open document (restoring a version). History is cleared; the result is unsaved. */
export function replaceOpenDocument(doc: ProjectDocument, label: string): void {
  const project = useSession.getState().project;
  if (!project) return;
  project.editor.replaceDocument(doc, { unsaved: true, label });
  useStudio.getState().reset(doc);
}

function describeLoadError(error: LoadError) {
  const issues = "issues" in error ? error.issues.slice(0, 5) : [];
  return createElement(
    "div",
    null,
    createElement("p", null, error.message),
    issues.length > 0 &&
      createElement(
        "ul",
        { className: "tx-issue-list selectable" },
        issues.map((issue, i) => createElement("li", { key: i }, `${issue.path}: ${issue.message}`)),
      ),
  );
}

/** Returns true when it is safe to continue (saved, discarded, or nothing to save). */
export async function resolveUnsavedChanges(): Promise<boolean> {
  const { project, saveState } = useSession.getState();
  if (!project || (saveState !== "dirty" && saveState !== "error")) return true;
  const name = project.editor.document.meta.name;
  const answer = await ask({
    title: "Save changes?",
    message: `“${name}” has changes that are not saved yet.`,
    cancelId: "cancel",
    buttons: [
      { id: "cancel", label: "Cancel" },
      { id: "discard", label: "Don’t save", variant: "danger" },
      { id: "save", label: "Save", variant: "primary" },
    ],
  });
  if (answer === "discard") {
    // The user chose to lose these changes; the autosave must not bring them back on next open.
    backend.discardAutosaves(project.path).catch((error: unknown) => {
      console.warn("Could not remove autosaves:", error);
    });
    return true;
  }
  if (answer === "save") return saveProject();
  return false;
}

function clockTime(millis: number): string {
  const date = new Date(millis);
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay
    ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

/** Asks whether to bring back unsaved work. Returns the recovered document, or null. */
async function offerRecovery(
  path: string,
  name: string,
  recovery: Recovery,
): Promise<ProjectDocument | null> {
  const answer = await ask({
    title: "Recover unsaved changes?",
    message: `Toonix closed before “${name}” was saved. An automatic copy from ${clockTime(recovery.savedAt)} has changes that are not in the project file.`,
    // Esc keeps the work: recovering is reversible (close without saving), discarding is not.
    cancelId: "recover",
    buttons: [
      { id: "discard", label: "Discard changes", variant: "danger" },
      { id: "recover", label: "Recover", variant: "primary" },
    ],
  });
  if (answer === "discard") {
    await backend.discardAutosaves(path).catch((error: unknown) => {
      toast("error", "Could not remove the automatic copy", errorMessage(error));
    });
    return null;
  }
  const parsed = parseProject(recovery.document);
  if (!parsed.ok) {
    toast("error", "The automatic copy could not be read", parsed.error.message);
    return null;
  }
  return parsed.doc;
}

export interface NewProjectOptions {
  name: string;
  width: number;
  height: number;
  fps: number;
  parentDir: string;
}

export async function createNewProject(
  options: NewProjectOptions,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!(await resolveUnsavedChanges())) return { ok: false, message: "" };
  const doc = createProject({
    name: options.name,
    settings: { width: options.width, height: options.height, fps: options.fps },
    now: new Date().toISOString(),
    ids: randomIds,
    appVersion: useAppInfo.getState().info?.version ?? "0.0.0",
  });
  try {
    const created = await backend.createProject(options.parentDir, options.name, serializeProject(doc));
    attach(created.path, doc);
    await remember(created.path, doc);
    return { ok: true };
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
}

export async function openProjectAt(path: string): Promise<boolean> {
  const current = useSession.getState().project;
  if (current && current.path === path) return true;
  if (!(await resolveUnsavedChanges())) return false;
  let text: string;
  let folder: string;
  let recovery: Recovery | null;
  try {
    const opened = await backend.openProject(path);
    text = opened.document;
    folder = opened.path;
    recovery = opened.recovery;
  } catch (error) {
    toast("error", "Could not open the project", errorMessage(error));
    await useRecent.getState().refresh();
    return false;
  }
  const result = parseProject(text);
  if (!result.ok) {
    await ask({
      title: "This project cannot be opened",
      message: describeLoadError(result.error),
      cancelId: "ok",
      buttons: [{ id: "ok", label: "OK", variant: "primary" }],
    });
    return false;
  }
  if (result.migratedFrom !== null) {
    // Keep the original, untouched, as a named version before anything is saved in the new format.
    try {
      await backend.versionCreate(folder, `Before upgrade from format ${result.migratedFrom}`, text);
    } catch (error) {
      console.warn("Could not keep a copy of the original project:", error);
    }
  }
  const recovered = recovery ? await offerRecovery(folder, result.doc.meta.name, recovery) : null;
  attach(folder, recovered ?? result.doc, { unsaved: recovered !== null });
  await remember(folder, result.doc);
  if (result.migratedFrom !== null) {
    toast(
      "info",
      "Project upgraded",
      `It was made with an older Toonix (format ${result.migratedFrom}). The original is kept in Version history; saving stores the new format.`,
    );
  }
  return true;
}

export async function openProjectWithPicker(): Promise<void> {
  try {
    const folder = await backend.pickFolder("Open a Toonix project folder", projectsDir() ?? undefined);
    if (folder) await openProjectAt(folder);
  } catch (error) {
    toast("error", "Could not open the folder picker", errorMessage(error));
  }
}

export async function importProjectWithPicker(): Promise<void> {
  const destination = projectsDir();
  if (!destination) {
    toast("error", "No projects folder", "Choose a projects folder in Settings first.");
    return;
  }
  try {
    const source = await backend.pickFolder("Choose a Toonix project to import");
    if (!source) return;
    if (!(await resolveUnsavedChanges())) return;
    const imported = await backend.importProject(source, destination);
    toast("success", "Project imported", `Copied to ${imported.path}`);
    await openProjectAt(imported.path);
  } catch (error) {
    toast("error", "Could not import the project", errorMessage(error));
  }
}

let saving: Promise<boolean> | null = null;

/** Writes the open project to disk. Concurrent calls share one write. */
export function saveProject(): Promise<boolean> {
  saving ??= doSave().finally(() => {
    saving = null;
  });
  return saving;
}

async function doSave(): Promise<boolean> {
  const project = useSession.getState().project;
  if (!project) return false;
  const { editor, path } = project;
  const position = editor.captureSavePoint();
  const doc = editor.document;
  const stamped: ProjectDocument = { ...doc, meta: { ...doc.meta, modifiedAt: new Date().toISOString() } };
  useSession.setState({ saveState: "saving", saveError: null });
  try {
    await backend.saveProject(path, serializeProject(stamped));
    editor.markSaved(position);
    useSession.setState({ saveState: editor.isDirty ? "dirty" : "saved", saveError: null });
    void remember(path, doc);
    return true;
  } catch (error) {
    const message = errorMessage(error);
    useSession.setState({ saveState: "error", saveError: message });
    toast("error", "Could not save the project", message);
    return false;
  }
}

export async function closeProject(): Promise<boolean> {
  if (!(await resolveUnsavedChanges())) return false;
  detach();
  backend.closeProject().catch((error: unknown) => {
    console.warn("Could not close the project in the backend:", error);
  });
  return true;
}

export function undo(): void {
  useSession.getState().project?.editor.undo();
}

export function redo(): void {
  useSession.getState().project?.editor.redo();
}
