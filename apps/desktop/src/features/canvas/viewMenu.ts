/** The canvas View menu (status bar zoom button) and the matching shortcuts' actions. */
import { openMenu, type MenuItem } from "../../ui/overlays";
import { GRID_SIZES, useViewSettings } from "./canvasState";
import { activeCanvas } from "./controller";

export const zoomIn = () => activeCanvas()?.zoomStep(1);
export const zoomOut = () => activeCanvas()?.zoomStep(-1);
export const zoomFit = () => activeCanvas()?.fit();
export const zoom100 = () => activeCanvas()?.zoomTo(1);
export const zoomSelection = () => activeCanvas()?.zoomToSelection();

export function toggleGrid(): void {
  const s = useViewSettings.getState();
  s.set({ showGrid: !s.showGrid });
}

export function toggleSnapToObjects(): void {
  const s = useViewSettings.getState();
  s.set({ snapToObjects: !s.snapToObjects });
}

export function viewMenuItems(): MenuItem[] {
  const s = useViewSettings.getState();
  return [
    { label: "Zoom in", shortcut: "Mod+=", onSelect: zoomIn },
    { label: "Zoom out", shortcut: "Mod+-", onSelect: zoomOut },
    { label: "Zoom to fit", shortcut: "Shift+1", onSelect: zoomFit },
    { label: "Zoom to 100%", shortcut: "Shift+0", onSelect: zoom100 },
    { label: "Zoom to selection", shortcut: "Shift+2", onSelect: zoomSelection },
    { kind: "separator" },
    { label: "Show grid", shortcut: "Mod+'", checked: s.showGrid, onSelect: toggleGrid },
    {
      label: "Snap to grid",
      checked: s.snapToGrid,
      onSelect: () => {
        s.set({ snapToGrid: !s.snapToGrid });
      },
    },
    {
      label: "Snap to objects",
      shortcut: "Mod+Shift+'",
      checked: s.snapToObjects,
      onSelect: toggleSnapToObjects,
    },
    {
      label: "Show safe areas",
      checked: s.showSafeAreas,
      onSelect: () => {
        s.set({ showSafeAreas: !s.showSafeAreas });
      },
    },
    { kind: "separator" },
    ...GRID_SIZES.map((size): MenuItem => ({
      label: `Grid size ${size} px`,
      checked: s.gridSize === size,
      onSelect: () => {
        s.set({ gridSize: size });
      },
    })),
  ];
}

export function openViewMenu(anchor: HTMLElement): void {
  openMenu({ x: 0, y: 0, anchor: anchor.getBoundingClientRect(), items: viewMenuItems() });
}
