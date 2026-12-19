/**
 * The mode switch shown while a character is open: Parts (draw and arrange it), Bones (build its
 * skeleton) and Animate (pose its bones in a clip). In Animate it also picks the clip and makes new ones,
 * blank or from a ready-made motion.
 */
import { MOTION_PRESETS, MOTION_PRESET_INFO, type CharacterId, type ClipId } from "@toonix/core";
import { Bone, Clapperboard, Plus, Shapes, Waypoints } from "lucide-react";
import { useDocument } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { openMenu, type MenuItem } from "../../ui/overlays";
import { newClip } from "./rigActions";
import { useRig, useRigPrefs, type CharacterMode } from "./rigState";

const MODES: readonly { id: CharacterMode; label: string; icon: typeof Bone; hint: string }[] = [
  { id: "parts", label: "Parts", icon: Shapes, hint: "Draw and arrange the character's parts" },
  {
    id: "rig",
    label: "Bones",
    icon: Bone,
    hint: "Build the skeleton and choose which parts each bone moves",
  },
  { id: "animate", label: "Animate", icon: Clapperboard, hint: "Pose the bones over time in a clip" },
];

function newClipMenu(characterId: CharacterId, anchor: DOMRect): void {
  const items: MenuItem[] = [
    { label: "Blank clip", onSelect: () => void newClip(characterId, null) },
    { kind: "separator" },
    ...MOTION_PRESETS.map((preset) => ({
      label: MOTION_PRESET_INFO[preset].label,
      onSelect: () => void newClip(characterId, preset),
    })),
  ];
  openMenu({ items, x: anchor.left, y: anchor.bottom, anchor });
}

export function CharacterModeBar({ characterId }: { characterId: CharacterId }) {
  const mode = useRig((s) => s.mode);
  const setMode = useRig((s) => s.setMode);
  const openClipId = useRig((s) => s.clipOf[characterId]);
  const openClip = useRig((s) => s.openClip);
  const ik = useRigPrefs((s) => s.ik);
  const setPrefs = useRigPrefs((s) => s.set);
  const clips = useDocument((d) => d.characters[characterId]?.clips);
  const boneCount = useDocument((d) => Object.keys(d.characters[characterId]?.bones ?? {}).length);
  const clipList = clips ? Object.values(clips) : [];
  const current = openClipId && clips?.[openClipId] ? openClipId : "";
  return (
    <>
      <div className="character-modes" role="radiogroup" aria-label="Character mode">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={mode === m.id}
            title={m.hint}
            className={mode === m.id ? "is-active" : undefined}
            onClick={() => {
              if (m.id === mode) return;
              setMode(m.id);
              // Bones and Animate open on their own panels (skeleton, clip), not on a part.
              if (m.id !== "parts") useStudio.getState().select([]);
            }}
          >
            <m.icon className="tx-icon" aria-hidden />
            {m.label}
          </button>
        ))}
      </div>
      {mode === "animate" && (
        <>
          <select
            className="tx-select character-clip-select"
            aria-label="Clip"
            value={current}
            onChange={(e) => {
              openClip(characterId, e.target.value ? (e.target.value as ClipId) : null);
            }}
          >
            <option value="">{clipList.length === 0 ? "No clips yet" : "Rest pose"}</option>
            {clipList.map((clip) => (
              <option key={clip.id} value={clip.id}>
                {clip.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="character-bar-button"
            disabled={boneCount === 0}
            title={boneCount === 0 ? "Add bones in Bones mode first" : "New clip, blank or from a motion"}
            onClick={(e) => {
              newClipMenu(characterId, e.currentTarget.getBoundingClientRect());
            }}
          >
            <Plus className="tx-icon" aria-hidden />
            New clip
          </button>
          <button
            type="button"
            role="switch"
            aria-checked={ik}
            className={`character-bar-button${ik ? " is-active" : ""}`}
            title="Drag a hand or foot and let the arm or leg bend to follow (inverse kinematics)"
            onClick={() => {
              setPrefs({ ik: !ik });
            }}
          >
            <Waypoints className="tx-icon" aria-hidden />
            Follow-through
          </button>
        </>
      )}
    </>
  );
}
