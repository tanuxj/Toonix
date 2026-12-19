/**
 * Autosave: while the project has unsaved changes, a copy is written to `autosaves/` shortly after
 * editing pauses (and at least every 30 s during long edits). The backend deletes autosaves when the
 * project is saved or changes are discarded, so an autosave found on open means the last session ended
 * without saving, and the user is offered to recover it.
 */
import { serializeProject, type ProjectEditor } from "@toonix/core";
import { backend, errorMessage } from "../platform/backend";
import { useSession } from "../stores/session";
import { toast } from "../ui/overlays";

export const AUTOSAVE_IDLE_MS = 2000;
export const AUTOSAVE_MAX_WAIT_MS = 30_000;

export function startAutosave(path: string, editor: ProjectEditor): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingSince: number | null = null;
  let wroteAutosave = false;
  let failedOnce = false;
  // An object, not a let: it changes from outside (stop) while a write is awaited.
  const life = { stopped: false };
  const isStopped = () => life.stopped;

  const run = async () => {
    timer = null;
    pendingSince = null;
    if (life.stopped) return;
    try {
      if (editor.isDirty) {
        await backend.autosave(path, serializeProject(editor.document));
        wroteAutosave = true;
        failedOnce = false;
        if (!isStopped()) useSession.setState({ autosavedAt: Date.now() });
      } else if (wroteAutosave) {
        // Undone back to the saved state: the autosave no longer holds anything worth recovering.
        await backend.discardAutosaves(path);
        wroteAutosave = false;
      }
    } catch (error) {
      // Autosave is a safety net; failing quietly would hide that the net is gone, so say it once.
      if (!failedOnce) toast("error", "Autosave failed", errorMessage(error));
      failedOnce = true;
    }
  };

  const schedule = () => {
    const now = Date.now();
    pendingSince ??= now;
    if (timer !== null) clearTimeout(timer);
    const wait = Math.max(0, Math.min(AUTOSAVE_IDLE_MS, pendingSince + AUTOSAVE_MAX_WAIT_MS - now));
    timer = setTimeout(() => void run(), wait);
  };

  const unsubscribe = editor.subscribe(schedule);
  // A recovered or restored document is unsaved from the start: protect it right away.
  if (editor.isDirty) schedule();

  return () => {
    life.stopped = true;
    unsubscribe();
    if (timer !== null) clearTimeout(timer);
  };
}
