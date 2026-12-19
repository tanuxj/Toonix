/**
 * The main window, for the custom title bar. Every function is a no-op in a plain browser tab so the
 * UI can still be developed and tested with `pnpm dev:web`.
 */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isDesktop } from "./backend";

export const appWindow = {
  available: isDesktop,

  async minimize(): Promise<void> {
    if (isDesktop()) await getCurrentWindow().minimize();
  },

  async toggleMaximize(): Promise<void> {
    if (isDesktop()) await getCurrentWindow().toggleMaximize();
  },

  /** Asks the window to close; the close guard (unsaved changes) gets a chance to intervene. */
  async close(): Promise<void> {
    if (isDesktop()) await getCurrentWindow().close();
  },

  /** Closes without asking again. Used after the close guard has resolved unsaved changes. */
  async destroy(): Promise<void> {
    if (isDesktop()) await getCurrentWindow().destroy();
  },

  async isMaximized(): Promise<boolean> {
    return isDesktop() ? getCurrentWindow().isMaximized() : false;
  },

  /** Brings the window to the front (a Claude app is waiting for the user to confirm something). */
  async focus(): Promise<void> {
    if (!isDesktop()) return;
    const win = getCurrentWindow();
    await win.unminimize();
    await win.setFocus();
  },

  async setTitle(title: string): Promise<void> {
    if (isDesktop()) await getCurrentWindow().setTitle(title);
    else document.title = title;
  },

  /** Calls `listener` after every resize (maximize/restore included). Returns an unsubscribe function. */
  async onResized(listener: () => void): Promise<() => void> {
    if (!isDesktop()) return () => undefined;
    return getCurrentWindow().onResized(listener);
  },

  /**
   * Intercepts the window close button / Alt+F4. `decide` returns true to let the window close.
   */
  async onCloseRequested(decide: () => Promise<boolean>): Promise<() => void> {
    if (!isDesktop()) return () => undefined;
    return getCurrentWindow().onCloseRequested(async (event) => {
      event.preventDefault();
      if (await decide()) await getCurrentWindow().destroy();
    });
  },
};
