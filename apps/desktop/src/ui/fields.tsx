/**
 * Form fields. Text-like fields commit on Enter or blur (not on every keystroke), so each edit becomes
 * one command and one undo step. Esc reverts to the current value.
 */
import { useId, useRef, useState, type ReactNode } from "react";

export function Field({
  label,
  hint,
  error,
  children,
  htmlFor,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: ReactNode;
  htmlFor?: string;
}) {
  return (
    <div className={`tx-field${error ? " has-error" : ""}`}>
      <label className="tx-field-label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {error ? (
        <div className="tx-field-error">{error}</div>
      ) : (
        hint && <div className="tx-field-hint">{hint}</div>
      )}
    </div>
  );
}

interface CommitTextProps {
  value: string;
  onCommit: (value: string) => void;
  label: string;
  /** Hide the visible label (still announced to screen readers). */
  inline?: boolean;
  maxLength?: number;
  placeholder?: string;
}

/** Text input that commits on Enter/blur and reverts on Esc. Empty input reverts too. */
export function CommitTextField({
  value,
  onCommit,
  label,
  inline = false,
  maxLength = 120,
  placeholder,
}: CommitTextProps) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const shown = focused ? draft : value;

  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== value) onCommit(trimmed);
    else setDraft(value);
  };

  const input = (
    <input
      id={id}
      className="tx-input"
      value={shown}
      maxLength={maxLength}
      placeholder={placeholder}
      aria-label={inline ? label : undefined}
      onFocus={() => {
        setDraft(value);
        setFocused(true);
      }}
      onChange={(e) => {
        setDraft(e.target.value);
      }}
      onBlur={() => {
        setFocused(false);
        commit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.stopPropagation();
          setDraft(value);
          e.currentTarget.blur();
        }
      }}
    />
  );
  return inline ? (
    input
  ) : (
    <Field label={label} htmlFor={id}>
      {input}
    </Field>
  );
}

interface NumberFieldProps {
  label: string;
  value: number;
  onCommit: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  /** Decimal places shown. */
  precision?: number;
  suffix?: string;
  disabled?: boolean;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/**
 * Numeric input. Type a value (Enter/blur commits), use Up/Down (Shift = x10), or drag the label left
 * and right to scrub, like in most creative tools.
 */
export function NumberField({
  label,
  value,
  onCommit,
  min = -Infinity,
  max = Infinity,
  step = 1,
  precision = 0,
  suffix,
  disabled = false,
}: NumberFieldProps) {
  const id = useId();
  const format = (n: number) => (Number.isFinite(n) ? n.toFixed(precision).replace(/\.0+$/, "") : "");
  const [draft, setDraft] = useState(format(value));
  const [focused, setFocused] = useState(false);
  const scrub = useRef<{ x: number; value: number; moved: boolean } | null>(null);
  const [scrubValue, setScrubValue] = useState<number | null>(null);
  // While focused the user's text is shown; otherwise always the live value.
  const shown = scrubValue !== null ? format(scrubValue) : focused ? draft : format(value);

  const commit = (n: number) => {
    const next = clamp(Number(n.toFixed(precision)), min, max);
    if (next !== value) onCommit(next);
    setDraft(format(next));
  };

  return (
    <div className="tx-number">
      <label
        htmlFor={id}
        className={`tx-number-label${disabled ? "" : " is-scrubbable"}`}
        onPointerDown={(e) => {
          if (disabled || e.button !== 0) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          scrub.current = { x: e.clientX, value, moved: false };
        }}
        onPointerMove={(e) => {
          const s = scrub.current;
          if (!s) return;
          const dx = e.clientX - s.x;
          if (Math.abs(dx) > 2) s.moved = true;
          if (s.moved)
            setScrubValue(clamp(s.value + Math.round(dx / 2) * step * (e.shiftKey ? 10 : 1), min, max));
        }}
        onPointerUp={() => {
          const s = scrub.current;
          scrub.current = null;
          if (s?.moved && scrubValue !== null) commit(scrubValue);
          setScrubValue(null);
        }}
      >
        {label}
      </label>
      <div className="tx-number-box">
        <input
          id={id}
          className="tx-input tx-input--number"
          inputMode="decimal"
          disabled={disabled}
          value={shown}
          onFocus={(e) => {
            setDraft(format(value));
            setFocused(true);
            e.currentTarget.select();
          }}
          onChange={(e) => {
            setDraft(e.target.value);
          }}
          onBlur={() => {
            setFocused(false);
            const parsed = Number(draft.replace(",", "."));
            if (draft.trim() === "" || !Number.isFinite(parsed)) setDraft(format(value));
            else commit(parsed);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            else if (e.key === "Escape") {
              e.stopPropagation();
              setDraft(format(value));
              setFocused(false);
              e.currentTarget.blur();
            } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              const base = Number(draft) || value;
              const next = base + (e.key === "ArrowUp" ? 1 : -1) * step * (e.shiftKey ? 10 : 1);
              setDraft(format(clamp(next, min, max)));
              commit(next);
            }
          }}
        />
        {suffix && <span className="tx-number-suffix">{suffix}</span>}
      </div>
    </div>
  );
}

export { ColorField } from "./ColorPicker";

export function EmptyState({
  title,
  children,
  icon,
}: {
  title: string;
  children?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="tx-empty">
      {icon}
      <div className="tx-empty-title">{title}</div>
      {children && <div className="tx-empty-body">{children}</div>}
    </div>
  );
}
