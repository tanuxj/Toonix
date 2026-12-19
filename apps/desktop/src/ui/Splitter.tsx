import { useRef } from "react";

export interface SplitterProps {
  /** "vertical" divides left/right (drag horizontally); "horizontal" divides top/bottom. */
  orientation: "vertical" | "horizontal";
  /** Current size of the panel being resized, in px. */
  size: number;
  min: number;
  max: number;
  /** +1 when dragging right/down grows the panel, -1 when it shrinks it. */
  direction: 1 | -1;
  onResize: (size: number) => void;
  onReset: () => void;
  label: string;
}

/**
 * Drag handle between two regions. Pointer drag resizes, double-click resets, arrow keys nudge by 16 px
 * (keyboard accessible as a WAI-ARIA window splitter).
 */
export function Splitter({
  orientation,
  size,
  min,
  max,
  direction,
  onResize,
  onReset,
  label,
}: SplitterProps) {
  const start = useRef<{ pointer: number; size: number } | null>(null);
  const horizontal = orientation === "horizontal";

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      aria-valuenow={size}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className={`tx-splitter tx-splitter--${orientation}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { pointer: horizontal ? e.clientY : e.clientX, size };
        document.body.dataset.resizing = orientation;
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        const delta = (horizontal ? e.clientY : e.clientX) - start.current.pointer;
        onResize(start.current.size + delta * direction);
      }}
      onPointerUp={(e) => {
        start.current = null;
        e.currentTarget.releasePointerCapture(e.pointerId);
        delete document.body.dataset.resizing;
      }}
      onLostPointerCapture={() => {
        start.current = null;
        delete document.body.dataset.resizing;
      }}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const grow = horizontal
          ? direction === 1
            ? "ArrowDown"
            : "ArrowUp"
          : direction === 1
            ? "ArrowRight"
            : "ArrowLeft";
        const shrink = horizontal
          ? direction === 1
            ? "ArrowUp"
            : "ArrowDown"
          : direction === 1
            ? "ArrowLeft"
            : "ArrowRight";
        if (e.key === grow) onResize(size + 16);
        else if (e.key === shrink) onResize(size - 16);
        else if (e.key === "Enter") onReset();
        else return;
        e.preventDefault();
      }}
    />
  );
}
