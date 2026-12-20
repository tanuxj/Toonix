/**
 * The assistant drawer on the right of the window: the conversation, a row for every change Claude
 * makes (with its outcome), and the composer. Opened from the title bar's Sparkles button or Ctrl+J.
 */
import {
  Ban,
  Check,
  CircleAlert,
  KeyRound,
  LoaderCircle,
  MessageSquarePlus,
  PlugZap,
  SendHorizontal,
  Sparkles,
  Square,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useDialogs } from "../../app/dialogs";
import { useSession } from "../../stores/session";
import { Button, IconButton } from "../../ui/Button";
import {
  canUndoAssistant,
  newChat,
  assistantName,
  refreshAssistantKey,
  refreshLlmKey,
  useLlmKeys,
  useApiReady,
  toggleAssistant,
  undoAssistant,
  useAssistant,
  useAssistantKey,
  useAssistantPrefs,
  type ChatItem,
} from "./assistantSession";
import { PlanBanner } from "../storyplan/PlanEntry";
import { refreshClaudeCode, sendChat, stopChat, useClaudeCode } from "./claudeCodeChat";
import { useMcp } from "./mcpBridge";
import { providerInfo, shortName } from "./providers";
import "./assistant.css";

const STARTERS = [
  "Plan a 30-second cartoon: a boy wakes up, checks his phone, gets a surprising message and runs out of his room.",
  "Turn my script into scenes and cast a character for each speaker.",
  "Give this scene a simple background: sky, ground and a sun.",
  "Make the selected object bounce twice over two seconds.",
  "Pick a fitting voice for every character and the narrator.",
];

const ACTIVITY_ICON = {
  running: LoaderCircle,
  done: Check,
  error: CircleAlert,
  declined: Ban,
} as const;

function Item({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case "user":
      return <div className="ai-msg ai-msg--user selectable">{item.text}</div>;
    case "assistant":
      return <div className="ai-msg ai-msg--assistant selectable">{item.text}</div>;
    case "notice":
      return (
        <div
          className={`ai-notice ai-notice--${item.tone}`}
          role={item.tone === "error" ? "alert" : "status"}
        >
          {item.text}
        </div>
      );
    case "activity": {
      const Icon = ACTIVITY_ICON[item.status];
      return (
        <div className={`ai-activity ai-activity--${item.status}`} title={item.detail || undefined}>
          <Icon className={`tx-icon${item.status === "running" ? " spin" : ""}`} aria-hidden />
          <span className="ai-activity-label">{item.label}</span>
          {item.detail && <span className="ai-activity-detail selectable">{item.detail}</span>}
        </div>
      );
    }
  }
}

function NoKey() {
  const show = useDialogs((s) => s.show);
  const unavailable = useAssistantKey((s) => s.error);
  const provider = useAssistantPrefs((s) => s.provider);
  const other = provider !== "anthropic";
  const label = provider === "custom" ? "your local or custom model" : providerInfo(provider).name;
  return (
    <div className="ai-empty">
      <KeyRound className="ai-empty-icon" aria-hidden />
      <div className="ai-empty-title">{other ? "Connect an AI model" : "Connect Claude"}</div>
      <p className="ai-empty-body">
        {unavailable ??
          (other
            ? `Finish setting up ${label} to chat here, or switch to another provider. Claude apps can also edit this project (no key needed).`
            : "Chat here with your own Anthropic API key, or let Claude Desktop or Claude Code edit this project with your Claude plan (no key needed). Other providers (OpenAI, Grok, DeepSeek, Gemini, local models) are in Settings too.")}
      </p>
      {!unavailable && (
        <div className="ai-empty-actions">
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              show("assistantSettings");
            }}
          >
            {other ? "Set up provider" : "Add API key"}
          </Button>
          <Button
            size="sm"
            onClick={() => {
              show("assistantSettings");
            }}
          >
            Use my Claude app
          </Button>
        </div>
      )}
    </div>
  );
}

/** The chat is set to go through Claude Code, but it was not found. */
function ClaudeCodeMissing() {
  const show = useDialogs((s) => s.show);
  return (
    <div className="ai-empty">
      <KeyRound className="ai-empty-icon" aria-hidden />
      <div className="ai-empty-title">Claude Code not found</div>
      <p className="ai-empty-body">
        The chat is set to use your Claude Code, but no claude program was found on this computer. Install
        Claude Code and log in once, or switch the chat to an API key.
      </p>
      <Button
        size="sm"
        onClick={() => {
          show("assistantSettings");
        }}
      >
        Open settings
      </Button>
    </div>
  );
}

/** No key, but Claude apps can connect: the chat can happen there, or here through Claude Code. */
function ClaudeAppConnected() {
  const setVia = useAssistantPrefs((s) => s.setChatVia);
  return (
    <div className="ai-empty">
      <PlugZap className="ai-empty-icon" aria-hidden />
      <div className="ai-empty-title">Connected to your Claude apps</div>
      <p className="ai-empty-body">
        Ask Claude in Claude Code or Claude Desktop to change this project, or chat right here through your
        Claude Code (your Claude plan, no API key). Each change shows up here and can be undone in one step.
      </p>
      <Button
        variant="primary"
        size="sm"
        onClick={() => {
          setVia("claudeCode");
        }}
      >
        Chat here with my Claude Code
      </Button>
    </div>
  );
}

