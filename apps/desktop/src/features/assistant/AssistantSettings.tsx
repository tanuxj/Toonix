/**
 * Settings → Assistant: how the chat connects (an API key for Claude or another provider, or the user's
 * Claude Code), and for Claude how hard it thinks. The key goes
 * straight to the OS credential store through the backend; the window only learns whether one is saved
 * and its last characters.
 */
import { CircleCheck, KeyRound, PlugZap, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import {
  backend,
  errorMessage,
  type AssistantConnection,
  type AssistantEffort,
} from "../../platform/backend";
import { Button } from "../../ui/Button";
import { Field } from "../../ui/fields";
import { confirmAction } from "../../ui/overlays";
import {
  clearAssistantKey,
  refreshAssistantKey,
  saveAssistantKey,
  useAssistantKey,
  useAssistantPrefs,
} from "./assistantSession";
import { ClaudeAppsSettings } from "./ClaudeAppsSettings";
import { refreshClaudeCode, useClaudeCode } from "./claudeCodeChat";
import { setMcpEnabled, useMcp } from "./mcpBridge";
import { OtherProviderSettings } from "./ProviderSettings";
import { PROVIDERS, type ProviderId } from "./providers";
import "./assistant.css";

const EFFORTS: { id: AssistantEffort; label: string; hint: string }[] = [
  { id: "low", label: "Quick", hint: "Fastest and cheapest. Good for small, clear edits." },
  { id: "medium", label: "Balanced", hint: "Recommended for most requests." },
  {
    id: "high",
    label: "Thorough",
    hint: "Thinks longer. Best for big multi-scene changes; uses more tokens.",
  },
];

/** Where the panel's chat goes: the API (key) or the user's own Claude Code (their Claude plan). */
function ChatRoute() {
  const via = useAssistantPrefs((s) => s.chatVia);
  const setVia = useAssistantPrefs((s) => s.setChatVia);
  const provider = useAssistantPrefs((s) => s.provider);
  const setProvider = useAssistantPrefs((s) => s.setProvider);
  const claudeCode = useClaudeCode((s) => s.status);
  const checking = useClaudeCode((s) => s.checking);

  useEffect(() => {
    if (via === "claudeCode") void refreshClaudeCode();
  }, [via]);

  const choose = (next: "api" | "claudeCode") => {
    setVia(next);
    // Claude Code reaches Toonix's tools through the local connection, so it has to be on.
    if (next === "claudeCode" && useMcp.getState().status?.enabled !== true) void setMcpEnabled(true);
  };

  return (
    <fieldset className="chat-route">
      <legend className="tx-field-label">The chat in Toonix uses</legend>
      <label className="mcp-switch">
        <input
          type="radio"
          name="chat-route"
          checked={via === "api"}
          onChange={() => {
            choose("api");
          }}
        />
        An API key (Claude, OpenAI, Grok, DeepSeek, Gemini, local models… pay per use)
      </label>
      <label className="mcp-switch">
        <input
          type="radio"
          name="chat-route"
          checked={via === "claudeCode"}
          onChange={() => {
            choose("claudeCode");
          }}
        />
        My Claude Code (my Claude plan, no API key)
      </label>
      {via === "api" && (
        <Field label="Service" htmlFor="chat-provider">
          <select
            id="chat-provider"
            className="tx-select"
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value as ProviderId);
            }}
          >
            {PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {via === "claudeCode" && (
        <p className="tx-field-hint" role="status">
          {checking || !claudeCode
            ? "Looking for Claude Code…"
            : claudeCode.installed
              ? `Found ${claudeCode.version ?? "Claude Code"}. Messages run through it with only Toonix's tools: no files, shell or web. For your own use on this computer.`
              : "Claude Code was not found. Install it and run claude once to log in."}
        </p>
      )}
    </fieldset>
  );
}

export function AssistantSettings() {
  const status = useAssistantKey((s) => s.status);
  const unavailable = useAssistantKey((s) => s.error);
  const effort = useAssistantPrefs((s) => s.effort);
  const via = useAssistantPrefs((s) => s.chatVia);
  const provider = useAssistantPrefs((s) => s.provider);
  const setEffort = useAssistantPrefs((s) => s.setEffort);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [connection, setConnection] = useState<AssistantConnection | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  useEffect(() => {
    void refreshAssistantKey();
  }, []);

  const test = async () => {
    setTesting(true);
    setTestError(null);
    try {
      setConnection(await backend.assistantTest());
    } catch (error) {
      setConnection(null);
      setTestError(errorMessage(error));
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (!draft.trim()) return;
    setSaving(true);
    const ok = await saveAssistantKey(draft);
    setSaving(false);
    if (ok) {
      setDraft("");
      await test();
    }
  };

  const remove = async () => {
    const yes = await confirmAction({
      title: "Remove the Anthropic key?",
      message: "Toonix forgets the key on this computer. The assistant stays off until a key is added again.",
      confirmLabel: "Remove key",
      danger: true,
    });
    if (yes && (await clearAssistantKey())) {
      setConnection(null);
      setTestError(null);
    }
  };

  const effortHint = EFFORTS.find((e) => e.id === effort)?.hint;

  return (
    <div className="tx-form">
      <ChatRoute />
      {via === "api" && provider !== "anthropic" ? (
        <OtherProviderSettings key={provider} provider={provider} />
      ) : (
        <>
          <p className="settings-intro">
            With an API key, the assistant uses <strong>Claude</strong> with your own Anthropic account. Your
            key is kept in the system credential store, never in project files, and is only sent to Anthropic.
            When you send a message, Claude receives it with a summary of the open project; nothing is sent
            before you press Send.
          </p>
          {unavailable ? (
            <p className="tx-form-error" role="alert">
              {unavailable}
            </p>
          ) : status?.configured ? (
            <Field label="Anthropic API key">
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
              <label className="tx-field-label" htmlFor="assistant-key">
                {status?.configured ? "Replace the key" : "Anthropic API key"}
              </label>
              <div className="location-row">
                <input
                  id="assistant-key"
                  className="tx-input"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="sk-ant-…"
                  value={draft}
                  maxLength={300}
                  onChange={(e) => {
                    setDraft(e.target.value);
                  }}
                />
                <Button type="submit" size="sm" variant="primary" loading={saving} disabled={!draft.trim()}>
                  Save key
                </Button>
              </div>
              <div className="tx-field-hint">
                Create one in the Anthropic Console (console.anthropic.com) under API keys.
              </div>
            </form>
          )}
          {connection && (
            <div className="voice-account" role="status" aria-label="Anthropic connection">
              <div className="voice-account-head">
                <CircleCheck className="tx-icon check-pass" aria-hidden />
                <span>
                  Connected · <strong>{connection.displayName}</strong>
                </span>
              </div>
            </div>
          )}
          {testError && (
            <p className="tx-form-error" role="alert">
              {testError}
            </p>
          )}
          <Field label="Thinking" htmlFor="assistant-effort" hint={effortHint}>
            <select
              id="assistant-effort"
              className="tx-select"
              value={effort}
              onChange={(e) => {
                setEffort(e.target.value as AssistantEffort);
              }}
            >
              {EFFORTS.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label}
                </option>
              ))}
            </select>
          </Field>
          <p className="tx-field-hint">
            If Claude Opus 5.5 declines a request on safety grounds, Anthropic retries it on a fallback model
            in the same call.
          </p>
        </>
      )}
      <ClaudeAppsSettings />
    </div>
  );
}
