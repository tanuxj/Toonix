/**
 * What Toonix read from the script: the cast (each speaker, and the library character who plays them)
 * and every line, with an editor for the selected one (kind, speaker, direction, timing, scene link)
 * and a jump to its scene.
 */
import {
  scriptLines,
  type CharacterId,
  type ScriptBlock,
  type ScriptBlockId,
  type SceneId,
} from "@toonix/core";
import {
  ArrowRight,
  Clapperboard,
  Footprints,
  MessageSquare,
  Mic,
  StickyNote,
  UserPlus,
  AudioLines,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo } from "react";
import { requireEditor, useDocument } from "../../stores/session";
import { Button, IconButton } from "../../ui/Button";
import { CommitTextField, NumberField } from "../../ui/fields";
import { toast } from "../../ui/overlays";
import { goToLine, useStoryView } from "./storyState";
import { LineVoice, VoiceAllBar } from "../voice/LineVoice";
import { openVoiceDialog, VoiceDialog } from "../voice/VoiceDialog";
import { refreshKeyStatus } from "../voice/voiceActions";

const KIND: Record<ScriptBlock["kind"], { label: string; icon: LucideIcon }> = {
  heading: { label: "Scene heading", icon: Clapperboard },
  action: { label: "Action", icon: Footprints },
  dialogue: { label: "Dialogue", icon: MessageSquare },
  narration: { label: "Narration", icon: Mic },
  note: { label: "Note", icon: StickyNote },
};

function report(result: { ok: true } | { ok: false; error: { message: string } }): boolean {
  if (!result.ok) toast("error", result.error.message);
  return result.ok;
}

/** Opens the voice dialog for a character or the narrator, showing the voice in use. */
function VoiceButton({ characterId }: { characterId: CharacterId | "narrator" }) {
  const voice = useDocument((d) =>
    characterId === "narrator" ? d.narratorVoice?.voiceName : d.characters[characterId]?.voice?.voiceName,
  );
  const name = useDocument((d) =>
    characterId === "narrator" ? "the narrator" : (d.characters[characterId]?.name ?? "the character"),
  );
  return (
    <button
      type="button"
      className={`cast-voice${voice ? "" : " is-empty"}`}
      aria-label={voice ? `Voice for ${name}: ${voice}` : `Choose a voice for ${name}`}
      title={voice ? `Voice: ${voice}` : "Choose a voice"}
      onClick={() => {
        openVoiceDialog(characterId);
      }}
    >
      <AudioLines className="tx-icon" aria-hidden />
      <span>{voice ?? "Voice"}</span>
    </button>
  );
}

