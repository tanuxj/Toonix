/**
 * Colour field with Toonix's own picker: saturation/brightness square, hue and opacity sliders, a hex
 * field (#rrggbb or #rrggbbaa) and swatches (a fixed palette plus recently used colours). A drag
 * commits once, when the pointer is released, so each pick is one undo step.
 */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { persist } from "zustand/middleware";

interface Hsva {
  h: number;
  s: number;
  v: number;
  a: number;
}

const HEX = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/;

export function parseHex(value: string): Hsva | null {
  const v = value.trim().toLowerCase();
  if (!HEX.test(v)) return null;
  const r = parseInt(v.slice(1, 3), 16) / 255;
  const g = parseInt(v.slice(3, 5), 16) / 255;
  const b = parseInt(v.slice(5, 7), 16) / 255;
  const a = v.length === 9 ? parseInt(v.slice(7, 9), 16) / 255 : 1;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max, a };
}

const hex2 = (n: number) =>
  Math.round(Math.max(0, Math.min(255, n)))
    .toString(16)
    .padStart(2, "0");

export function toHex({ h, s, v, a }: Hsva, withAlpha: boolean): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  const base = `#${hex2(f(5) * 255)}${hex2(f(3) * 255)}${hex2(f(1) * 255)}`;
  return withAlpha && a < 0.998 ? `${base}${hex2(a * 255)}` : base;
}

const PALETTE = [
  "#1a1917",
  "#5c5650",
  "#a39b92",
  "#ffffff",
  "#e8553d",
  "#f2a33a",
  "#f6d04d",
  "#5bb26b",
  "#2b9a8f",
  "#3d7be8",
  "#7438f8",
  "#d8579b",
  "#f6c7a8",
  "#c98a5b",
  "#8a5a3b",
  "#4a3326",
];

const useRecentColors = create<{ colors: string[]; push: (c: string) => void }>()(
  persist(
    (set, get) => ({
      colors: [],
      push: (c) => {
        set({ colors: [c, ...get().colors.filter((x) => x !== c)].slice(0, 8) });
      },
    }),
    {
      name: "toonix.recentColors.v1",
      merge: (persisted, current) => {
        const list = (persisted as { colors?: unknown } | undefined)?.colors;
        return {
          ...current,
          colors: Array.isArray(list)
            ? list.filter((c): c is string => typeof c === "string" && HEX.test(c)).slice(0, 8)
            : [],
        };
      },
    },
  ),
);

