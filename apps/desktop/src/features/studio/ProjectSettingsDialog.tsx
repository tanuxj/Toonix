import { useId, useState } from "react";
import { requireEditor, useDocument } from "../../stores/session";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Field } from "../../ui/fields";
import { FORMAT_PRESETS } from "../home/NewProjectDialog";

/** Edits project name, canvas size and the default background for new scenes in one undo step. */
export function ProjectSettingsDialog({ onClose }: { onClose: () => void }) {
  const meta = useDocument((d) => d.meta);
  const settings = useDocument((d) => d.settings);
  const ids = { name: useId(), width: useId(), height: useId(), bg: useId() };
  const [name, setName] = useState(meta.name);
  const [width, setWidth] = useState(String(settings.width));
  const [height, setHeight] = useState(String(settings.height));
  const [background, setBackground] = useState(settings.backgroundColor.slice(0, 7));
  const [error, setError] = useState<string | null>(null);

  const w = Number(width);
  const h = Number(height);
  const sizeError =
    !Number.isInteger(w) || !Number.isInteger(h) || w < 16 || h < 16 || w > 8192 || h > 8192
      ? "Width and height must be whole numbers from 16 to 8192."
      : null;
  const nameError = name.trim() === "" ? "Give the project a name." : null;

  const apply = () => {
    if (sizeError || nameError) return;
    const editor = requireEditor();
    const result = editor.transaction("Change project settings", (tx) => {
      if (name.trim() !== meta.name) tx.execute("project.rename", { name: name.trim() });
      const change: { width?: number; height?: number; backgroundColor?: string } = {};
      if (w !== settings.width) change.width = w;
      if (h !== settings.height) change.height = h;
      if (background !== settings.backgroundColor) change.backgroundColor = background;
      if (Object.keys(change).length > 0) tx.execute("project.updateSettings", change);
    });
    if (result.ok) onClose();
    else setError(result.error.message);
  };

  return (
    <Dialog
      title="Project settings"
      onClose={onClose}
      width={480}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={sizeError !== null || nameError !== null} onClick={apply}>
            Apply
          </Button>
        </>
      }
    >
      <form
        className="tx-form"
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
      >
        <Field label="Name" htmlFor={ids.name} error={nameError}>
          <input
            id={ids.name}
            className="tx-input"
            value={name}
            maxLength={120}
            data-autofocus
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </Field>
        <Field
          label="Canvas size"
          error={sizeError}
          hint="Objects keep their positions when the canvas changes size."
        >
          <div className="size-row">
            <input
              id={ids.width}
              aria-label="Width"
              className="tx-input tabular"
              inputMode="numeric"
              value={width}
              onChange={(e) => {
                setWidth(e.target.value);
              }}
            />
            <span className="size-times">×</span>
            <input
              id={ids.height}
              aria-label="Height"
              className="tx-input tabular"
              inputMode="numeric"
              value={height}
              onChange={(e) => {
                setHeight(e.target.value);
              }}
            />
            <select
              className="tx-select"
              aria-label="Size preset"
              value=""
              onChange={(e) => {
                const preset = FORMAT_PRESETS.find((p) => p.id === e.target.value);
                if (preset) {
                  setWidth(String(preset.width));
                  setHeight(String(preset.height));
                }
              }}
            >
              <option value="">Presets…</option>
              {FORMAT_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label} ({p.width} × {p.height})
                </option>
              ))}
            </select>
          </div>
        </Field>
        <Field label="Background for new scenes" htmlFor={ids.bg}>
          <input
            id={ids.bg}
            type="color"
            className="tx-color-swatch tx-color-swatch--large"
            value={background}
            onChange={(e) => {
              setBackground(e.target.value);
            }}
          />
        </Field>
        <Field label="Frame rate">
          <p className="tx-static">
            {settings.fps} fps. Changing it later will come with the animation timeline, which rescales
            keyframes.
          </p>
        </Field>
        {error && (
          <p className="tx-form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