function CastSection() {
  const blocks = useDocument((d) => d.script.blocks);
  const characters = useDocument((d) => d.characters);
  const cast = useMemo(() => {
    const map = new Map<string, { name: string; lines: number; characterIds: Set<string> }>();
    for (const b of blocks) {
      if (b.kind !== "dialogue") continue;
      const key = b.speaker.trim().toLowerCase();
      const entry = map.get(key) ?? { name: b.speaker.trim(), lines: 0, characterIds: new Set<string>() };
      entry.lines++;
      entry.characterIds.add(b.characterId ?? "");
      map.set(key, entry);
    }
    return [...map.values()];
  }, [blocks]);
  const list = Object.values(characters).sort((a, b) => a.name.localeCompare(b.name));
  const narration = blocks.filter((b) => b.kind === "narration").length;
  return (
    <section className="breakdown-section" aria-labelledby="cast-title">
      <h3 id="cast-title" className="inspector-section-title">
        Cast
      </h3>
      {narration > 0 && (
        <div className="cast-row cast-row--narrator">
          <span className="cast-name">Narrator</span>
          <span className="rig-list-meta tabular">
            {narration} {narration === 1 ? "line" : "lines"}
          </span>
          <VoiceButton characterId="narrator" />
        </div>
      )}
      {cast.length === 0 ? (
        <p className="inspector-note">Speakers appear here once the script has dialogue (Name: line).</p>
      ) : (
        <ul className="cast-list" aria-label="Cast">
          {cast.map((c) => {
            const ids = [...c.characterIds];
            const value = ids.length === 1 ? (ids[0] ?? "") : "mixed";
            return (
              <li key={c.name.toLowerCase()} className="cast-row">
                <span className="cast-name">{c.name}</span>
                <span className="rig-list-meta tabular">
                  {c.lines} {c.lines === 1 ? "line" : "lines"}
                </span>
                <select
                  className="tx-input cast-select"
                  aria-label={`Character playing ${c.name}`}
                  value={value}
                  onChange={(e) => {
                    report(
                      requireEditor().execute("script.assignCharacter", {
                        speaker: c.name,
                        characterId: e.target.value ? (e.target.value as CharacterId) : null,
                      }),
                    );
                  }}
                >
                  {value === "mixed" && (
                    <option value="mixed" disabled>
                      Several
                    </option>
                  )}
                  <option value="">Not assigned</option>
                  {list.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.name}
                    </option>
                  ))}
                </select>
                {value !== "" && value !== "mixed" && <VoiceButton characterId={value as CharacterId} />}
                {value === "" && (
                  <IconButton
                    size="sm"
                    icon={UserPlus}
                    label={`New character “${c.name}”`}
                    onClick={() => {
                      const editor = requireEditor();
                      const result = editor.transaction(`New character ${c.name}`, (tx) => {
                        const made = tx.execute("character.create", { name: c.name.slice(0, 120) });
                        tx.execute("script.assignCharacter", {
                          speaker: c.name,
                          characterId: made.characterId,
                        });
                      });
                      if (report(result))
                        toast(
                          "success",
                          `${c.name} added to the character library`,
                          "Draw them from the Characters tab.",
                        );
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function LineEditor({ block }: { block: ScriptBlock }) {
  const sceneMap = useDocument((d) => d.scenes);
  const order = useDocument((d) => d.sceneOrder);
  const scenes = useMemo(
    () => order.map((id) => sceneMap[id]).filter((s) => s !== undefined),
    [order, sceneMap],
  );
  const update = (change: {
    kind?: ScriptBlock["kind"];
    text?: string;
    speaker?: string;
    direction?: string;
    seconds?: number | null;
  }) => report(requireEditor().execute("script.updateLine", { blockId: block.id, ...change }));
  const spoken = block.kind === "dialogue" || block.kind === "narration";
  return (
    <div className="line-editor" role="group" aria-label="Edit line">
      <div className="inspector-grid">
        <label className="tx-number">
          <span className="tx-number-label">Kind</span>
          <select
            className="tx-input"
            aria-label="Line kind"
            value={block.kind}
            onChange={(e) => {
              update({ kind: e.target.value as ScriptBlock["kind"] });
            }}
          >
            {Object.entries(KIND).map(([kind, k]) => (
              <option key={kind} value={kind}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        {block.kind !== "heading" && block.kind !== "note" && (
          <NumberField
            label="Timing"
            value={block.seconds ?? 0}
            precision={1}
            step={0.5}
            min={0}
            max={3600}
            suffix="s"
            onCommit={(seconds) => {
              update({ seconds: seconds > 0 ? seconds : null });
            }}
          />
        )}
      </div>
      {block.kind === "dialogue" && (
        <CommitTextField
          label="Speaker"
          value={block.speaker}
          onCommit={(speaker) => {
            update({ speaker });
          }}
        />
      )}
      {spoken && (
        <CommitTextField
          label="Direction"
          value={block.direction}
          placeholder="whispering, excited, slowly…"
          onCommit={(direction) => {
            update({ direction });
          }}
        />
      )}
      <CommitTextField
        label="Text"
        value={block.text}
        maxLength={20_000}
        onCommit={(text) => {
          update({ text });
        }}
      />
      {spoken && <LineVoice block={block} />}
      {block.kind === "heading" && (
        <label className="tx-number">
          <span className="tx-number-label">Scene</span>
          <select
            className="tx-input"
            aria-label="Linked scene"
            value={block.sceneId ?? ""}
            onChange={(e) => {
              report(
                requireEditor().execute("script.linkScene", {
                  blockId: block.id,
                  sceneId: e.target.value ? (e.target.value as SceneId) : null,
                }),
              );
            }}
          >
            <option value="">Not linked</option>
            {scenes.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {block.sceneId && (
        <Button
          size="sm"
          icon={ArrowRight}
          onClick={() => {
            goToLine(block.id);
          }}
        >
          Open its scene
        </Button>
      )}
    </div>
  );
}

export function ScriptBreakdown({ onReveal }: { onReveal: (line: number) => void }) {
  const blocks = useDocument((d) => d.script.blocks);
  const sceneNames = useDocument((d) => d.scenes);
  const characters = useDocument((d) => d.characters);
  const selected = useStoryView((s) => s.selectedLine);
  const selectLine = useStoryView((s) => s.selectLine);
  useEffect(() => {
    void refreshKeyStatus();
  }, []);
  const select = (id: ScriptBlockId) => {
    selectLine(id);
    const doc = requireEditor().document;
    const index = doc.script.blocks.findIndex((b) => b.id === id);
    const line = scriptLines(doc)[index];
    if (line) onReveal(line.line);
  };
  return (
    <aside className="script-breakdown" aria-label="Script breakdown">
      <header className="panel-header">
        <h2 className="panel-title">Cast and lines</h2>
      </header>
      <div className="breakdown-scroll">
        <CastSection />
        <section className="breakdown-section" aria-labelledby="lines-title">
          <h3 id="lines-title" className="inspector-section-title">
            Lines <span className="tabular">{blocks.length > 0 ? `· ${String(blocks.length)}` : ""}</span>
          </h3>
          <VoiceAllBar />
          {blocks.length === 0 ? (
            <p className="inspector-note">
              Each line of the script shows here, read as a heading, action, dialogue…
            </p>
          ) : (
            <ol className="line-list" aria-label="Script lines">
              {blocks.map((b) => {
                const K = KIND[b.kind];
                const isSelected = b.id === selected;
                const who =
                  b.kind === "dialogue"
                    ? b.characterId
                      ? characters[b.characterId]?.name
                      : undefined
                    : undefined;
                return (
                  <li
                    key={b.id}
                    className={`line-row line-row--${b.kind}${isSelected ? " is-selected" : ""}`}
                  >
                    <button
                      type="button"
                      className="line-summary"
                      aria-current={isSelected}
                      aria-label={`${K.label}${b.speaker ? ` by ${b.speaker}` : ""}: ${b.text}`}
                      onClick={() => {
                        select(b.id);
                      }}
                    >
                      <K.icon className="tx-icon line-icon" aria-hidden />
                      <span className="line-text">
                        {b.kind === "dialogue" && <strong>{b.speaker}: </strong>}
                        {b.text}
                      </span>
                      <span className="line-chips">
                        {b.direction && <span className="line-chip">{b.direction}</span>}
                        {b.seconds !== null && <span className="line-chip tabular">{b.seconds}s</span>}
                        {b.kind === "dialogue" && !who && (
                          <span className="line-chip is-warn">no character</span>
                        )}
                        {b.kind === "heading" && (
                          <span className={`line-chip${b.sceneId ? "" : " is-warn"}`}>
                            {b.sceneId ? (sceneNames[b.sceneId]?.name ?? "Scene") : "no scene"}
                          </span>
                        )}
                      </span>
                    </button>
                    {isSelected && <LineEditor block={b} />}
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>
      <VoiceDialog />
    </aside>
  );
}
