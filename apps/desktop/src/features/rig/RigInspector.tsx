/**
 * Inspector panels for rigging and character animation: the skeleton of the open character, the
 * selected bone (its rest placement in Bones mode, its pose in a clip or scene), the open clip, the
 * clips a placed character plays in a scene, and which bone a part follows.
 */
import {
  BONE_ROLE_LABEL,
  BoneRole,
  SKELETON_TEMPLATES,
  SKELETON_TEMPLATE_LABEL,
  bindingOf,
  type Bone,
  type BoneId,
  type BoneProperty,
  type Character,
  type CharacterId,
  type ClipId,
  type ClipPlacement,
  type NodeId,
  type SceneId,
  type SceneNode,
} from "@toonix/core";
import { Bone as BoneIcon, Copy, Link2, Plus, Trash2, X } from "lucide-react";
import type { ReactNode } from "react";
import { requireEditor, useDocument } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { Button, IconButton } from "../../ui/Button";
import { CommitTextField, NumberField } from "../../ui/fields";
import { openMenu, toast } from "../../ui/overlays";
import { Section } from "../studio/InspectorSection";
import { KeyedField } from "../timeline/KeyToggle";
import { writeBoneChange } from "../timeline/animate";
import {
  targetLocked,
  trackFor,
  useTimelineContext,
  valueAtPlayhead,
  type TargetRef,
} from "../timeline/context";
import { addSkeleton, autoAttach, deleteClip, placeClip } from "./rigActions";
import { useRig, useRigPrefs } from "./rigState";

/** Shows a failed command's message; true when it worked. */
function report(result: { ok: true } | { ok: false; error: { message: string } }): boolean {
  if (!result.ok) toast("error", result.error.message);
  return result.ok;
}

function Select({
  label,
  value,
  disabled,
  onChange,
  children,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="tx-number">
      <span className="tx-number-label">{label}</span>
      <select
        className="tx-input"
        value={value}
        disabled={disabled}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      >
        {children}
      </select>
    </label>
  );
}

/** Bones in hierarchy order with their depth, for indented lists. */
function boneRows(character: Character): { bone: Bone; depth: number }[] {
  const out: { bone: Bone; depth: number }[] = [];
  const children = new Map<BoneId | null, Bone[]>();
  for (const bone of Object.values(character.bones)) {
    const key = bone.parentId && character.bones[bone.parentId] ? bone.parentId : null;
    children.set(key, [...(children.get(key) ?? []), bone]);
  }
  const seen = new Set<BoneId>();
  const visit = (parent: BoneId | null, depth: number) => {
    for (const bone of children.get(parent) ?? []) {
      if (seen.has(bone.id)) continue;
      seen.add(bone.id);
      out.push({ bone, depth });
      visit(bone.id, depth + 1);
    }
  };
  visit(null, 0);
  return out;
}

/** Parts of a character in layer order with their depth. */
function partRows(character: Character): { node: SceneNode; depth: number }[] {
  const out: { node: SceneNode; depth: number }[] = [];
  const visit = (ids: readonly NodeId[], depth: number) => {
    for (const id of [...ids].reverse()) {
      const node = character.nodes[id];
      if (!node) continue;
      out.push({ node, depth });
      if (node.type === "group") visit(node.children, depth + 1);
    }
  };
  visit(character.rootIds, 0);
  return out;
}