function Starters({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="ai-empty">
      <Sparkles className="ai-empty-icon" aria-hidden />
      <div className="ai-empty-title">What should we make?</div>
      <p className="ai-empty-body">
        Claude can write and restructure your script, build scenes, draw props, animate and cast voices. Every
        change shows up here and can be undone in one step.
      </p>
      <div className="ai-starters">
        {STARTERS.map((text) => (
          <button
            key={text}
            type="button"
            className="ai-starter"
            onClick={() => {
              onPick(text);
            }}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

function UndoRun() {
  useSession((s) => s.revision);
  useAssistant((s) => s.lastRunId);
  const editor = useSession((s) => s.project?.editor);
  const busy = useAssistant((s) => s.phase !== "idle");
  if (busy || !canUndoAssistant(editor)) return null;
  return (
    <Button size="sm" variant="ghost" icon={Undo2} onClick={undoAssistant} className="ai-undo">
      Undo AI changes
    </Button>
  );
}

export function AssistantPanel() {
  const items = useAssistant((s) => s.items);
  const phase = useAssistant((s) => s.phase);
  const stopping = useAssistant((s) => s.stopping);
  const status = useAssistantKey((s) => s.status);
  const unavailable = useAssistantKey((s) => s.error);
  const [draft, setDraft] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const busy = phase !== "idle";
  const hasKey = useApiReady();
  const provider = useAssistantPrefs((s) => s.provider);
  const name = assistantName();
  const appsConnected = useMcp((s) => s.status?.enabled === true);
  const viaClaudeCode = useAssistantPrefs((s) => s.chatVia === "claudeCode");
  const claudeCode = useClaudeCode((s) => s.status);
  const canChat = viaClaudeCode ? claudeCode?.installed === true : hasKey;
  const lookingForClaudeCode = viaClaudeCode && claudeCode === null;
  const otherKey = useLlmKeys((s) => s.status[provider]);
  const lookingForKey = !viaClaudeCode && provider !== "anthropic" && provider !== "custom" && !otherKey;

  useEffect(() => {
    void refreshAssistantKey();
  }, []);

  useEffect(() => {
    if (provider !== "anthropic") void refreshLlmKey(provider);
  }, [provider]);

  useEffect(() => {
    if (viaClaudeCode) void refreshClaudeCode();
  }, [viaClaudeCode]);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [items, phase]);

  const send = () => {
    const text = draft.trim();
    if (!text || busy) return;
    setDraft("");
    void sendChat(text);
  };

  return (
    <aside className="ai-panel" aria-label="Assistant">
      <header className="ai-header">
        <Sparkles className="tx-icon ai-header-icon" aria-hidden />
        <h2 className="ai-title">Assistant</h2>
        <IconButton
          icon={MessageSquarePlus}
          label="New chat"
          disabled={busy || items.length === 0}
          onClick={newChat}
        />
        <IconButton
          icon={X}
          label="Close assistant"
          shortcut="Mod+J"
          onClick={() => {
            toggleAssistant(false);
          }}
        />
      </header>
      <div className="ai-list" ref={listRef} aria-live="polite">
        {(status === null && !unavailable) || lookingForClaudeCode || lookingForKey ? null : items.length >
          0 ? (
          items.map((item) => <Item key={item.id} item={item} />)
        ) : canChat ? (
          <Starters
            onPick={(text) => {
              setDraft(text);
              inputRef.current?.focus();
            }}
          />
        ) : viaClaudeCode && claudeCode ? (
          <ClaudeCodeMissing />
        ) : appsConnected ? (
          <ClaudeAppConnected />
        ) : (
          <NoKey />
        )}
        {busy && (
          <div className="ai-status" role="status">
            <LoaderCircle className="tx-icon spin" aria-hidden />
            {stopping ? "Stopping…" : phase === "thinking" ? `${name} is thinking…` : "Applying changes…"}
          </div>
        )}
      </div>
      <PlanBanner />
      {!canChat && appsConnected && (
        <footer className="ai-footer">
          <UndoRun />
          <p className="ai-privacy">
            Chat with Claude in Claude Code or Claude Desktop, or here through your Claude Code.
          </p>
        </footer>
      )}
      {canChat && (
        <footer className="ai-footer">
          <UndoRun />
          <form
            className="ai-composer"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <textarea
              ref={inputRef}
              className="tx-input ai-input"
              aria-label={`Message ${name}`}
              placeholder={`Ask ${name} to change your project…`}
              rows={3}
              maxLength={8000}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            {busy ? (
              <Button size="sm" icon={Square} onClick={stopChat} disabled={stopping}>
                Stop
              </Button>
            ) : (
              <Button
                type="submit"
                size="sm"
                variant="primary"
                icon={SendHorizontal}
                disabled={!draft.trim()}
              >
                Send
              </Button>
            )}
          </form>
          <p className="ai-privacy">
            {viaClaudeCode
              ? "Sent through your Claude Code (your Claude plan) with a summary of this project."
              : provider === "anthropic"
                ? "Sending shares your message and a summary of this project with Anthropic."
                : provider === "custom"
                  ? "Sending shares your message and a summary of this project with the address you set."
                  : `Sending shares your message and a summary of this project with ${shortName(providerInfo(provider))}.`}
          </p>
        </footer>
      )}
    </aside>
  );
}
