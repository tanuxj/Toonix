import { CircleAlert, CircleCheck, LoaderCircle, RotateCw } from "lucide-react";
import { useState } from "react";
import { useAppInfo, useProjectsDir } from "../../app/appInfo";
import { SHORTCUTS, formatShortcut } from "../../app/shortcuts";
import { backend, errorMessage } from "../../platform/backend";
import { usePreferences } from "../../stores/preferences";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Field } from "../../ui/fields";
import { toast } from "../../ui/overlays";
import { AssistantSettings } from "../assistant/AssistantSettings";
import { VoicesSettings } from "../voice/VoicesSettings";
import { FRONTEND_VERSION, useDiagnostics, type CheckStatus } from "./useDiagnostics";

export type SettingsTab = "general" | "voices" | "assistant" | "shortcuts" | "about";

const TABS: { id: SettingsTab; label: string }[] = [
  { id: "general", label: "General" },
  { id: "voices", label: "Voices" },
  { id: "assistant", label: "Assistant" },
  { id: "shortcuts", label: "Keyboard shortcuts" },
  { id: "about", label: "About" },
];

function GeneralTab() {
  const dir = useProjectsDir();
  const custom = usePreferences((s) => s.projectsDir);
  const setDir = usePreferences((s) => s.setProjectsDir);
  const choose = async () => {
    try {
      const picked = await backend.pickFolder("Choose the folder for new projects", dir ?? undefined);
      if (picked) setDir(picked);
    } catch (error) {
      toast("error", "Could not open the folder picker", errorMessage(error));
    }
  };
  return (
    <div className="tx-form">
      <Field label="Projects folder" hint="New and imported projects are created here.">
        <div className="location-row">
          <span className="location-path selectable" title={dir ?? ""}>
            {dir ?? "Unavailable"}
          </span>
          <Button size="sm" onClick={() => void choose()}>
            Change…
          </Button>
          {custom && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setDir(null);
              }}
            >
              Use default
            </Button>
          )}
        </div>
      </Field>
    </div>
  );
}

function ShortcutsTab() {
  const groups = new Map<string, { label: string; keys: readonly string[] }[]>();
  for (const def of Object.values(SHORTCUTS)) {
    const list = groups.get(def.group) ?? [];
    list.push(def);
    groups.set(def.group, list);
  }
  return (
    <div className="shortcut-groups">
      {[...groups.entries()].map(([group, items]) => (
        <section key={group} className="shortcut-group">
          <h3 className="shortcut-group-title">{group}</h3>
          <dl className="shortcut-list">
            {items.map((item) => (
              <div key={item.label} className="shortcut-item">
                <dt>{item.label}</dt>
                <dd>
                  {item.keys.map((k) => (
                    <kbd key={k} className="tx-kbd">
                      {formatShortcut(k)}
                    </kbd>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

function StatusIcon({ status }: { status: CheckStatus }) {
  if (status === "pass") return <CircleCheck className="tx-icon check-pass" aria-label="Passed" />;
  if (status === "fail") return <CircleAlert className="tx-icon check-fail" aria-label="Failed" />;
  return <LoaderCircle className="tx-icon spin" aria-label="Running" />;
}

function AboutTab() {
  const info = useAppInfo((s) => s.info);
  const { rows, running, rerun } = useDiagnostics();
  return (
    <div className="about">
      <dl className="about-facts">
        <dt>Version</dt>
        <dd className="selectable">{info?.version ?? FRONTEND_VERSION}</dd>
        {info && (
          <>
            <dt>Platform</dt>
            <dd className="selectable">
              {info.os} {info.arch} · Tauri {info.tauriVersion}
            </dd>
            <dt>App data</dt>
            <dd className="selectable mono">{info.appDataDir}</dd>
          </>
        )}
      </dl>
      <div className="about-checks-header">
        <h3 className="shortcut-group-title">System checks</h3>
        <Button size="sm" icon={RotateCw} onClick={rerun} disabled={running}>
          Run again
        </Button>
      </div>
      <ul className="about-checks">
        {rows.map((row) => (
          <li key={row.id} data-status={row.status}>
            <StatusIcon status={row.status} />
            <span className="about-check-name">{row.name}</span>
            <span className="about-check-detail selectable">{row.detail}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SettingsDialog({ initialTab, onClose }: { initialTab: SettingsTab; onClose: () => void }) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  return (
    <Dialog title="Settings" onClose={onClose} width={680}>
      <div className="settings">
        <nav className="settings-nav" aria-label="Settings sections" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`settings-tab${tab === t.id ? " is-active" : ""}`}
              onClick={() => {
                setTab(t.id);
              }}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <div className="settings-content" role="tabpanel">
          {tab === "general" && <GeneralTab />}
          {tab === "voices" && <VoicesSettings />}
          {tab === "assistant" && <AssistantSettings />}
          {tab === "shortcuts" && <ShortcutsTab />}
          {tab === "about" && <AboutTab />}
        </div>
      </div>
    </Dialog>
  );
}
