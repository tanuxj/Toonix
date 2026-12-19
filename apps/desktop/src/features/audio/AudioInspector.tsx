/**
 * Inspector for selected audio clips: where the clip sits, its trim, gain and fades, and its track's
 * kind, volume, mute and solo. Several clips share fades and delete.
 */
import {
  AUDIO_ROLES,
  clipSeconds,
  findAudioClip,
  type AudioClipId,
  type AudioRole,
  type SceneId,
} from "@toonix/core";
import { Copy, Scissors, Trash2 } from "lucide-react";
import { formatTimecode } from "../../app/time";
import { requireEditor, useDocument } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { Button } from "../../ui/Button";
import { NumberField } from "../../ui/fields";
import { toast } from "../../ui/overlays";
import { Section } from "../studio/InspectorSection";
import { deleteAudio, duplicateAudio, setFades, splitAudioAt, updateTrack } from "./audioActions";

function change(sceneId: SceneId, clipId: AudioClipId, patch: Record<string, number>): void {
  const result = requireEditor().execute("audio.updateClip", { sceneId, clipId, ...patch });
  if (!result.ok) toast("error", "Could not change the clip", result.error.message);
}

export function AudioInspector({ sceneId, clipIds }: { sceneId: SceneId; clipIds: AudioClipId[] }) {
  const scene = useDocument((d) => d.scenes[sceneId]);
  const assets = useDocument((d) => d.assets);
  const fps = useDocument((d) => d.settings.fps);
  const frame = useStudio((s) => s.frame);
  if (!scene) return null;
  const actions = (
    <div className="inspector-actions">
      <Button
        size="sm"
        icon={Scissors}
        onClick={() => {
          splitAudioAt(sceneId, clipIds, frame);
        }}
      >
        Split at playhead
      </Button>
      <Button
        size="sm"
        icon={Copy}
        onClick={() => {
          duplicateAudio(sceneId, clipIds);
        }}
      >
        Duplicate
      </Button>
      <Button
        size="sm"
        variant="danger"
        icon={Trash2}
        onClick={() => {
          deleteAudio(sceneId, clipIds);
        }}
      >
        Delete
      </Button>
    </div>
  );

  if (clipIds.length > 1) {
    return (
      <div className="inspector">
        <Section title={`${String(clipIds.length)} audio clips`}>
          <div className="inspector-grid">
            <NumberField
              label="Fade in"
              value={0}
              min={0}
              max={60}
              step={0.1}
              precision={2}
              suffix="s"
              onCommit={(s) => {
                setFades(sceneId, clipIds, { fadeInSec: s });
              }}
            />
            <NumberField
              label="Fade out"
              value={0}
              min={0}
              max={60}
              step={0.1}
              precision={2}
              suffix="s"
              onCommit={(s) => {
                setFades(sceneId, clipIds, { fadeOutSec: s });
              }}
            />
          </div>
          <p className="inspector-note">
            Fades apply to every selected clip, shortened where a clip is shorter.
          </p>
          {actions}
        </Section>
      </div>
    );
  }

  const id = clipIds[0];
  const found = id ? findAudioClip(scene, id) : null;
  if (!found || !id) return null;
  const { clip, track } = found;
  const asset = assets[clip.assetId];
  const fileSec = asset?.durationSec ?? null;
  const length = clipSeconds(clip);

  return (
    <div className="inspector">
      <Section title="Audio clip">
        <p className="inspector-file" title={asset?.file}>
          {asset?.name ?? "Missing file"}
          {fileSec !== null && <span className="tabular"> · file {fileSec.toFixed(2)} s</span>}
        </p>
        <div className="inspector-grid">
          <NumberField
            label="Starts at"
            value={clip.startFrame / fps}
            min={0}
            step={1 / fps}
            precision={2}
            suffix="s"
            onCommit={(s) => {
              change(sceneId, id, { startFrame: Math.round(s * fps) });
            }}
          />
          <label className="tx-number">
            <span className="tx-number-label">Timecode</span>
            <span className="tx-input tabular inspector-readout">{formatTimecode(clip.startFrame, fps)}</span>
          </label>
          <NumberField
            label="Trim start"
            value={clip.inSec}
            min={0}
            max={clip.outSec}
            step={0.05}
            precision={2}
            suffix="s"
            onCommit={(s) => {
              change(sceneId, id, { inSec: s });
            }}
          />
          <NumberField
            label="Trim end"
            value={clip.outSec}
            min={clip.inSec}
            max={fileSec ?? 24 * 3600}
            step={0.05}
            precision={2}
            suffix="s"
            onCommit={(s) => {
              change(sceneId, id, { outSec: s });
            }}
          />
          <NumberField
            label="Volume"
            value={clip.gain * 100}
            min={0}
            max={400}
            step={5}
            suffix="%"
            onCommit={(pct) => {
              change(sceneId, id, { gain: pct / 100 });
            }}
          />
          <label className="tx-number">
            <span className="tx-number-label">Length</span>
            <span className="tx-input tabular inspector-readout">{length.toFixed(2)} s</span>
          </label>
          <NumberField
            label="Fade in"
            value={clip.fadeInSec}
            min={0}
            max={length - clip.fadeOutSec}
            step={0.1}
            precision={2}
            suffix="s"
            onCommit={(s) => {
              change(sceneId, id, { fadeInSec: s });
            }}
          />
          <NumberField
            label="Fade out"
            value={clip.fadeOutSec}
            min={0}
            max={length - clip.fadeInSec}
            step={0.1}
            precision={2}
            suffix="s"
            onCommit={(s) => {
              change(sceneId, id, { fadeOutSec: s });
            }}
          />
        </div>
        {actions}
      </Section>
      <Section title="Track">
        <div className="inspector-grid">
          <label className="tx-number">
            <span className="tx-number-label">Kind</span>
            <select
              className="tx-input"
              aria-label="Track kind"
              value={track.role}
              onChange={(e) => {
                updateTrack(sceneId, track.id, { role: e.target.value as AudioRole });
              }}
            >
              {AUDIO_ROLES.map((r) => (
                <option key={r.role} value={r.role}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <NumberField
            label="Track volume"
            value={track.volume * 100}
            min={0}
            max={400}
            step={5}
            suffix="%"
            onCommit={(pct) => {
              updateTrack(sceneId, track.id, { volume: pct / 100 });
            }}
          />
        </div>
        <div className="inspector-checks">
          <label className="inspector-check">
            <input
              type="checkbox"
              checked={track.muted}
              onChange={(e) => {
                updateTrack(sceneId, track.id, { muted: e.target.checked });
              }}
            />
            Mute
          </label>
          <label className="inspector-check">
            <input
              type="checkbox"
              checked={track.solo}
              onChange={(e) => {
                updateTrack(sceneId, track.id, { solo: e.target.checked });
              }}
            />
            Solo
          </label>
        </div>
        <p className="inspector-note">
          {track.name}: {Object.keys(track.clips).length}{" "}
          {Object.keys(track.clips).length === 1 ? "clip" : "clips"}. Solo plays only soloed tracks.
        </p>
      </Section>
    </div>
  );
}
