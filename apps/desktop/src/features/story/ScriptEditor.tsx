/**
 * The script: a plain text editor. Typing is saved into the project (one undo step per pause), and
 * the lines are read as headings, action, dialogue, narration and notes for the breakdown beside it.
 * Free writing works as is; the format hints only add structure.
 */
import { MAX_SCRIPT_LENGTH, sceneNameFromHeading, scriptLines } from "@toonix/core";
import { Clapperboard, HelpCircle } from "lucide-react";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { requireEditor, useDocument } from "../../stores/session";
import { Button, IconButton } from "../../ui/Button";
import { toast } from "../../ui/overlays";
import { useStoryView } from "./storyState";

const COMMIT_DELAY = 700;

export const SCRIPT_EXAMPLE = `Scene 1 — Bedroom

Action:
A boy sits on his bed looking at his phone.

Dialogue:
Boy: "I wonder if anyone replied."

Action:
His phone receives a notification. [2s]

Dialogue:
Boy (surprised): "Wait, what?"`;

export interface ScriptEditorHandle {
  /** Selects a source line in the editor and scrolls it into view. */
  revealLine: (line: number) => void;
}

function commit(text: string): void {
  const editor = requireEditor();
  if (text === editor.document.script.source) return;
  const result = editor.execute("script.setText", { text });
  if (!result.ok) toast("error", "The script could not be saved", result.error.message);
}

export const ScriptEditor = forwardRef<ScriptEditorHandle>(function ScriptEditor(_props, ref) {
  const source = useDocument((d) => d.script.source);
  const unlinked = useDocument(
    (d) => d.script.blocks.filter((b) => b.kind === "heading" && !(b.sceneId && d.scenes[b.sceneId])).length,
  );
  /** The text being typed; null while the writer is elsewhere, so undo and edits from elsewhere show. */
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? source;
  const [help, setHelp] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const selectLine = useStoryView((s) => s.selectLine);

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
    },
    [],
  );

  useImperativeHandle(ref, () => ({
    revealLine: (line) => {
      const el = area.current;
      if (!el) return;
      const lines = el.value.split("\n");
      const start = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0);
      const end = start + (lines[line]?.length ?? 0);
      el.focus();
      el.setSelectionRange(start, end);
      const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 22;
      el.scrollTop = Math.max(0, line * lineHeight - el.clientHeight / 3);
    },
  }));

  const schedule = (text: string) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      commit(text);
    }, COMMIT_DELAY);
  };

  /** Picks the block under the caret, so the breakdown follows the writer. */
  const followCaret = () => {
    const el = area.current;
    if (!el) return;
    const line = el.value.slice(0, el.selectionStart).split("\n").length - 1;
    const doc = requireEditor().document;
    if (el.value !== doc.script.source) return;
    const index = scriptLines(doc).findIndex((l) => l.line === line);
    const block = index >= 0 ? doc.script.blocks[index] : undefined;
    if (block) selectLine(block.id);
  };

  const makeScenes = () => {
    commit(area.current?.value ?? text);
    const result = requireEditor().execute("script.createScenes", {});
    if (!result.ok) {
      toast("error", result.error.message);
      return;
    }
    const n = result.value.sceneIds.length;
    const doc = requireEditor().document;
    toast(
      "success",
      n === 1 ? "1 scene made" : `${String(n)} scenes made`,
      result.value.sceneIds.map((id) => doc.scenes[id]?.name ?? "").join(", "),
    );
  };

  const empty = text.trim() === "";
  return (
    <section className="script-editor" aria-labelledby="script-title">
      <header className="panel-header">
        <h2 id="script-title" className="panel-title">
          Script
        </h2>
        <div className="script-actions">
          <Button
            size="sm"
            icon={Clapperboard}
            disabled={unlinked === 0}
            title={
              unlinked === 0
                ? "Every scene heading already has a scene"
                : "Make a scene for each heading that has none, as long as its lines"
            }
            onClick={makeScenes}
          >
            {unlinked > 0 ? `Make ${String(unlinked)} ${unlinked === 1 ? "scene" : "scenes"}` : "Scenes made"}
          </Button>
          <IconButton
            icon={HelpCircle}
            label="How to write the script"
            active={help}
            onClick={() => {
              setHelp(!help);
            }}
          />
        </div>
      </header>
      {help && (
        <div className="script-help" role="note">
          <p>Write freely: every line becomes action. Add structure when you want it:</p>
          <ul>
            <li>
              <code>Scene 2 — Park</code>, <code>INT. KITCHEN - NIGHT</code> or <code># Park</code> start a
              scene (here: “{sceneNameFromHeading("Scene 2 — Park")}”).
            </li>
            <li>
              <code>Boy: Hello!</code> is dialogue; <code>Boy (whispering): Hello</code> adds direction.
            </li>
            <li>
              <code>Narrator: Years passed.</code> is narration; <code>// note</code> is a note to yourself.
            </li>
            <li>
              <code>Action:</code>, <code>Dialogue:</code> or <code>Narration:</code> on their own line set
              how the next lines are read; <code>[3s]</code> gives a line its timing.
            </li>
          </ul>
        </div>
      )}
      <div className="script-body">
        <textarea
          ref={area}
          className="script-text"
          aria-label="Script text"
          spellCheck
          maxLength={MAX_SCRIPT_LENGTH}
          placeholder={"Start writing your story…\n\n" + SCRIPT_EXAMPLE}
          value={text}
          onFocus={() => {
            setDraft(source);
          }}
          onChange={(e) => {
            setDraft(e.target.value);
            schedule(e.target.value);
          }}
          onBlur={(e) => {
            window.clearTimeout(timer.current);
            commit(e.target.value);
            setDraft(null);
          }}
          onKeyUp={followCaret}
          onClick={followCaret}
        />
        {empty && draft === null && (
          <div className="script-empty">
            <Button
              size="sm"
              onClick={() => {
                commit(SCRIPT_EXAMPLE);
              }}
            >
              Start from an example
            </Button>
          </div>
        )}
      </div>
    </section>
  );
});