function descendantsOf(character: Character, boneId: BoneId): Set<BoneId> {
  const out = new Set<BoneId>([boneId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const bone of Object.values(character.bones)) {
      if (bone.parentId && out.has(bone.parentId) && !out.has(bone.id)) {
        out.add(bone.id);
        grew = true;
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------- Bones mode

/** The open character's skeleton, shown in Bones mode when no bone is selected. */
export function SkeletonSection({ characterId }: { characterId: CharacterId }) {
  const character = useDocument((d) => d.characters[characterId]);
  const selectBone = useRig((s) => s.selectBone);
  if (!character) return null;
  const rows = boneRows(character);
  const bound = bindingOf(character.bones);
  const parts = Object.keys(character.nodes).length;
  return (
    <Section title="Skeleton">
      {rows.length === 0 ? (
        <>
          <p className="inspector-note">
            Bones move the parts of a character together, like a puppet. Start from a ready-made skeleton, or
            draw bones with the Bone tool (B): drag from a joint to the bone&apos;s tip, and start on a tip to
            continue the chain.
          </p>
          <div className="inspector-actions">
            {SKELETON_TEMPLATES.map((template) => (
              <Button
                key={template}
                size="sm"
                icon={BoneIcon}
                onClick={() => {
                  addSkeleton(characterId, template);
                }}
              >
                {SKELETON_TEMPLATE_LABEL[template]}
              </Button>
            ))}
          </div>
        </>
      ) : (
        <>
          <ol className="rig-list" aria-label="Bones">
            {rows.map(({ bone, depth }) => (
              <li key={bone.id}>
                <button
                  type="button"
                  className="rig-list-item"
                  style={{ paddingLeft: 8 + depth * 12 }}
                  onClick={() => {
                    selectBone(bone.id);
                  }}
                >
                  <BoneIcon className="tx-icon" aria-hidden />
                  <span className="rig-list-name">{bone.name}</span>
                  {bone.boundNodeIds.length > 0 && (
                    <span className="rig-list-meta tabular">{bone.boundNodeIds.length}</span>
                  )}
                </button>
              </li>
            ))}
          </ol>
          <dl className="inspector-facts">
            <dt>Bones</dt>
            <dd className="tabular">{rows.length}</dd>
            <dt>Parts attached</dt>
            <dd className="tabular">
              {bound.size} of {parts}
            </dd>
          </dl>
          <div className="inspector-actions">
            <Button
              size="sm"
              icon={Link2}
              disabled={parts === 0}
              onClick={() => {
                autoAttach(characterId);
              }}
            >
              Attach parts to nearest bones
            </Button>
          </div>
          <p className="inspector-note">
            Drag a bone&apos;s joint to move it, its tip to aim and size it. Click a bone to choose which
            parts it moves. Then switch to Animate to pose it.
          </p>
        </>
      )}
    </Section>
  );
}

/** The selected bone of the open character in Bones mode: its name, job, place and parts. */
export function BoneInspector({ characterId, boneId }: { characterId: CharacterId; boneId: BoneId }) {
  const character = useDocument((d) => d.characters[characterId]);
  const selectBone = useRig((s) => s.selectBone);
  const bone = character?.bones[boneId];
  if (!character || !bone) return null;
  const update = (
    change: Partial<
      Pick<Bone, "name" | "role" | "x" | "y" | "rotation" | "length" | "minRotation" | "maxRotation">
    >,
  ) => report(requireEditor().execute("bone.update", { characterId, boneId, ...change }));
  const usedRoles = new Map(
    Object.values(character.bones)
      .filter((b) => b.id !== boneId && b.role)
      .map((b) => [b.role, b.name]),
  );
  const blocked = descendantsOf(character, boneId);
  const binding = bindingOf(character.bones);
  const limited = bone.minRotation !== null || bone.maxRotation !== null;
  return (
    <>
      <Section title="Bone">
        <CommitTextField
          label="Name"
          value={bone.name}
          onCommit={(name) => {
            update({ name });
          }}
        />
        <Select
          label="Job"
          value={bone.role ?? ""}
          onChange={(v) => {
            update({ role: v ? (v as BoneRole) : null });
          }}
        >
          <option value="">None</option>
          {BoneRole.options.map((role) => (
            <option key={role} value={role} disabled={usedRoles.has(role)}>
              {BONE_ROLE_LABEL[role]}
              {usedRoles.has(role) ? ` (${usedRoles.get(role) ?? ""})` : ""}
            </option>
          ))}
        </Select>
        <Select
          label="Attached to"
          value={bone.parentId ?? ""}
          onChange={(v) => {
            report(
              requireEditor().execute("bone.setParent", {
                characterId,
                boneId,
                parentId: v ? (v as BoneId) : null,
              }),
            );
          }}
        >
          <option value="">Nothing (root bone)</option>
          {boneRows(character)
            .filter(({ bone: b }) => !blocked.has(b.id))
            .map(({ bone: b, depth }) => (
              <option key={b.id} value={b.id}>
                {"\u2002".repeat(depth)}
                {b.name}
              </option>
            ))}
        </Select>
        <p className="inspector-note">
          The job tells ready-made motions (walk, wave, talk…) which bone to move.
        </p>
      </Section>
      <Section title="Rest position">
        <div className="inspector-grid">
          <NumberField
            label="Length"
            value={bone.length}
            precision={1}
            min={1}
            onCommit={(length) => {
              update({ length });
            }}
          />
          <NumberField
            label="Angle"
            value={bone.rotation}
            precision={1}
            suffix="°"
            onCommit={(rotation) => {
              update({ rotation });
            }}
          />
          <NumberField
            label="X"
            value={bone.x}
            precision={1}
            onCommit={(x) => {
              update({ x });
            }}
          />
          <NumberField
            label="Y"
            value={bone.y}
            precision={1}
            onCommit={(y) => {
              update({ y });
            }}
          />
        </div>
        <label className="inspector-check">
          <input
            type="checkbox"
            checked={limited}
            onChange={(e) => {
              if (e.target.checked)
                update({ minRotation: bone.rotation - 90, maxRotation: bone.rotation + 90 });
              else update({ minRotation: null, maxRotation: null });
            }}
          />
          Limit how far it bends
        </label>
        {limited && (
          <div className="inspector-grid">
            <NumberField
              label="From"
              value={bone.minRotation ?? bone.rotation - 180}
              precision={0}
              suffix="°"
              max={bone.maxRotation ?? 3600}
              onCommit={(minRotation) => {
                update({ minRotation });
              }}
            />
            <NumberField
              label="To"
              value={bone.maxRotation ?? bone.rotation + 180}
              precision={0}
              suffix="°"
              min={bone.minRotation ?? -3600}
              onCommit={(maxRotation) => {
                update({ maxRotation });
              }}
            />
          </div>
        )}
      </Section>
      <Section title="Moves these parts">
        {partRows(character).length === 0 ? (
          <p className="inspector-note">Draw parts in Parts mode first.</p>
        ) : (
          <ul className="rig-parts" aria-label="Parts this bone moves">
            {partRows(character).map(({ node, depth }) => {
              const owner = binding.get(node.id);
              const other = owner && owner !== boneId ? character.bones[owner]?.name : undefined;
              return (
                <li key={node.id} style={{ paddingLeft: depth * 12 }}>
                  <label className="inspector-check">
                    <input
                      type="checkbox"
                      checked={owner === boneId}
                      onChange={(e) => {
                        if (e.target.checked)
                          report(
                            requireEditor().execute("bone.bind", { characterId, boneId, nodeIds: [node.id] }),
                          );
                        else
                          report(requireEditor().execute("bone.unbind", { characterId, nodeIds: [node.id] }));
                      }}
                    />
                    <span className="rig-parts-name">{node.name}</span>
                    {other && <span className="rig-list-meta">{other}</span>}
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        <p className="inspector-note">
          A part inside a group follows the group&apos;s bone unless you tick it here.
        </p>
      </Section>
      <Section title="Remove">
        <div className="inspector-actions">
          <Button
            size="sm"
            variant="danger"
            icon={Trash2}
            onClick={() => {
              if (report(requireEditor().execute("bone.delete", { characterId, boneIds: [boneId] })))
                selectBone(null);
            }}
          >
            Delete bone
          </Button>
        </div>
        <p className="inspector-note">Bones attached to it move up to its parent; its parts go with them.</p>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------------------------- posing

const POSE_FIELDS: readonly { property: BoneProperty; label: string; suffix: string; percent: boolean }[] = [
  { property: "rotation", label: "Rotation", suffix: "°", percent: false },
  { property: "scaleX", label: "Stretch", suffix: "%", percent: true },
  { property: "scaleY", label: "Thickness", suffix: "%", percent: true },
  { property: "x", label: "Offset X", suffix: "", percent: false },
  { property: "y", label: "Offset Y", suffix: "", percent: false },
];

/** Pose of a bone at the playhead, in the open clip or on a placed character in a scene. */
export function BonePoseInspector({ target }: { target: Required<Pick<TargetRef, "boneId">> & TargetRef }) {
  const ctx = useTimelineContext();
  const ik = useRigPrefs((s) => s.ik);
  const setPrefs = useRigPrefs((s) => s.set);
  const selectBone = useRig((s) => s.selectBone);
  const setPosing = useRig((s) => s.setPosing);
  const characters = useDocument((d) => d.characters);
  if (!ctx) return null;
  const character =
    ctx.kind === "clip"
      ? ctx.character
      : (() => {
          const node = target.nodeId ? ctx.scene.nodes[target.nodeId] : undefined;
          return node?.type === "character" ? characters[node.characterId] : undefined;
        })();
  const bone = character?.bones[target.boneId];
  if (!character || !bone) return null;
  const locked = targetLocked(ctx, target);
  const write = (property: BoneProperty, value: number) => {
    const result = requireEditor().transaction(`Pose ${bone.name}`, (tx) => {
      writeBoneChange(tx, target, { [property]: value });
    });
    if (!result.ok) toast("error", result.error.message);
  };
  return (
    <Section title={ctx.kind === "clip" ? `Pose: ${bone.name}` : `${character.name}: ${bone.name}`}>
      <div className="inspector-grid">
        {POSE_FIELDS.map((f) => {
          const value = valueAtPlayhead(ctx, target, f.property);
          return (
            <KeyedField
              key={f.property}
              target={target}
              property={f.property}
              track={trackFor(ctx, target, f.property)}
              frame={ctx.frame}
              enabled
              locked={locked}
            >
              <NumberField
                label={f.label}
                value={f.percent ? value * 100 : value}
                precision={1}
                suffix={f.suffix}
                disabled={locked}
                onCommit={(v) => {
                  write(f.property, f.percent ? v / 100 : v);
                }}
              />
            </KeyedField>
          );
        })}
      </div>
      <label className="inspector-check">
        <input
          type="checkbox"
          checked={ik}
          onChange={(e) => {
            setPrefs({ ik: e.target.checked });
          }}
        />
        Follow-through: dragging a tip bends the bone above too
      </label>
      <p className="inspector-note">
        Drag the bone on the canvas to rotate it (Shift snaps to 15°). Each change keys this frame.
        {ctx.kind === "scene" ? " Poses set here override the character's clips." : ""}
      </p>
      <div className="inspector-actions">
        <Button
          size="sm"
          icon={X}
          onClick={() => {
            if (ctx.kind === "scene") setPosing(false);
            else selectBone(null);
          }}
        >
          Done posing
        </Button>
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------- clips

/** The clip open in Animate mode. */
export function ClipSection({ characterId, clipId }: { characterId: CharacterId; clipId: ClipId }) {
  const clip = useDocument((d) => d.characters[characterId]?.clips[clipId]);
  const fps = useDocument((d) => d.settings.fps);
  const openClip = useRig((s) => s.openClip);
  if (!clip) return null;
  const update = (change: { name?: string; durationFrames?: number; loop?: boolean }) =>
    report(requireEditor().execute("clip.update", { characterId, clipId, ...change }));
  return (
    <Section title="Clip">
      <CommitTextField
        label="Name"
        value={clip.name}
        onCommit={(name) => {
          update({ name });
        }}
      />
      <div className="inspector-grid">
        <NumberField
          label="Length"
          value={clip.durationFrames}
          min={1}
          max={100_000}
          suffix=" fr"
          onCommit={(durationFrames) => {
            update({ durationFrames: Math.round(durationFrames) });
          }}
        />
        <span className="inspector-note tabular">{(clip.durationFrames / fps).toFixed(2)} s</span>
      </div>
      <label className="inspector-check">
        <input
          type="checkbox"
          checked={clip.loop}
          onChange={(e) => {
            update({ loop: e.target.checked });
          }}
        />
        Loops (the last frame flows back into the first)
      </label>
      <p className="inspector-note">
        Click a bone, then drag it to pose it at the playhead; every change sets a keyframe. Place the clip on
        the character in a scene to play it there.
      </p>
      <div className="inspector-actions">
        <Button
          size="sm"
          icon={Copy}
          onClick={() => {
            const result = requireEditor().execute("clip.duplicate", { characterId, clipId });
            if (!result.ok) toast("error", result.error.message);
            else openClip(characterId, result.value.clipId);
          }}
        >
          Duplicate
        </Button>
        <Button
          size="sm"
          variant="danger"
          icon={Trash2}
          onClick={() => {
            void deleteClip(characterId, clipId);
          }}
        >
          Delete
        </Button>
      </div>
    </Section>
  );
}

function PlacementRow({
  sceneId,
  nodeId,
  placement,
  character,
  locked,
}: {
  sceneId: SceneId;
  nodeId: NodeId;
  placement: ClipPlacement;
  character: Character;
  locked: boolean;
}) {
  const setFrame = useStudio((s) => s.setFrame);
  const clip = character.clips[placement.clipId];
  const update = (change: Partial<Omit<ClipPlacement, "id">>) =>
    report(
      requireEditor().execute("clip.updatePlacement", {
        sceneId,
        nodeId,
        placementId: placement.id,
        ...change,
      }),
    );
  return (
    <li className="rig-placement">
      <div className="rig-placement-head">
        <select
          className="tx-input"
          aria-label="Clip"
          value={placement.clipId}
          disabled={locked}
          onChange={(e) => {
            update({ clipId: e.target.value as ClipId });
          }}
        >
          {Object.values(character.clips).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <IconButton
          icon={X}
          label={`Remove ${clip?.name ?? "clip"}`}
          disabled={locked}
          onClick={() => {
            report(
              requireEditor().execute("clip.removePlacement", {
                sceneId,
                nodeId,
                placementIds: [placement.id],
              }),
            );
          }}
        />
      </div>
      <div className="inspector-grid">
        <NumberField
          label="Starts"
          value={placement.startFrame}
          min={0}
          disabled={locked}
          onCommit={(startFrame) => {
            update({ startFrame: Math.round(startFrame) });
            setFrame(Math.round(startFrame));
          }}
        />
        <NumberField
          label="Length"
          value={placement.durationFrames}
          min={1}
          suffix=" fr"
          disabled={locked}
          onCommit={(durationFrames) => {
            update({ durationFrames: Math.round(durationFrames) });
          }}
        />
        <NumberField
          label="Speed"
          value={placement.speed * 100}
          min={10}
          max={1000}
          suffix="%"
          disabled={locked}
          onCommit={(pct) => {
            update({ speed: pct / 100 });
          }}
        />
        <NumberField
          label="Blend in"
          value={placement.blendFrames}
          min={0}
          max={1000}
          suffix=" fr"
          disabled={locked}
          onCommit={(blendFrames) => {
            update({ blendFrames: Math.round(blendFrames) });
          }}
        />
      </div>
    </li>
  );
}

/** Clips a placed character plays in the scene. */
export function PlacedAnimationSection({ sceneId, node }: { sceneId: SceneId; node: SceneNode }) {
  const character = useDocument((d) =>
    node.type === "character" ? d.characters[node.characterId] : undefined,
  );
  const frame = useStudio((s) => s.frame);
  const posing = useRig((s) => s.posing);
  const setPosing = useRig((s) => s.setPosing);
  if (node.type !== "character" || !character) return null;
  const clips = Object.values(character.clips);
  const placements = [...node.clips].sort((a, b) => a.startFrame - b.startFrame);
  const boneCount = Object.keys(character.bones).length;
  return (
    <Section title="Animation">
      {boneCount > 0 && (
        <div className="inspector-actions">
          <Button
            size="sm"
            icon={BoneIcon}
            variant={posing ? "primary" : "default"}
            aria-pressed={posing}
            disabled={node.locked}
            onClick={() => {
              setPosing(!posing);
            }}
          >
            Pose bones
          </Button>
        </div>
      )}
      {posing && (
        <p className="inspector-note">
          Click a bone on the canvas and drag to pose it at this frame. Poses override the clips. Esc stops.
        </p>
      )}
      {clips.length === 0 ? (
        <p className="inspector-note">
          {boneCount === 0
            ? "Give the character bones (Edit character, then Bones) to animate it with clips."
            : "This character has no clips yet. Edit it and make one in Animate mode (walk, wave, talk…)."}
        </p>
      ) : (
        <>
          {placements.length > 0 && (
            <ol className="rig-placements" aria-label="Clips playing">
              {placements.map((p) => (
                <PlacementRow
                  key={p.id}
                  sceneId={sceneId}
                  nodeId={node.id}
                  placement={p}
                  character={character}
                  locked={node.locked}
                />
              ))}
            </ol>
          )}
          <Button
            size="sm"
            icon={Plus}
            disabled={node.locked}
            onClick={(e) => {
              openMenu({
                items: clips.map((clip) => ({
                  label: clip.name,
                  onSelect: () => {
                    placeClip(sceneId, node.id, clip.id, frame);
                  },
                })),
                x: 0,
                y: 0,
                anchor: e.currentTarget.getBoundingClientRect(),
              });
            }}
          >
            Play a clip from frame {frame}
          </Button>
          <p className="inspector-note">
            Later clips take over from earlier ones; blend in to ease between them. Clips also show as bars in
            the timeline.
          </p>
        </>
      )}
    </Section>
  );
}

/** In a character: which bone a part follows. */
export function PartBoneField({ characterId, nodeId }: { characterId: CharacterId; nodeId: NodeId }) {
  const character = useDocument((d) => d.characters[characterId]);
  if (!character || Object.keys(character.bones).length === 0) return null;
  const direct = bindingOf(character.bones).get(nodeId) ?? "";
  return (
    <Section title="Bone">
      <Select
        label="Follows"
        value={direct}
        onChange={(v) => {
          if (v) report(requireEditor().execute("bone.bind", { characterId, boneId: v, nodeIds: [nodeId] }));
          else report(requireEditor().execute("bone.unbind", { characterId, nodeIds: [nodeId] }));
        }}
      >
        <option value="">{direct ? "No bone" : "Its group's bone, or none"}</option>
        {boneRows(character).map(({ bone, depth }) => (
          <option key={bone.id} value={bone.id}>
            {"\u2002".repeat(depth)}
            {bone.name}
          </option>
        ))}
      </Select>
    </Section>
  );
}