/** Tracks a pointer drag over an element, reporting the position as fractions (0–1) of its box. */
function useDrag(onMove: (fx: number, fy: number) => void, onEnd: () => void) {
  return (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    const report = (x: number, y: number) => {
      onMove(
        Math.max(0, Math.min(1, (x - rect.left) / Math.max(1, rect.width))),
        Math.max(0, Math.min(1, (y - rect.top) / Math.max(1, rect.height))),
      );
    };
    report(e.clientX, e.clientY);
    const move = (ev: PointerEvent) => {
      report(ev.clientX, ev.clientY);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      onEnd();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
}

function ColorPopover({
  anchor,
  label,
  value,
  alpha,
  onPick,
  onClose,
}: {
  anchor: HTMLElement;
  label: string;
  value: string;
  alpha: boolean;
  onPick: (hex: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [hsva, setHsva] = useState<Hsva>(() => parseHex(value) ?? { h: 0, s: 0, v: 0, a: 1 });
  const hsvaRef = useRef(hsva);
  useLayoutEffect(() => {
    hsvaRef.current = hsva;
  });
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const recent = useRecentColors((s) => s.colors);
  const [hexDraft, setHexDraft] = useState<string | null>(null);

  useEffect(() => {
    const next = parseHex(value);
    if (next && toHex(next, alpha) !== toHex(hsvaRef.current, alpha)) setHsva(next);
  }, [value, alpha]);

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const w = 232;
    const h = ref.current?.offsetHeight ?? 300;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w));
    const below = r.bottom + 6;
    const top = below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 6) : below;
    setPos({ left, top });
  }, [anchor]);

  useEffect(() => {
    const down = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        anchor.focus();
      }
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [anchor, onClose]);

  const commit = (next: Hsva = hsvaRef.current) => {
    const hex = toHex(next, alpha);
    onPick(hex);
    useRecentColors.getState().push(hex);
  };

  const dragSv = useDrag(
    (fx, fy) => {
      setHsva((c) => ({ ...c, s: fx, v: 1 - fy }));
    },
    () => {
      commit();
    },
  );
  const dragHue = useDrag(
    (fx) => {
      setHsva((c) => ({ ...c, h: fx * 360 }));
    },
    () => {
      commit();
    },
  );
  const dragAlpha = useDrag(
    (fx) => {
      setHsva((c) => ({ ...c, a: fx }));
    },
    () => {
      commit();
    },
  );

  const opaque = toHex({ ...hsva, a: 1 }, false);
  const hue = toHex({ h: hsva.h, s: 1, v: 1, a: 1 }, false);
  const current = toHex(hsva, alpha);
  const nudge = (key: string, change: (c: Hsva) => Hsva) => {
    const step = key.startsWith("Arrow") ? change(hsvaRef.current) : null;
    if (!step) return false;
    setHsva(step);
    commit(step);
    return true;
  };

  return createPortal(
    <div
      ref={ref}
      className="tx-colorpop"
      role="dialog"
      aria-label={`${label} picker`}
      style={{ left: pos.left, top: pos.top }}
    >
      <div
        className="tx-colorpop-sv"
        role="slider"
        tabIndex={0}
        aria-label="Saturation and brightness"
        aria-valuetext={`Saturation ${String(Math.round(hsva.s * 100))}%, brightness ${String(Math.round(hsva.v * 100))}%`}
        style={{ backgroundColor: hue }}
        onPointerDown={dragSv}
        onKeyDown={(e) => {
          const d = e.shiftKey ? 0.1 : 0.02;
          const map: Record<string, (c: Hsva) => Hsva> = {
            ArrowLeft: (c) => ({ ...c, s: Math.max(0, c.s - d) }),
            ArrowRight: (c) => ({ ...c, s: Math.min(1, c.s + d) }),
            ArrowUp: (c) => ({ ...c, v: Math.min(1, c.v + d) }),
            ArrowDown: (c) => ({ ...c, v: Math.max(0, c.v - d) }),
          };
          const fn = map[e.key];
          if (fn && nudge(e.key, fn)) e.preventDefault();
        }}
      >
        <span
          className="tx-colorpop-thumb"
          style={{
            left: `${String(hsva.s * 100)}%`,
            top: `${String((1 - hsva.v) * 100)}%`,
            background: opaque,
          }}
        />
      </div>
      <div
        className="tx-colorpop-bar tx-colorpop-hue"
        role="slider"
        tabIndex={0}
        aria-label="Hue"
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(hsva.h)}
        onPointerDown={dragHue}
        onKeyDown={(e) => {
          const d = e.shiftKey ? 15 : 2;
          const fn =
            e.key === "ArrowLeft" || e.key === "ArrowDown"
              ? (c: Hsva) => ({ ...c, h: (c.h - d + 360) % 360 })
              : e.key === "ArrowRight" || e.key === "ArrowUp"
                ? (c: Hsva) => ({ ...c, h: (c.h + d) % 360 })
                : null;
          if (fn && nudge(e.key, fn)) e.preventDefault();
        }}
      >
        <span
          className="tx-colorpop-knob"
          style={{ left: `${String((hsva.h / 360) * 100)}%`, background: hue }}
        />
      </div>
      {alpha && (
        <div
          className="tx-colorpop-bar tx-colorpop-alpha"
          role="slider"
          tabIndex={0}
          aria-label="Opacity"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(hsva.a * 100)}
          style={{ ["--opaque" as string]: opaque }}
          onPointerDown={dragAlpha}
          onKeyDown={(e) => {
            const d = e.shiftKey ? 0.1 : 0.02;
            const fn =
              e.key === "ArrowLeft" || e.key === "ArrowDown"
                ? (c: Hsva) => ({ ...c, a: Math.max(0, c.a - d) })
                : e.key === "ArrowRight" || e.key === "ArrowUp"
                  ? (c: Hsva) => ({ ...c, a: Math.min(1, c.a + d) })
                  : null;
            if (fn && nudge(e.key, fn)) e.preventDefault();
          }}
        >
          <span
            className="tx-colorpop-knob"
            style={{ left: `${String(hsva.a * 100)}%`, background: current }}
          />
        </div>
      )}
      <div className="tx-colorpop-row">
        <span className="tx-colorpop-preview" style={{ ["--color" as string]: current }} aria-hidden />
        <input
          className="tx-input tx-input--mono"
          aria-label="Hex colour"
          value={hexDraft ?? current}
          maxLength={alpha ? 9 : 7}
          onChange={(e) => {
            setHexDraft(e.target.value);
          }}
          onBlur={() => {
            const raw = (hexDraft ?? "").trim().toLowerCase();
            const v = raw.startsWith("#") ? raw : `#${raw}`;
            const next = hexDraft !== null ? parseHex(v) : null;
            if (next && (alpha || v.length === 7)) {
              setHsva(next);
              commit(next);
            }
            setHexDraft(null);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              setHexDraft(null);
              onClose();
            }
          }}
        />
        {alpha && <span className="tx-colorpop-pct tabular">{Math.round(hsva.a * 100)}%</span>}
      </div>
      <div className="tx-colorpop-swatches" role="group" aria-label="Swatches">
        {PALETTE.map((c) => (
          <button
            key={c}
            type="button"
            className="tx-colorpop-swatch"
            style={{ ["--color" as string]: c }}
            aria-label={c}
            title={c}
            onClick={() => {
              const next = parseHex(c);
              if (next) {
                setHsva(next);
                commit(next);
              }
            }}
          />
        ))}
      </div>
      {recent.length > 0 && (
        <div className="tx-colorpop-swatches" role="group" aria-label="Recent colours">
          {recent.map((c) => (
            <button
              key={c}
              type="button"
              className="tx-colorpop-swatch"
              style={{ ["--color" as string]: c }}
              aria-label={`Recent ${c}`}
              title={c}
              onClick={() => {
                const next = parseHex(c);
                if (next) {
                  setHsva(next);
                  commit(next);
                }
              }}
            />
          ))}
        </div>
      )}
    </div>,
    document.body,
  );
}

