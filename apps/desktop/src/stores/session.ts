/**
 * The open project. Holds the ProjectEditor (which owns the document and undo history) plus save
 * status. React components read the document through `useDocument`, never by copying it into state.
 */
import type { ProjectDocument, ProjectEditor } from "@toonix/core";
import { useCallback, useSyncExternalStore } from "react";
import { create } from "zustand";

export type SaveState = "saved" | "dirty" | "saving" | "error";

export interface OpenProject {
  /** Project folder on disk. */
  path: string;
  editor: ProjectEditor;
}

interface SessionState {
  project: OpenProject | null;
  saveState: SaveState;
  saveError: string | null;
  /** Bumped on every document change so non-document UI (undo buttons) can re-render. */
  revision: number;
  /** When the last autosave was written (unix millis), while there are unsaved changes. */
  autosavedAt: number | null;
}

export const useSession = create<SessionState>()(() => ({
  project: null,
  saveState: "saved",
  saveError: null,
  revision: 0,
  autosavedAt: null,
}));

export function requireEditor(): ProjectEditor {
  const project = useSession.getState().project;
  if (!project) throw new Error("No project is open.");
  return project.editor;
}

/** The open editor. Only call from components that render while a project is open. */
export function useEditor(): ProjectEditor {
  const project = useSession((s) => s.project);
  if (!project) throw new Error("useEditor() used without an open project.");
  return project.editor;
}

/**
 * Subscribes to part of the document. The selector must return an existing part of the document or a
 * primitive (documents are immutable, so unchanged parts keep their identity and do not re-render).
 */
export function useDocument<T>(selector: (doc: ProjectDocument) => T): T {
  const editor = useEditor();
  const subscribe = useCallback((listener: () => void) => editor.subscribe(listener), [editor]);
  return useSyncExternalStore(subscribe, () => selector(editor.document));
}
