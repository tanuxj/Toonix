import { parseProject, serializeProject } from "@toonix/core";
import { Bookmark, History, Trash2 } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { replaceOpenDocument } from "../../app/projectActions";
import { backend, errorMessage, type HistoryEntry } from "../../platform/backend";
import { useEditor, useSession } from "../../stores/session";
import { Button, IconButton } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { EmptyState } from "../../ui/fields";
import { confirmAction, toast } from "../../ui/overlays";
import { formatBytes } from "../assets/assetFormat";
import "./history.css";

export function formatWhen(millis: number, now = new Date()): string {
  const date = new Date(millis);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return `Today, ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `Yesterday, ${time}`;
  return date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function entryLabel(entry: HistoryEntry): string {
  return entry.kind === "version" ? (entry.name ?? "Version") : "Automatic backup";
}

/**
 * Version history: named versions the user saved, plus the automatic backups taken before saves.
 * Restoring replaces the open document (after keeping the current state as a version); the result is
 * unsaved until the user saves.
 */
export function HistoryDialog({ onClose }: { onClose: () => void }) {
  const editor = useEditor();
  const path = useSession((s) => s.project?.path ?? "");
  const nameId = useId();
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setEntries(await backend.historyList(path));
      setLoadError(null);
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }, [path]);

  useEffect(() => {
    let cancelled = false;
    backend
      .historyList(path)
      .then((list) => {
        if (!cancelled) setEntries(list);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(errorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [path]);

  const saveVersion = async () => {
    const trimmed = name.trim();
    if (trimmed === "") return;
    setBusy(true);
    try {
      await backend.versionCreate(path, trimmed, serializeProject(editor.document));
      setName("");
      toast("success", "Version saved", trimmed);
      await refresh();
    } catch (error) {
      toast("error", "Could not save the version", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const restore = async (entry: HistoryEntry) => {
    const label = entryLabel(entry);
    const confirmed = await confirmAction({
      title: `Restore “${label}”?`,
      message: `The project goes back to how it was on ${formatWhen(entry.savedAt)}. The current state is kept as the version “Before restoring”, so nothing is lost. Undo history is cleared.`,
      confirmLabel: "Restore",
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      const text = await backend.historyRead(path, entry.id);
      const parsed = parseProject(text);
      if (!parsed.ok) {
        toast("error", "This version cannot be opened", parsed.error.message);
        return;
      }
      await backend.versionCreate(path, `Before restoring ${label}`, serializeProject(editor.document));
      replaceOpenDocument(parsed.doc, `Restore ${label}`);
      toast("success", "Version restored", "Save the project to keep it.");
      onClose();
    } catch (error) {
      toast("error", "Could not restore the version", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (entry: HistoryEntry) => {
    const confirmed = await confirmAction({
      title: `Delete “${entryLabel(entry)}”?`,
      message: "The saved version is deleted from the project folder. This cannot be undone.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await backend.versionDelete(path, entry.id);
      await refresh();
    } catch (error) {
      toast("error", "Could not delete the version", errorMessage(error));
    }
  };

  return (
    <Dialog
      title="Version history"
      description="Named versions you save, and automatic backups made before saving (the last 10)."
      onClose={onClose}
      width={560}
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <form
        className="history-save"
        onSubmit={(e) => {
          e.preventDefault();
          void saveVersion();
        }}
      >
        <label className="tx-field-label" htmlFor={nameId}>
          Save the current state as a version
        </label>
        <div className="history-save-row">
          <input
            id={nameId}
            className="tx-input"
            placeholder="Before the chase scene"
            maxLength={120}
            value={name}
            data-autofocus
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
          <Button type="submit" disabled={busy || name.trim() === ""}>
            Save version
          </Button>
        </div>
      </form>
      <div className="history-list-wrap">
        {loadError ? (
          <EmptyState title="Could not read the history">{loadError}</EmptyState>
        ) : entries === null ? (
          <p className="history-loading">Loading…</p>
        ) : entries.length === 0 ? (
          <EmptyState title="No versions yet">
            Save a version above. Automatic backups appear here after you save the project.
          </EmptyState>
        ) : (
          <ul className="history-list" aria-label="Versions">
            {entries.map((entry) => (
              <li key={entry.id} className="history-row">
                {entry.kind === "version" ? (
                  <Bookmark className="tx-icon history-icon is-version" aria-hidden />
                ) : (
                  <History className="tx-icon history-icon" aria-hidden />
                )}
                <div className="history-text">
                  <span className="history-name">{entryLabel(entry)}</span>
                  <span className="history-meta tabular">
                    {formatWhen(entry.savedAt)} · {formatBytes(entry.bytes)}
                  </span>
                </div>
                <Button size="sm" disabled={busy} onClick={() => void restore(entry)}>
                  Restore
                </Button>
                {entry.kind === "version" && (
                  <IconButton
                    size="sm"
                    icon={Trash2}
                    label={`Delete ${entryLabel(entry)}`}
                    disabled={busy}
                    onClick={() => void remove(entry)}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
