import { useId, useState } from "react";
import { useProjectsDir } from "../../app/appInfo";
import { createNewProject } from "../../app/projectActions";
import { backend, errorMessage } from "../../platform/backend";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Field } from "../../ui/fields";

export const FORMAT_PRESETS = [
  { id: "landscape", label: "Landscape", detail: "1920 × 1080 · 16:9", width: 1920, height: 1080 },
  { id: "portrait", label: "Portrait", detail: "1080 × 1920 · 9:16", width: 1080, height: 1920 },
  { id: "square", label: "Square", detail: "1080 × 1080 · 1:1", width: 1080, height: 1080 },
  { id: "uhd", label: "4K", detail: "3840 × 2160 · 16:9", width: 3840, height: 2160 },
] as const;

export const FRAME_RATES = [12, 24, 25, 30, 60] as const;

function AspectIcon({ width, height }: { width: number; height: number }) {
  const scale = 22 / Math.max(width, height);
  return (
    <span className="format-icon" aria-hidden>
      <span style={{ width: Math.round(width * scale), height: Math.round(height * scale) }} />
    </span>
  );
}

export function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const defaultDir = useProjectsDir();
  const nameId = useId();
  const fpsId = useId();
  const [name, setName] = useState("Untitled project");
  const [preset, setPreset] = useState<string>("landscape");
  const [fps, setFps] = useState<number>(24);
  const [location, setLocation] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dir = location ?? defaultDir;
  const format = FORMAT_PRESETS.find((p) => p.id === preset) ?? FORMAT_PRESETS[0];
  const nameError = name.trim() === "" ? "Give the project a name." : null;

  const create = async () => {
    if (nameError || !dir) return;
    setBusy(true);
    setError(null);
    const result = await createNewProject({
      name: name.trim(),
      width: format.width,
      height: format.height,
      fps,
      parentDir: dir,
    });
    setBusy(false);
    if (result.ok) onClose();
    else if (result.message) setError(result.message);
  };

  const chooseLocation = async () => {
    try {
      const picked = await backend.pickFolder("Choose where to create the project", dir ?? undefined);
      if (picked) setLocation(picked);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <Dialog
      title="New project"
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={nameError !== null || !dir}
            onClick={() => void create()}
          >
            Create project
          </Button>
        </>
      }
    >
      <form
        className="tx-form"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Field label="Name" htmlFor={nameId} error={nameError}>
          <input
            id={nameId}
            className="tx-input"
            value={name}
            maxLength={120}
            data-autofocus
            onFocus={(e) => {
              e.currentTarget.select();
            }}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </Field>

        <fieldset className="tx-fieldset">
          <legend className="tx-field-label">Format</legend>
          <div className="format-grid" role="radiogroup" aria-label="Format">
            {FORMAT_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={preset === p.id}
                className={`format-option${preset === p.id ? " is-selected" : ""}`}
                onClick={() => {
                  setPreset(p.id);
                }}
              >
                <AspectIcon width={p.width} height={p.height} />
                <span className="format-label">{p.label}</span>
                <span className="format-detail">{p.detail}</span>
              </button>
            ))}
          </div>
        </fieldset>

        <Field label="Frame rate" htmlFor={fpsId} hint="24 fps is the classic animation rate.">
          <select
            id={fpsId}
            className="tx-select"
            value={fps}
            onChange={(e) => {
              setFps(Number(e.target.value));
            }}
          >
            {FRAME_RATES.map((rate) => (
              <option key={rate} value={rate}>
                {rate} fps
              </option>
            ))}
          </select>
        </Field>

        <Field label="Location" error={dir ? null : "Choose a folder for the project."}>
          <div className="location-row">
            <span className="location-path selectable" title={dir ?? ""}>
              {dir ?? "No folder chosen"}
            </span>
            <Button size="sm" onClick={() => void chooseLocation()}>
              Change…
            </Button>
          </div>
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
