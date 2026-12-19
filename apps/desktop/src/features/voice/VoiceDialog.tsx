/**
 * Choosing who speaks for a character or the narrator: the account's ElevenLabs voices with search and
 * samples, and how the chosen voice speaks (model, stability, similarity, style, speed, speaker boost).
 * Every change is a command, so it can be undone.
 */
import {
  DEFAULT_SPEECH_SETTINGS,
  type ProjectDocument,
  type SpeechSettings,
  type VoiceAssignment,
} from "@toonix/core";
import { Check, CircleStop, KeyRound, Play, RefreshCw, RotateCcw, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import type { VoiceInfo } from "../../platform/backend";
import { requireEditor, useDocument } from "../../stores/session";
import { Button, IconButton } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { NumberField } from "../../ui/fields";
import { toast } from "../../ui/overlays";
import {
  loadVoices,
  openVoiceSettings,
  previewVoice,
  PROVIDER,
  refreshKeyStatus,
  SPEECH_MODELS,
  stopSample,
  useSample,
  useVoiceKey,
  useVoiceLibrary,
  voiceFor,
  type VoiceTarget,
} from "./voiceActions";
import "./voice.css";

export const useVoiceDialog = create<{ target: VoiceTarget | null }>()(() => ({ target: null }));

export function openVoiceDialog(target: VoiceTarget): void {
  useVoiceDialog.setState({ target });
}

function targetName(doc: ProjectDocument, target: VoiceTarget): string {
  return target === "narrator" ? "the narrator" : (doc.characters[target]?.name ?? "the character");
}

function report(result: { ok: true } | { ok: false; error: { message: string } }): boolean {
  if (!result.ok) toast("error", result.error.message);
  return result.ok;
}

function describe(voice: VoiceInfo): string {
  const labels = Object.entries(voice.labels)
    .filter(([key]) => ["gender", "age", "accent", "descriptive", "use_case", "use case"].includes(key))
    .map(([, value]) => value.replace(/_/g, " "));
  return labels.join(" · ");
}

function SpeechEditor({ target, voice }: { target: VoiceTarget; voice: VoiceAssignment }) {
  const set = (settings: Partial<SpeechSettings>) =>
    report(requireEditor().execute("voice.updateSettings", { target, settings }));
  const s = voice.settings;
  const isDefault = (Object.keys(DEFAULT_SPEECH_SETTINGS) as (keyof SpeechSettings)[]).every(
    (k) => s[k] === DEFAULT_SPEECH_SETTINGS[k],
  );
  return (
    <section className="voice-speech" aria-labelledby="voice-speech-title">
      <header className="voice-speech-head">
        <h3 id="voice-speech-title" className="inspector-section-title">
          How {voice.voiceName || "the voice"} speaks
        </h3>
        <Button
          size="sm"
          variant="ghost"
          icon={RotateCcw}
          disabled={isDefault}
          onClick={() => {
            set({ ...DEFAULT_SPEECH_SETTINGS });
          }}
        >
          Defaults
        </Button>
      </header>
      <div className="voice-speech-grid">
        <label className="tx-number voice-model">
          <span className="tx-number-label">Model</span>
          <select
            className="tx-input"
            aria-label="Speech model"
            value={s.modelId}
            onChange={(e) => {
              set({ modelId: e.target.value });
            }}
          >
            {!SPEECH_MODELS.some((m) => m.id === s.modelId) && <option value={s.modelId}>{s.modelId}</option>}
            {SPEECH_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} — {m.hint}
              </option>
            ))}
          </select>
        </label>
        <NumberField
          label="Stability"
          value={s.stability}
          min={0}
          max={1}
          step={0.05}
          precision={2}
          onCommit={(stability) => {
            set({ stability });
          }}
        />
        <NumberField
          label="Similarity"
          value={s.similarity}
          min={0}
          max={1}
          step={0.05}
          precision={2}
          onCommit={(similarity) => {
            set({ similarity });
          }}
        />
        <NumberField
          label="Style"
          value={s.style}
          min={0}
          max={1}
          step={0.05}
          precision={2}
          onCommit={(style) => {
            set({ style });
          }}
        />
        <NumberField
          label="Speed"
          value={s.speed}
          min={0.7}
          max={1.2}
          step={0.05}
          precision={2}
          onCommit={(speed) => {
            set({ speed });
          }}
        />
        <label className="inspector-check voice-boost">
          <input
            type="checkbox"
            checked={s.speakerBoost}
            onChange={(e) => {
              set({ speakerBoost: e.target.checked });
            }}
          />
          Speaker boost
        </label>
      </div>
      <p className="tx-field-hint">
        Lower stability is more expressive, higher is steadier. Changes apply to lines voiced from now on.
      </p>
    </section>
  );
}