/**
 * Colour swatch (opens the picker) + hex text field. `alpha` allows transparent colours
 * (#rrggbbaa); without it the alpha part is dropped.
 */
export function ColorField({
  label,
  value,
  alpha = false,
  onCommit,
}: {
  label: string;
  value: string;
  alpha?: boolean;
  onCommit: (hex: string) => void;
}) {
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const shown = alpha ? value.toLowerCase() : value.slice(0, 7).toLowerCase();
  const pick = (hex: string) => {
    if (hex !== shown) onCommit(hex);
  };
  const commitText = () => {
    const v = (draft ?? shown).trim().toLowerCase();
    const normalized = v.startsWith("#") ? v : `#${v}`;
    const valid = alpha ? HEX.test(normalized) : /^#[0-9a-f]{6}$/.test(normalized);
    if (valid) pick(normalized);
    setDraft(null);
  };
  return (
    <div className="tx-color">
      <label htmlFor={id} className="tx-number-label">
        {label}
      </label>
      <div className="tx-color-box">
        <button
          type="button"
          className="tx-color-swatch tx-color-button"
          aria-label={`Choose ${label.charAt(0).toLowerCase()}${label.slice(1)}`}
          aria-haspopup="dialog"
          aria-expanded={anchor !== null}
          style={{ ["--color" as string]: shown }}
          onClick={(e) => {
            const el = e.currentTarget;
            setAnchor((a) => (a ? null : el));
          }}
        />
        <input
          id={id}
          className="tx-input tx-input--mono"
          value={draft ?? shown}
          maxLength={alpha ? 9 : 7}
          onChange={(e) => {
            setDraft(e.target.value);
          }}
          onBlur={commitText}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              e.stopPropagation();
              setDraft(null);
            }
          }}
        />
      </div>
      {anchor && (
        <ColorPopover
          anchor={anchor}
          label={label}
          value={shown}
          alpha={alpha}
          onPick={pick}
          onClose={() => {
            setAnchor(null);
          }}
        />
      )}
    </div>
  );
}
