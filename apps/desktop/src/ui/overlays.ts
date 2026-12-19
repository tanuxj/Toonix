/**
 * Global overlay state: toasts, the open menu and the confirm dialog. Imperative helpers (`toast`,
 * `openMenu`, `ask`) can be called from anywhere, including non-React code such as project actions.
 * The hosts that draw them are mounted once in App.
 */
import type { ReactNode } from "react";
import { create } from "zustand";

export type ToastKind = "info" | "success" | "error";

export interface Toast {
  id: number;
  kind: ToastKind;
  title: string;
  message?: string;
}

export type MenuItem =
  | {
      kind?: "item";
      label: string;
      onSelect: () => void;
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      /** Makes the item a checkbox item (shows a tick when true). */
      checked?: boolean;
    }
  | { kind: "separator" };

export interface MenuRequest {
  items: MenuItem[];
  /** Screen position (context menus) ... */
  x: number;
  y: number;
  /** ... or an anchor element's rect (dropdowns), which wins when given. */
  anchor?: DOMRect;
}

export interface AskButton {
  id: string;
  label: string;
  variant?: "primary" | "danger" | "default";
}

export interface AskRequest {
  title: string;
  message: ReactNode;
  buttons: AskButton[];
  /** Returned when the dialog is dismissed with Esc or the backdrop. */
  cancelId: string;
  resolve: (id: string) => void;
}

interface OverlayState {
  toasts: Toast[];
  menu: MenuRequest | null;
  ask: AskRequest | null;
}

export const useOverlays = create<OverlayState>()(() => ({ toasts: [], menu: null, ask: null }));

let nextToastId = 1;
const TOAST_MS: Record<ToastKind, number> = { info: 4000, success: 3000, error: 8000 };

export function toast(kind: ToastKind, title: string, message?: string): number {
  const id = nextToastId++;
  const item: Toast = message === undefined ? { id, kind, title } : { id, kind, title, message };
  useOverlays.setState((s) => ({ toasts: [...s.toasts.slice(-3), item] }));
  setTimeout(() => {
    dismissToast(id);
  }, TOAST_MS[kind]);
  return id;
}

export function dismissToast(id: number): void {
  useOverlays.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

export function openMenu(request: MenuRequest): void {
  useOverlays.setState({ menu: request });
}

export function closeMenu(): void {
  useOverlays.setState({ menu: null });
}

/** Shows a modal question and resolves to the id of the button pressed (or `cancelId`). */
export function ask(request: Omit<AskRequest, "resolve">): Promise<string> {
  const pending = useOverlays.getState().ask;
  if (pending) pending.resolve(pending.cancelId);
  return new Promise((resolve) => {
    useOverlays.setState({
      ask: {
        ...request,
        resolve: (id) => {
          useOverlays.setState({ ask: null });
          resolve(id);
        },
      },
    });
  });
}

/** Convenience wrapper for a yes/no confirmation. */
export async function confirmAction(options: {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  danger?: boolean;
}): Promise<boolean> {
  const answer = await ask({
    title: options.title,
    message: options.message,
    cancelId: "cancel",
    buttons: [
      { id: "cancel", label: "Cancel" },
      { id: "confirm", label: options.confirmLabel, variant: options.danger ? "danger" : "primary" },
    ],
  });
  return answer === "confirm";
}
