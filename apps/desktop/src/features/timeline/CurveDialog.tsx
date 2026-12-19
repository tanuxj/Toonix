import { EASING_CURVES, cubicBezierAt, type Easing } from "@toonix/core";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { NumberField } from "../../ui/fields";

type Curve = [number, number, number, number];

const SIZE = 200;
const PAD = 40;
const Y_MIN = -0.5;
const Y_MAX = 1.5;

const PRESETS: { label: string; curve: Curve }[] = [
  { label: "Linear", curve: [...EASING_CURVES.linear] },
  { label: "Ease in", curve: [...EASING_CURVES.easeIn] },
  { label: "Ease out", curve: [...EASING_CURVES.easeOut] },
  { label: "Ease in and out", curve: [...EASING_CURVES.easeInOut] },
  { label: "Back out", curve: [0.34, 1.56, 0.64, 1] },
  { label: "Snappy", curve: [0.2, 0.9, 0.1, 1] },
];

export function curveOf(easing: Easing | undefined): Curve {
  if (!easing || easing.kind === "step") return [...EASING_CURVES.easeInOut];
  if (easing.kind === "cubicBezier") return [easing.x1, easing.y1, easing.x2, easing.y2];
  return [...EASING_CURVES[easing.kind]];
}

const toX = (x: number) => PAD + x * SIZE;
const toY = (y: number) => PAD + ((Y_MAX - y) / (Y_MAX - Y_MIN)) * SIZE * 1;
const round = (v: number) => Math.round(v * 100) / 100;

/**
 * Custom easing editor: drag the two handles of a cubic-bezier curve (time across, progress up; the
 * curve may overshoot) or type the numbers. Applies to the keyframes it was opened for.
 */
export function CurveDialog({
  initial,
  count,
  onApply,
  onClose,
}: {
  initial: Easing | undefined;
  count: number;
  onApply: (easing: Easing) => void;
  onClose: () => void;
}) {
  const [curve, setCurve] = useState<Curve>(() => curveOf(initial));
  const svg = useRef<SVGSVGElement>(null);
  const dragging = useRef<0 | 1 | null>(null);
  const [x1, y1, x2, y2] = curve;

  const fromPointer = (e: ReactPointerEvent): [number, number] => {
    const rect = svg.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return [0, 0];
    const total = SIZE + PAD * 2;
    const sx = ((e.clientX - rect.left) / rect.width) * total;
    const sy = ((e.clientY - rect.top) / rect.height) * total;
    const x = Math.min(1, Math.max(0, (sx - PAD) / SIZE));
    const y = Math.min(Y_MAX, Math.max(Y_MIN, Y_MAX - ((sy - PAD) / SIZE) * (Y_MAX - Y_MIN)));
    return [round(x), round(y)];
  };

  const path = (() => {
    const pts: string[] = [];
    for (let i = 0; i <= 48; i++) {
      const t = i / 48;
      pts.push(
        `${i === 0 ? "M" : "L"}${toX(t).toFixed(1)},${toY(cubicBezierAt(x1, y1, x2, y2, t)).toFixed(1)}`,
      );
    }
    return pts.join(" ");
  })();

  const handle = (index: 0 | 1, hx: number, hy: number, ax: number, ay: number) => (
    <g>
      <line x1={toX(ax)} y1={toY(ay)} x2={toX(hx)} y2={toY(hy)} className="curve-arm" />
      <circle
        cx={toX(hx)}
        cy={toY(hy)}
        r={7}
        className="curve-handle"
        role="slider"
        tabIndex={0}
        aria-label={index === 0 ? "First handle" : "Second handle"}
        aria-valuetext={`time ${String(hx)}, progress ${String(hy)}`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragging.current = index;
        }}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 0.1 : 0.01;
          const dx = e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0;
          const dy = e.key === "ArrowUp" ? step : e.key === "ArrowDown" ? -step : 0;
          if (dx === 0 && dy === 0) return;
          e.preventDefault();
          setCurve((c) => {
            const next: Curve = [...c];
            next[index * 2] = round(Math.min(1, Math.max(0, (c[index * 2] ?? 0) + dx)));
            next[index * 2 + 1] = round(Math.min(Y_MAX, Math.max(Y_MIN, (c[index * 2 + 1] ?? 0) + dy)));
            return next;
          });
        }}
      />
    </g>
  );

  const field = (label: string, index: number, min: number, max: number) => (
    <NumberField
      label={label}
      value={curve[index] ?? 0}
      min={min}
      max={max}
      precision={2}
      onCommit={(v) => {
        setCurve((c) => {
          const next: Curve = [...c];
          next[index] = v;
          return next;
        });
      }}
    />
  );

  return (
    <Dialog
      title="Custom easing"
      description={`How ${count === 1 ? "this keyframe eases" : `these ${String(count)} keyframes ease`} into the next one.`}
      onClose={onClose}
      width={480}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onApply({ kind: "cubicBezier", x1, y1, x2, y2 });
              onClose();
            }}
          >
            Apply
          </Button>
        </>
      }
    >
      <div className="curve-editor">
        <svg
          ref={svg}
          className="curve-graph"
          viewBox={`0 0 ${String(SIZE + PAD * 2)} ${String(SIZE + PAD * 2)}`}
          role="img"
          aria-label="Easing curve"
          onPointerMove={(e) => {
            const index = dragging.current;
            if (index === null) return;
            const [x, y] = fromPointer(e);
            setCurve((c) => {
              const next: Curve = [...c];
              next[index * 2] = x;
              next[index * 2 + 1] = y;
              return next;
            });
          }}
          onPointerUp={() => {
            dragging.current = null;
          }}
        >
          <rect x={toX(0)} y={toY(1)} width={SIZE} height={toY(0) - toY(1)} className="curve-box" />
          <line x1={toX(0)} y1={toY(0)} x2={toX(1)} y2={toY(1)} className="curve-diagonal" />
          <path d={path} className="curve-line" />
          {handle(0, x1, y1, 0, 0)}
          {handle(1, x2, y2, 1, 1)}
        </svg>
        <div className="curve-side">
          <div className="curve-presets" role="group" aria-label="Presets">
            {PRESETS.map((p) => (
              <Button
                key={p.label}
                size="sm"
                variant="ghost"
                onClick={() => {
                  setCurve([...p.curve]);
                }}
              >
                {p.label}
              </Button>
            ))}
          </div>
          <div className="inspector-grid">
            {field("Time 1", 0, 0, 1)}
            {field("Progress 1", 1, Y_MIN, Y_MAX)}
            {field("Time 2", 2, 0, 1)}
            {field("Progress 2", 3, Y_MIN, Y_MAX)}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