function VoiceRow({ voice, inUse, onUse }: { voice: VoiceInfo; inUse: boolean; onUse: () => void }) {
  const playing = useSample((s) => s.playing === `voice:${voice.id}`);
  const about = describe(voice);
  return (
    <li className={`voice-row${inUse ? " is-current" : ""}`}>
      <IconButton
        size="sm"
        icon={playing ? CircleStop : Play}
        label={playing ? `Stop ${voice.name} sample` : `Play ${voice.name} sample`}
        disabled={!voice.previewUrl}
        onClick={() => void previewVoice(voice)}
      />
      <div className="voice-row-text">
        <span className="voice-row-name">{voice.name}</span>
        <span className="voice-row-about">{about || voice.category || "Voice"}</span>
      </div>
      {inUse ? (
        <span className="voice-in-use">
          <Check className="tx-icon" aria-hidden /> In use
        </span>
      ) : (
        <Button size="sm" onClick={onUse} aria-label={`Use ${voice.name}`}>
          Use this voice
        </Button>
      )}
    </li>
  );
}

function VoiceBrowser({ target, current }: { target: VoiceTarget; current: VoiceAssignment | null }) {
  const voices = useVoiceLibrary((s) => s.voices);
  const status = useVoiceLibrary((s) => s.status);
  const error = useVoiceLibrary((s) => s.error);
  const [query, setQuery] = useState("");
  useEffect(() => {
    void loadVoices();
  }, []);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = voices ?? [];
    if (!q) return list;
    return list.filter((v) =>
      [v.name, v.category, v.description, ...Object.values(v.labels)].some((t) =>
        t.toLowerCase().includes(q),
      ),
    );
  }, [voices, query]);
  return (
    <section className="voice-browser" aria-label="ElevenLabs voices">
      <div className="voice-search">
        <Search className="tx-icon" aria-hidden />
        <input
          className="tx-input"
          type="search"
          aria-label="Search voices"
          placeholder="Search by name, accent, age…"
          value={query}
          data-autofocus
          onChange={(e) => {
            setQuery(e.target.value);
          }}
        />
        <IconButton
          size="sm"
          icon={RefreshCw}
          label="Reload voices"
          disabled={status === "loading"}
          onClick={() => void loadVoices(true)}
        />
      </div>
      {status === "error" ? (
        <div className="voice-empty" role="alert">
          <p>{error}</p>
          <Button size="sm" onClick={() => void loadVoices(true)}>
            Try again
          </Button>
        </div>
      ) : status !== "ready" ? (
        <p className="voice-empty" role="status">
          Loading voices…
        </p>
      ) : shown.length === 0 ? (
        <p className="voice-empty">{query ? `No voices match “${query}”.` : "This account has no voices."}</p>
      ) : (
        <ul className="voice-list" aria-label="Voices">
          {shown.map((v) => (
            <VoiceRow
              key={v.id}
              voice={v}
              inUse={current?.voiceId === v.id}
              onUse={() => {
                report(
                  requireEditor().execute("voice.assign", {
                    target,
                    voice: { provider: PROVIDER, voiceId: v.id, voiceName: v.name.slice(0, 200) },
                  }),
                );
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

export function VoiceDialog() {
  const target = useVoiceDialog((s) => s.target);
  const key = useVoiceKey((s) => s.status);
  const keyError = useVoiceKey((s) => s.error);
  const name = useDocument((d) => (target ? targetName(d, target) : ""));
  const current = useDocument((d) => voiceFor(d, target));
  useEffect(() => {
    if (target) void refreshKeyStatus();
  }, [target]);
  if (!target) return null;
  const close = () => {
    stopSample();
    useVoiceDialog.setState({ target: null });
  };
  return (
    <Dialog
      title={`Voice for ${name}`}
      description={current ? `Speaking as ${current.voiceName}.` : "No voice chosen yet."}
      onClose={close}
      width={640}
      footer={
        <>
          {current && (
            <Button
              variant="ghost"
              icon={X}
              onClick={() => {
                report(requireEditor().execute("voice.assign", { target, voice: null }));
              }}
            >
              Remove voice
            </Button>
          )}
          <span className="voice-footer-spacer" />
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        </>
      }
    >
      <div className="voice-dialog">
        {keyError ? (
          <p className="tx-form-error" role="alert">
            {keyError}
          </p>
        ) : key === null ? (
          <p className="voice-empty" role="status">
            Checking for your ElevenLabs key…
          </p>
        ) : !key.configured ? (
          <div className="voice-empty voice-need-key">
            <KeyRound className="tx-icon" aria-hidden />
            <p>Add your ElevenLabs API key to browse voices and voice lines.</p>
            <Button
              variant="primary"
              onClick={() => {
                close();
                openVoiceSettings();
              }}
            >
              Open Settings → Voices
            </Button>
          </div>
        ) : (
          <VoiceBrowser target={target} current={current} />
        )}
        {current && <SpeechEditor target={target} voice={current} />}
      </div>
    </Dialog>
  );
}
