/**
 * Settings → Voices: the user's own ElevenLabs API key. The key is typed here once and handed to the
 * backend, which keeps it in the OS credential store; the window only ever learns whether a key is saved
 * and its last four characters.
 */
import { CircleCheck, KeyRound, PlugZap, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { backend, errorMessage, type VoiceAccount } from "../../platform/backend";
import { Button } from "../../ui/Button";
import { Field } from "../../ui/fields";
import { confirmAction } from "../../ui/overlays";
import { clearKey, PROVIDER, refreshKeyStatus, saveKey, useVoiceKey } from "./voiceActions";
import "./voice.css";

function formatCount(n: number): string {
  return n.toLocaleString("en-US");
}

function AccountSummary({ account }: { account: VoiceAccount }) {
  const left = Math.max(0, account.characterLimit - account.charactersUsed);
  const share = account.characterLimit > 0 ? account.charactersUsed / account.characterLimit : 0;
  const resets = account.resetsAt
    ? new Date(account.resetsAt * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" })
    : null;
  return (
    <div className="voice-account" role="status" aria-label="ElevenLabs account">
      <div className="voice-account-head">
        <CircleCheck className="tx-icon check-pass" aria-hidden />
        <span>
          Connected · <strong className="voice-tier">{account.tier}</strong> plan
        </span>
      </div>
      <div
        className="voice-usage-bar"
        role="meter"
        aria-label="Characters used this period"
        aria-valuemin={0}
        aria-valuemax={account.characterLimit}
        aria-valuenow={account.charactersUsed}
      >
        <span style={{ width: `${String(Math.min(100, share * 100))}%` }} />
      </div>
      <p className="tx-field-hint tabular">
        {formatCount(account.charactersUsed)} of {formatCount(account.characterLimit)} characters used ·{" "}
        {formatCount(left)} left{resets ? ` · resets ${resets}` : ""}
      </p>
    </div>
  );
}

export function VoicesSettings() {
  const status = useVoiceKey((s) => s.status);
  const unavailable = useVoiceKey((s) => s.error);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [account, setAccount] = useState<VoiceAccount | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  useEffect(() => {
    void refreshKeyStatus();
  }, []);

  const test = async () => {
    setTesting(true);
    setTestError(null);
    try {
      setAccount(await backend.voiceAccount(PROVIDER));
    } catch (error) {
      setAccount(null);
      setTestError(errorMessage(error));
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (!draft.trim()) return;
    setSaving(true);
    const ok = await saveKey(draft);
    setSaving(false);
    if (ok) {
      setDraft("");
      await test();
    }
  };

  const remove = async () => {
    const yes = await confirmAction({
      title: "Remove the ElevenLabs key?",
      message:
        "Toonix forgets the key on this computer. Voices already generated stay in your projects; new lines cannot be voiced until a key is added again.",
      confirmLabel: "Remove key",
      danger: true,
    });
    if (yes && (await clearKey())) {
      setAccount(null);
      setTestError(null);
    }
  };

  return (
    <div className="tx-form">
      <p className="settings-intro">
        Toonix voices script lines with <strong>ElevenLabs</strong>, using your own account. Your key is kept
        in the {navigator.userAgent.includes("Mac") ? "macOS Keychain" : "system credential store"}, never in
        project files, and is only sent to ElevenLabs.
      </p>
      {unavailable ? (
        <p className="tx-form-error" role="alert">
          {unavailable}
        </p>
      ) : status?.configured ? (
        <Field label="ElevenLabs API key">
          <div className="location-row">
            <KeyRound className="tx-icon" aria-hidden />
            <span className="voice-key-saved">
              Saved key ending in <span className="mono">{status.hint?.replace("…", "") ?? "····"}</span>
            </span>
            <Button size="sm" icon={PlugZap} loading={testing} onClick={() => void test()}>
              Test connection
            </Button>
            <Button size="sm" variant="ghost" icon={Trash2} onClick={() => void remove()}>
              Remove
            </Button>
          </div>
        </Field>
      ) : null}
      {!unavailable && (
        <form
          className="tx-field"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="tx-field-label" htmlFor="voice-key">
            {status?.configured ? "Replace the key" : "ElevenLabs API key"}
          </label>
          <div className="location-row">
            <input
              id="voice-key"
              className="tx-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="sk_…"
              value={draft}
              maxLength={200}
              onChange={(e) => {
                setDraft(e.target.value);
              }}
            />
            <Button type="submit" size="sm" variant="primary" loading={saving} disabled={!draft.trim()}>
              Save key
            </Button>
          </div>
          <div className="tx-field-hint">
            Create one on elevenlabs.io under Developers → API keys. It needs Text to Speech, plus read access
            to Voices and User.
          </div>
        </form>
      )}
      {account && <AccountSummary account={account} />}
      {testError && (
        <p className="tx-form-error" role="alert">
          {testError}
        </p>
      )}
    </div>
  );
}
