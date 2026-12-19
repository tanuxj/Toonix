/**
 * Scene sections shared by the Story workspace and the Animation inspector: how the scene comes in
 * (transition), what the finished video shows of it (camera), the director's notes, and who is in it.
 */
import { defaultCamera, isDefaultCamera, type SceneId } from "@toonix/core";
import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { requireEditor, useDocument } from "../../stores/session";
import { Button } from "../../ui/Button";
import { NumberField } from "../../ui/fields";
import { toast } from "../../ui/overlays";
import { Section } from "../studio/InspectorSection";

type SceneChange = {
  notes?: string;
  transitionIn?: { kind: "cut" | "fade" | "dissolve"; durationFrames: number };
  camera?: { x?: number; y?: number; zoom?: number; rotation?: number };
};

function update(sceneId: SceneId, change: SceneChange): void {
  const result = requireEditor().execute("scene.update", { sceneId, ...change });
  if (!result.ok) toast("error", result.error.message);
}

export function TransitionSection({ sceneId }: { sceneId: SceneId }) {
  const transition = useDocument((d) => d.scenes[sceneId]?.transitionIn);
  const isFirst = useDocument((d) => d.sceneOrder[0] === sceneId);
  const fps = useDocument((d) => d.settings.fps);
  if (!transition) return null;
  return (
    <Section title="Transition in">
      <div className="inspector-grid">
        <label className="tx-number">
          <span className="tx-number-label">Style</span>
          <select
            className="tx-input"
            value={transition.kind}
            aria-label="Transition style"
            onChange={(e) => {
              const kind = e.target.value as "cut" | "fade" | "dissolve";
              update(sceneId, {
                transitionIn: { kind, durationFrames: transition.durationFrames || Math.round(fps / 2) },
              });
            }}
          >
            <option value="cut">Cut</option>
            <option value="fade">Fade through black</option>
            <option value="dissolve">Dissolve</option>
          </select>
        </label>
        {transition.kind !== "cut" && (
          <NumberField
            label="Length"
            value={transition.durationFrames / fps}
            precision={2}
            step={0.25}
            min={1 / fps}
            max={1000 / fps}
            suffix="s"
            onCommit={(seconds) => {
              update(sceneId, {
                transitionIn: {
                  kind: transition.kind,
                  durationFrames: Math.max(1, Math.round(seconds * fps)),
                },
              });
            }}
          />
        )}
      </div>
      <p className="inspector-note">
        {isFirst
          ? "The first scene starts the story, so it has no transition in."
          : "Plays over the start of this scene, from the end of the scene before."}
      </p>
    </Section>
  );
}

export function CameraSection({ sceneId }: { sceneId: SceneId }) {
  const camera = useDocument((d) => d.scenes[sceneId]?.camera);
  const settings = useDocument((d) => d.settings);
  if (!camera) return null;
  const framed = isDefaultCamera(camera, settings);
  return (
    <Section title="Camera">
      <div className="inspector-grid">
        <NumberField
          label="Centre X"
          value={camera.x}
          precision={1}
          onCommit={(x) => {
            update(sceneId, { camera: { x } });
          }}
        />
        <NumberField
          label="Centre Y"
          value={camera.y}
          precision={1}
          onCommit={(y) => {
            update(sceneId, { camera: { y } });
          }}
        />
        <NumberField
          label="Zoom"
          value={camera.zoom * 100}
          precision={0}
          min={1}
          max={10_000}
          suffix="%"
          onCommit={(pct) => {
            update(sceneId, { camera: { zoom: pct / 100 } });
          }}
        />
        <NumberField
          label="Rotation"
          value={camera.rotation}
          precision={1}
          suffix="°"
          onCommit={(rotation) => {
            update(sceneId, { camera: { rotation } });
          }}
        />
      </div>
      <p className="inspector-note">
        {framed
          ? "The camera shows the whole page. Zoom in or move it to frame part of the scene."
          : "The dashed amber frame on the canvas is what the finished video shows."}
      </p>
      {!framed && (
        <div className="inspector-actions">
          <Button
            size="sm"
            icon={RotateCcw}
            onClick={() => {
              update(sceneId, { camera: defaultCamera(settings) });
            }}
          >
            Frame the whole page
          </Button>
        </div>
      )}
    </Section>
  );
}

export function NotesSection({ sceneId }: { sceneId: SceneId }) {
  const notes = useDocument((d) => d.scenes[sceneId]?.notes ?? "");
  /** The notes being typed; null while not editing, so undo shows straight away. */
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Section title="Notes">
      <textarea
        className="tx-input scene-notes"
        aria-label="Scene notes"
        placeholder="Mood, staging, what happens…"
        maxLength={20_000}
        rows={3}
        value={draft ?? notes}
        onFocus={() => {
          setDraft(notes);
        }}
        onChange={(e) => {
          setDraft(e.target.value);
        }}
        onBlur={() => {
          if (draft !== null && draft !== notes) update(sceneId, { notes: draft });
          setDraft(null);
        }}
      />
    </Section>
  );
}

/** Library characters placed in the scene, with how many times. */
export function CastSection({ sceneId }: { sceneId: SceneId }) {
  const nodes = useDocument((d) => d.scenes[sceneId]?.nodes);
  const characters = useDocument((d) => d.characters);
  const counts = new Map<string, number>();
  for (const node of Object.values(nodes ?? {})) {
    if (node.type === "character") counts.set(node.characterId, (counts.get(node.characterId) ?? 0) + 1);
  }
  return (
    <Section title="In this scene">
      {counts.size === 0 ? (
        <p className="inspector-note">No characters placed yet. Drag one in from the Characters tab.</p>
      ) : (
        <ul className="scene-cast" aria-label="Characters in this scene">
          {[...counts].map(([id, n]) => (
            <li key={id}>
              <span>{characters[id as keyof typeof characters]?.name ?? "Missing character"}</span>
              {n > 1 && <span className="rig-list-meta tabular">×{n}</span>}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function SceneExtraSections({ sceneId }: { sceneId: SceneId }) {
  return (
    <>
      <TransitionSection sceneId={sceneId} />
      <CameraSection sceneId={sceneId} />
      <CastSection sceneId={sceneId} />
      <NotesSection sceneId={sceneId} />
    </>
  );
}
