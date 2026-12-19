import { runCoreSelfCheck } from "@toonix/core";
import { useCallback, useEffect, useState } from "react";
import { BackendError, backend, type AppInfo } from "../../platform/backend";
import packageJson from "../../../package.json";

export type CheckStatus = "pending" | "pass" | "fail";

export interface CheckRow {
  id: string;
  name: string;
  status: CheckStatus;
  detail: string;
}

export interface DiagnosticsState {
  rows: CheckRow[];
  appInfo: AppInfo | null;
  running: boolean;
  rerun: () => void;
}

export const FRONTEND_VERSION = packageJson.version;

const BACKEND_PENDING: CheckRow = {
  id: "backend",
  name: "Desktop backend",
  status: "pending",
  detail: "Connecting…",
};

interface Run {
  id: number;
  core: CheckRow[];
}

interface BackendOutcome {
  runId: number;
  row: CheckRow;
  info: AppInfo | null;
}

function runCore(id: number): Run {
  const steps = runCoreSelfCheck(FRONTEND_VERSION);
  return {
    id,
    core: steps.map((s, i) => ({
      id: `core-${i}`,
      name: s.name,
      status: s.ok ? "pass" : "fail",
      detail: s.detail,
    })),
  };
}

function describeBackend(info: AppInfo): string {
  return `Rust · Tauri ${info.tauriVersion} · ${info.os} ${info.arch}${info.debug ? " · debug build" : ""}`;
}

/** Runs the real backend handshake and the core engine self-check; nothing here is simulated. */
export function useDiagnostics(): DiagnosticsState {
  const [run, setRun] = useState<Run>(() => runCore(0));
  const [outcome, setOutcome] = useState<BackendOutcome | null>(null);

  useEffect(() => {
    let cancelled = false;
    backend
      .appInfo()
      .then((info) => {
        if (cancelled) return;
        setOutcome({
          runId: run.id,
          info,
          row: { ...BACKEND_PENDING, status: "pass", detail: describeBackend(info) },
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message =
          error instanceof BackendError ? error.message : "The desktop backend did not respond.";
        setOutcome({
          runId: run.id,
          info: null,
          row: { ...BACKEND_PENDING, status: "fail", detail: message },
        });
      });
    return () => {
      cancelled = true;
    };
  }, [run.id]);

  const rerun = useCallback(() => {
    setRun((current) => runCore(current.id + 1));
  }, []);

  // An outcome from an earlier run means this run's handshake is still in flight.
  const current = outcome?.runId === run.id ? outcome : null;
  return {
    rows: [current?.row ?? BACKEND_PENDING, ...run.core],
    appInfo: current?.info ?? null,
    running: current === null,
    rerun,
  };
}
