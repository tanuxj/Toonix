import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { formatShortcut } from "../app/shortcuts";

const SHOW_DELAY_MS = 450;

interface Position {
  x: number;
  y: number;
  above: boolean;
}

/** Hover/focus tooltip with an optional keyboard shortcut. Wraps exactly one interactive child. */
export function Tooltip({
  label,
  shortcut,
  children,
}: {
  label: string;
  shortcut?: string;
  children: ReactNode;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [position, setPosition] = useState<Position | null>(null);

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
    },
    [],
  );

  const show = (delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return;
      const above = rect.bottom + 40 > window.innerHeight;
      setPosition({ x: rect.left + rect.width / 2, y: above ? rect.top - 6 : rect.bottom + 6, above });
    }, delay);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setPosition(null);
  };

  return (
    <span
      ref={anchor}
      className="tx-tooltip-anchor"
      onPointerEnter={() => {
        show(SHOW_DELAY_MS);
      }}
      onPointerLeave={hide}
      onPointerDown={hide}
      onFocus={(e) => {
        if (e.target.matches(":focus-visible")) show(0);
      }}
      onBlur={hide}
    >
      {children}
      {position &&
        createPortal(
          <div
            role="tooltip"
            className={`tx-tooltip${position.above ? " is-above" : ""}`}
            style={{ left: position.x, top: position.y }}
          >
            {label}
            {shortcut && <kbd className="tx-kbd">{formatShortcut(shortcut)}</kbd>}
          </div>,
          document.body,
        )}
    </span>
  );
}
