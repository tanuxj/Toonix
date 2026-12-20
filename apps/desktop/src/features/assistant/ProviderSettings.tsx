/**
 * Settings → Assistant for providers other than Claude (OpenAI, Grok, DeepSeek, Gemini, Mistral, Groq,
 * OpenRouter, or a local/custom server): the key (kept in the OS credential store like the others), the
 * model, and a connection test. The key goes straight to the backend; the window only learns that one
 * is saved and its last characters.
 */
import { CircleCheck, KeyRound, PlugZap, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { backend, errorMessage, type LlmConnection } from "../../platform/backend";
import { Button } from "../../ui/Button";
import { Field } from "../../ui/fields";
import { confirmAction } from "../../ui/overlays";
import {
  clearLlmKey,
  modelFor,
  refreshLlmKey,
  saveLlmKey,
  useAssistantPrefs,
  useLlmKeys,
} from "./assistantSession";
import { providerInfo, shortName, type ProviderId } from "./providers";

/** Remounted per provider (see the key), so each starts without the last one's test result. */
export function OtherProviderSettings({ provider }: { provider: Exclude<ProviderId, "anthropic"> }) {
  const info = providerInfo(provider);
  const custom = provider === "custom";
  const status = useLlmKeys((s) => s.status[provider]);
  const keyError = useLlmKeys((s) => s.error);
  const models = useAssistantPrefs((s) => s.models);
  const setModel = useAssistantPrefs((s) => s.setModel);
  const customUrl = useAssistantPrefs((s) => s.customUrl);
  const setCustomUrl = useAssistantPrefs((s) => s.setCustomUrl);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [connection, setConnection] = useState<LlmConnection | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const model = modelFor(provider, models);
  const short = shortName(info);

  useEffect(() => {
    void refreshLlmKey(provider);
  }, [provider]);

  const test = async () => {
    setTesting(true);
    setTestError(null);
    try {
      setConnection(await backend.llmTest(provider, custom ? customUrl : null, model));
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
    const ok = await saveLlmKey(provider, draft);
    setSaving(false);
    if (ok) {
      setDraft("");
      await test();
    }
  };

  const remove = async () => {
    const yes = await confirmAction({
      title: custom ? "Remove the key?" : `Remove the ${short} key?`,
      message:
        "Toonix forgets the key on this computer. Chat with this provider stays off until it is added again.",
      confirmLabel: "Remove key",
      danger: true,
    });
    if (yes && (await clearLlmKey(provider))) {
      setConnection(null);
      setTestError(null);
    }
  };

  return (
    <div className="tx-form">
      <p className="settings-intro">
        {custom ? (
          <>
            Use any server that speaks the OpenAI chat API, such as <strong>Ollama</strong> or{" "}
            <strong>LM Studio</strong> on this computer (no key needed) or a service you run yourself.
          </>
        ) : (
          <>
            Chat with <strong>{info.name}</strong> using your own account. Your key is kept in the system
            credential store, never in project files, and is only sent to {short}.
          </>
        )}{" "}
        When you send a message, the model receives it with a summary of the open project; nothing is sent
        before you press Send. The model needs to support tool calling to change the project. Quality varies
        by model: Claude is what Toonix is tuned for.
      </p>
      {custom && (
        <Field
          label="Address"
          htmlFor="llm-url"
          hint="Starts with https://, or http://localhost for this computer. Example: http://localhost:11434/v1"
        >
          <input
            id="llm-url"
            className="tx-input"
            spellCheck={false}
            placeholder="http://localhost:11434/v1"
            value={customUrl}
            maxLength={300}
            onChange={(e) => {
              setCustomUrl(e.target.value);
            }}
          />
        </Field>
      )}
      <Field
        label="Model"
        htmlFor="llm-model"
        hint={
          custom ? "The model name your server uses." : `Suggested: ${info.model}. Type another to change it.`
        }
      >
        <input
          id="llm-model"
          className="tx-input mono"
          spellCheck={false}
          value={models[provider] ?? info.model}
          maxLength={120}
          onChange={(e) => {
            setModel(provider, e.target.value);
          }}
        />
      </Field>
      {keyError ? (
        <p className="tx-form-error" role="alert">
          {keyError}
        </p>
      ) : status?.configured ? (
        <Field label={custom ? "API key" : `${short} API key`}>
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
      {!keyError && (
        <form
          className="tx-field"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="tx-field-label" htmlFor="llm-key">
            {status?.configured ? "Replace the key" : custom ? "API key (optional)" : "API key"}
          </label>
          <div className="location-row">
            <input
              id="llm-key"
              className="tx-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={info.keyHint}
              value={draft}
              maxLength={300}
              onChange={(e) => {
                setDraft(e.target.value);
              }}
            />
            <Button type="submit" size="sm" variant="primary" loading={saving} disabled={!draft.trim()}>
              Save key
            </Button>
            {custom && !status?.configured && (
              <Button size="sm" icon={PlugZap} loading={testing} onClick={() => void test()}>
                Test connection
              </Button>
            )}
          </div>
          {info.keyPage && <div className="tx-field-hint">Create one at {info.keyPage}.</div>}
        </form>
      )}
      {connection && (
        <div className="voice-account" role="status" aria-label="Provider connection">
          <div className="voice-account-head">
            <CircleCheck className="tx-icon check-pass" aria-hidden />
            <span>
              Connected
              {connection.models > 0 && ` · ${String(connection.models)} models`}
              {!connection.modelFound && ` · “${model}” is not in its list, check the name`}
            </span>
          </div>
        </div>
      )}
      {testError && (
        <p className="tx-form-error" role="alert">
          {testError}
        </p>
      )}
    </div>
  );
}
