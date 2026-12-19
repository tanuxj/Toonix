/**
 * A spoken line's voice: generate (or regenerate) its speech, and its takes, each playable, with the one
 * on the timeline marked and any other one usable instead. Also the "Voice all lines" bar.
 */
import type { ScriptBlock } from "@toonix/core";
import { AudioLines, CircleStop, KeyRound, Play, Square } from "lucide-react";
import { useMemo } from "react";
import { useDocument } from "../../stores/session";
import { Button, IconButton } from "../../ui/Button";
import {
  cancelVoiceAll,
  cannotVoice,
  chooseTake,
  currentTakeOf,
  openVoiceSettings,
  playAsset,
  speakerOf,
  takesOf,
  unvoicedLines,
  useSample,
  useVoiceGeneration,
  useVoiceKey,
  voiceAllLines,
  voiceFor,
  voiceLine,
} from "./voiceActions";
import "./voice.css";

function timeOf(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function NeedKey() {
  return (
    <div className="line-voice-key">
      <KeyRound className="tx-icon" aria-hidden />
      <span>Voicing lines needs your ElevenLabs API key.</span>
      <Button size="sm" onClick={openVoiceSettings}>
        Add key
      </Button>
    </div>
  );
}

export function LineVoice({ block }: { block: ScriptBlock }) {
  const problem = useDocument((d) => cannotVoice(d, block));
  const voiceName = useDocument((d) => voiceFor(d, speakerOf(block))?.voiceName ?? null);
  const assets = useDocument((d) => d.assets);
  const current = useDocument((d) => currentTakeOf(d, block));
  const takes = useMemo(() => takesOf(assets, block.id), [assets, block.id]);
  const busy = useVoiceGeneration((s) => s.busy[block.id] === true);
  const batch = useVoiceGeneration((s) => s.batch !== null);
  const playing = useSample((s) => s.playing);
  const key = useVoiceKey((s) => s.status);
  const noKey = key !== null && !key.configured;
  return (
    <section className="line-voice" aria-label="Voice">
      <div className="line-voice-head">
        <span className="line-voice-who">
          <AudioLines className="tx-icon" aria-hidden />
          {voiceName ? voiceName : "No voice"}
        </span>
        <Button
          size="sm"
          variant={takes.length > 0 ? "default" : "primary"}
          loading={busy}
          disabled={problem !== null || noKey || busy || batch}
          onClick={() => void voiceLine(block.id)}
        >
          {busy ? "Generating…" : takes.length > 0 ? "Regenerate" : "Generate voice"}
        </Button>
      </div>
      {noKey ? <NeedKey /> : problem && <p className="inspector-note">{problem}</p>}
      {takes.length > 0 && (
        <ol className="take-list" aria-label="Takes">
          {takes.map((take, i) => {
            const isPlaying = playing === `asset:${take.id}`;
            const onTimeline = take.id === current;
            return (
              <li key={take.id} className={`take-row${onTimeline ? " is-current" : ""}`}>
                <IconButton
                  size="sm"
                  icon={isPlaying ? CircleStop : Play}
                  label={
                    isPlaying
                      ? `Stop take ${String(takes.length - i)}`
                      : `Play take ${String(takes.length - i)}`
                  }
                  onClick={() => {
                    playAsset(take.id, take.file);
                  }}
                />
                <span className="take-name">
                  Take {takes.length - i}
                  <span className="take-meta tabular">
                    {take.generated?.voiceName}
                    {take.durationSec ? ` · ${take.durationSec.toFixed(1)}s` : ""}
                    {take.generated ? ` · ${timeOf(take.generated.createdAt)}` : ""}
                  </span>
                </span>
                {onTimeline ? (
                  <span className="take-current">On timeline</span>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy || batch}
                    aria-label={`Use take ${String(takes.length - i)}`}
                    onClick={() => {
                      chooseTake(block.id, take.id);
                    }}
                  >
                    Use
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** "Voice all lines": how many lines are waiting, progress while it runs, and a way to stop. */
export function VoiceAllBar() {
  const waiting = useDocument((d) => unvoicedLines(d).length);
  const batch = useVoiceGeneration((s) => s.batch);
  const key = useVoiceKey((s) => s.status);
  if (batch) {
    const share = batch.total > 0 ? (batch.done + batch.failed) / batch.total : 0;
    return (
      <div className="voice-all is-running" role="status" aria-label="Voicing lines">
        <div className="voice-all-progress">
          <span className="tabular">
            {batch.cancelled
              ? "Stopping after this line…"
              : `Voicing line ${String(Math.min(batch.total, batch.done + batch.failed + 1))} of ${String(batch.total)}`}
          </span>
          <div className="voice-usage-bar">
            <span style={{ width: `${String(share * 100)}%` }} />
          </div>
        </div>
        <Button size="sm" icon={Square} disabled={batch.cancelled} onClick={cancelVoiceAll}>
          Stop
        </Button>
      </div>
    );
  }
  if (waiting === 0 || (key !== null && !key.configured)) return null;
  return (
    <div className="voice-all">
      <span className="inspector-note">
        {waiting} {waiting === 1 ? "line is" : "lines are"} ready to voice.
      </span>
      <Button size="sm" icon={AudioLines} onClick={() => void voiceAllLines()}>
        Voice all lines
      </Button>
    </div>
  );
}
