/** Which app-level dialog is open. Dialog components are mounted once in App. */
import { create } from "zustand";

export type AppDialog =
  | "newProject"
  | "projectSettings"
  | "history"
  | "settings"
  | "voiceSettings"
  | "assistantSettings"
  | "shortcuts"
  | null;

interface DialogState {
  open: AppDialog;
  show: (dialog: Exclude<AppDialog, null>) => void;
  close: () => void;
}

export const useDialogs = create<DialogState>()((set) => ({
  open: null,
  show: (dialog) => {
    set({ open: dialog });
  },
  close: () => {
    set({ open: null });
  },
}));
