/**
 * The story plan review window: the structured plan (story beats, cast, scenes with their props,
 * actions, dialogue, camera, transitions and sound needs) shown before anything is built. Everything in
 * it can be edited; Apply builds it into the project (one undo step), touching only new scenes and
 * scenes whose plan changed.
 */
import {
  PLAN_ACTIONS,
  PLAN_SETTINGS,
  StoryPlan,
  dialogueTimes,
  type PlanAction,
  type PlanCastMember,
  type PlanDialogue,
  PlanProp,
  PlanScene,
} from "@toonix/core";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useId, useMemo, useState, type ReactNode } from "react";
import { useDocument } from "../../stores/session";
import { Button, IconButton } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { confirmAction } from "../../ui/overlays";
import { useApiReady, toggleAssistant, useAssistantPrefs } from "../assistant/assistantSession";
import { sendChat, useClaudeCode } from "../assistant/claudeCodeChat";
import {
  applyDraft,
  discardPlan,
  editPlan,
  markRegenerate,
  reviewDraft,
  setPlanOpen,
  usePlan,
} from "./planStore";
import "./storyplan.css";

const SETTING_LABEL: Record<(typeof PLAN_SETTINGS)[number], string> = {
  plain: "Plain",
  room: "Room",
  outdoors_day: "Outdoors, day",
  outdoors_night: "Outdoors, night",
  street: "Street",
};

const ACTION_LABEL: Record<(typeof PLAN_ACTIONS)[number], string> = {
  walk: "Walk",
  run: "Run",
  move: "Move",
  jump: "Jump",
  wave: "Wave",
  point: "Point",
  sit: "Sit",
  surprised: "Look surprised",
  idle: "Stand idle",
  talk: "Talk",
  appear: "Appear",
  disappear: "Disappear",
  scale: "Grow or shrink",
  rotate: "Rotate",
};

// ----------------------------------------------------------------------------------- small inputs

function Text({
  label,
  value,
  onChange,
  wide,
  placeholder,
  maxLength,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  wide?: boolean;
  placeholder?: string;
  maxLength?: number;
}) {
  return (
    <label className={`plan-field${wide ? " plan-field--wide" : ""}`}>
      <span className="plan-field-label">{label}</span>
      <input
        className="tx-input"
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
    </label>
  );
}

function Area({
  label,
  value,
  onChange,
  rows = 2,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  rows?: number;
}) {
  return (
    <label className="plan-field plan-field--wide">
      <span className="plan-field-label">{label}</span>
      <textarea
        className="tx-input plan-area"
        rows={rows}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
    </label>
  );
}

function Num({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <label className="plan-field plan-field--num">
      <span className="plan-field-label">{label}</span>
      <input
        className="tx-input"
        type="number"
        value={Number.isFinite(value) ? value : ""}
        min={min}
        max={max}
        step={step}
        onChange={(e) => {
          const n = e.target.valueAsNumber;
          if (Number.isFinite(n)) onChange(n);
        }}
      />
    </label>
  );
}

function Pick<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <label className="plan-field">
      <span className="plan-field-label">{label}</span>
      <select
        className="tx-select"
        value={value}
        onChange={(e) => {
          onChange(e.target.value as T);
        }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function Swatch({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="plan-field plan-field--swatch">
      <span className="plan-field-label">{label}</span>
      <input
        className="plan-swatch"
        type="color"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
    </label>
  );
}

function Row({
  children,
  onRemove,
  removeLabel,
}: {
  children: ReactNode;
  onRemove: () => void;
  removeLabel: string;
}) {
  return (
    <div className="plan-row">
      <div className="plan-row-fields">{children}</div>
      <IconButton size="sm" icon={Trash2} label={removeLabel} onClick={onRemove} />
    </div>
  );
}

function Group({
  title,
  count,
  onAdd,
  addLabel,
  children,
}: {
  title: string;
  count: number;
  onAdd?: () => void;
  addLabel?: string;
  children: ReactNode;
}) {
  return (
    <section className="plan-group">
      <header className="plan-group-head">
        <h4 className="plan-group-title">
          {title} <span className="plan-count">{count}</span>
        </h4>
        {onAdd && (
          <Button size="sm" variant="ghost" icon={Plus} onClick={onAdd}>
            {addLabel ?? "Add"}
          </Button>
        )}
      </header>
      {count === 0 ? <p className="plan-none">None.</p> : children}
    </section>
  );
}

// ------------------------------------------------------------------------------------------ edits

const without = <T,>(list: readonly T[], index: number): T[] => list.filter((_, i) => i !== index);
const replaceAt = <T,>(list: readonly T[], index: number, value: T): T[] =>
  list.map((item, i) => (i === index ? value : item));

function patchScene(key: string, change: (scene: PlanScene) => PlanScene): void {
  editPlan((p) => ({ ...p, scenes: p.scenes.map((s) => (s.key === key ? change(s) : s)) }));
}

function newKey(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const root = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
  let key = root || "item";
  for (let n = 2; used.has(key); n++) key = `${root || "item"}-${String(n)}`;
  return key;
}

// ----------------------------------------------------------------------------------- scene parts

function CastPlacements({ scene, cast }: { scene: PlanScene; cast: readonly PlanCastMember[] }) {
  const free = cast.filter((c) => !scene.cast.some((p) => p.who === c.key));
  return (
    <Group
      title="Who is in the scene"
      count={scene.cast.length}
      onAdd={
        free[0]
          ? () => {
              patchScene(scene.key, (s) => ({
                ...s,
                cast: [...s.cast, { who: free[0]?.key ?? "", x: 0.5, y: 0.85, scale: 1 }],
              }));
            }
          : undefined
      }
      addLabel="Add someone"
    >
      {scene.cast.map((p, i) => (
        <Row
          key={p.who}
          removeLabel={`Remove ${p.who} from this scene`}
          onRemove={() => {
            patchScene(scene.key, (s) => ({
              ...s,
              cast: without(s.cast, i),
              actions: s.actions.filter((a) => a.who !== p.who),
              dialogue: s.dialogue,
            }));
          }}
        >
          <strong className="plan-who">{cast.find((c) => c.key === p.who)?.name ?? p.who}</strong>
          <Num
            label="Across (0–1)"
            value={p.x}
            step={0.05}
            onChange={(x) => {
              patchScene(scene.key, (s) => ({ ...s, cast: replaceAt(s.cast, i, { ...p, x }) }));
            }}
          />
          <Num
            label="Feet down (0–1)"
            value={p.y}
            step={0.05}
            onChange={(y) => {
              patchScene(scene.key, (s) => ({ ...s, cast: replaceAt(s.cast, i, { ...p, y }) }));
            }}
          />
          <Num
            label="Size"
            value={p.scale}
            step={0.1}
            min={0.1}
            max={5}
            onChange={(scale) => {
              patchScene(scene.key, (s) => ({ ...s, cast: replaceAt(s.cast, i, { ...p, scale }) }));
            }}
          />
        </Row>
      ))}
    </Group>
  );
}

function Props({ scene }: { scene: PlanScene }) {
  const set = (i: number, patch: Partial<PlanProp>) => {
    patchScene(scene.key, (s) => ({
      ...s,
      props: replaceAt(s.props, i, { ...(s.props[i] as PlanProp), ...patch }),
    }));
  };
  return (
    <Group
      title="Props"
      count={scene.props.length}
      addLabel="Add a prop"
      onAdd={() => {
        patchScene(scene.key, (s) => {
          const key = newKey("prop", [...s.props.map((p) => p.key), ...s.cast.map((c) => c.who)]);
          const prop = PlanProp.parse({
            key,
            name: "Prop",
            shape: "rect",
            x: 0.5,
            y: 0.5,
          });
          return { ...s, props: [...s.props, prop] };
        });
      }}
    >
      {scene.props.map((p, i) => (
        <Row
          key={p.key}
          removeLabel={`Remove ${p.name}`}
          onRemove={() => {
            patchScene(scene.key, (s) => ({
              ...s,
              props: without(s.props, i),
              actions: s.actions.filter((a) => a.who !== p.key),
            }));
          }}
        >
          <Text
            label="Name"
            value={p.name}
            onChange={(name) => {
              set(i, { name });
            }}
            maxLength={120}
          />
          <Pick
            label="Shape"
            value={p.shape}
            options={[
              { value: "rect", label: "Rectangle" },
              { value: "ellipse", label: "Ellipse" },
              { value: "polygon", label: "Polygon" },
              { value: "text", label: "Text" },
            ]}
            onChange={(shape) => {
              set(i, { shape });
            }}
          />
          <Swatch
            label="Colour"
            value={p.color}
            onChange={(color) => {
              set(i, { color });
            }}
          />
          <Num
            label="Across"
            value={p.x}
            step={0.05}
            onChange={(x) => {
              set(i, { x });
            }}
          />
          <Num
            label="Down"
            value={p.y}
            step={0.05}
            onChange={(y) => {
              set(i, { y });
            }}
          />
          <Num
            label="Width"
            value={p.width}
            step={0.02}
            min={0}
            onChange={(width) => {
              set(i, { width });
            }}
          />
          <Num
            label="Height"
            value={p.height}
            step={0.02}
            min={0}
            onChange={(height) => {
              set(i, { height });
            }}
          />
          <Pick
            label="Layer"
            value={p.layer}
            options={[
              { value: "back", label: "Behind people" },
              { value: "front", label: "In front" },
            ]}
            onChange={(layer) => {
              set(i, { layer });
            }}
          />
          {p.shape === "text" && (
            <Text
              label="Words"
              value={p.text}
              onChange={(text) => {
                set(i, { text });
              }}
              wide
            />
          )}
        </Row>
      ))}
    </Group>
  );
}

function Actions({
  scene,
  cast,
  onRedo,
}: {
  scene: PlanScene;
  cast: readonly PlanCastMember[];
  onRedo: (text: string) => void;
}) {
  const who = [
    ...scene.cast.map((p) => ({ value: p.who, label: cast.find((c) => c.key === p.who)?.name ?? p.who })),
    ...scene.props.map((p) => ({ value: p.key, label: p.name })),
  ];
  const nameOf = (key: string) => who.find((w) => w.value === key)?.label ?? key;
  const set = (i: number, patch: Partial<PlanAction>) => {
    patchScene(scene.key, (s) => ({
      ...s,
      actions: replaceAt(s.actions, i, { ...(s.actions[i] as PlanAction), ...patch }),
    }));
  };
  return (
    <Group
      title="What happens"
      count={scene.actions.length}
      addLabel="Add an action"
      onAdd={
        who[0]
          ? () => {
              patchScene(scene.key, (s) => ({
                ...s,
                actions: [
                  ...s.actions,
                  { who: who[0]?.value ?? "", kind: "idle", startSec: 0, durationSec: 1, note: "" },
                ],
              }));
            }
          : undefined
      }
    >
      {scene.actions.map((a, i) => {
        const moves = a.kind === "walk" || a.kind === "run" || a.kind === "move";
        return (
          <Row
            key={`${String(i)}-${a.who}-${a.kind}`}
            removeLabel="Remove this action"
            onRemove={() => {
              patchScene(scene.key, (s) => ({ ...s, actions: without(s.actions, i) }));
            }}
          >
            <Pick
              label="Who"
              value={a.who}
              options={who}
              onChange={(w) => {
                set(i, { who: w });
              }}
            />
            <Pick
              label="Does"
              value={a.kind}
              options={PLAN_ACTIONS.map((k) => ({ value: k, label: ACTION_LABEL[k] }))}
              onChange={(kind) => {
                set(i, { kind });
              }}
            />
            <Num
              label="At (s)"
              value={a.startSec}
              step={0.5}
              min={0}
              onChange={(startSec) => {
                set(i, { startSec });
              }}
            />
            <Num
              label="For (s)"
              value={a.durationSec}
              step={0.5}
              min={0.1}
              onChange={(durationSec) => {
                set(i, { durationSec });
              }}
            />
            {moves && (
              <>
                <Num
                  label="To across"
                  value={a.toX ?? Number.NaN}
                  step={0.05}
                  onChange={(toX) => {
                    set(i, { toX });
                  }}
                />
                <Num
                  label="To down"
                  value={a.toY ?? Number.NaN}
                  step={0.05}
                  onChange={(toY) => {
                    set(i, { toY });
                  }}
                />
              </>
            )}
            {a.kind === "scale" && (
              <Num
                label="Times bigger"
                value={a.amount ?? 1.5}
                step={0.1}
                onChange={(amount) => {
                  set(i, { amount });
                }}
              />
            )}
            {a.kind === "rotate" && (
              <Num
                label="Degrees"
                value={a.amount ?? 90}
                step={15}
                onChange={(amount) => {
                  set(i, { amount });
                }}
              />
            )}
            <Text
              label="Note"
              value={a.note}
              onChange={(note) => {
                set(i, { note });
              }}
              wide
            />
            <Button
              size="sm"
              variant="ghost"
              icon={Sparkles}
              onClick={() => {
                onRedo(
                  `Redo this action: ${nameOf(a.who)} ${ACTION_LABEL[a.kind].toLowerCase()} at ${String(a.startSec)}s. `,
                );
              }}
            >
              Redo with the assistant
            </Button>
          </Row>
        );
      })}
    </Group>
  );
}

function Dialogue({ scene, cast }: { scene: PlanScene; cast: readonly PlanCastMember[] }) {
  const who = [
    ...cast.map((c) => ({ value: c.key, label: c.name })),
    { value: "narrator", label: "Narrator" },
  ];
  const times = dialogueTimes(scene);
  const set = (i: number, patch: Partial<PlanDialogue>) => {
    patchScene(scene.key, (s) => ({
      ...s,
      dialogue: replaceAt(s.dialogue, i, { ...(s.dialogue[i] as PlanDialogue), ...patch }),
    }));
  };
  return (
    <Group
      title="Dialogue and narration"
      count={scene.dialogue.length}
      addLabel="Add a line"
      onAdd={() => {
        patchScene(scene.key, (s) => ({
          ...s,
          dialogue: [...s.dialogue, { who: cast[0]?.key ?? "narrator", text: "…", direction: "" }],
        }));
      }}
    >
      {scene.dialogue.map((d, i) => (
        <Row
          key={`${String(i)}-${d.who}`}
          removeLabel="Remove this line"
          onRemove={() => {
            patchScene(scene.key, (s) => ({ ...s, dialogue: without(s.dialogue, i) }));
          }}
        >
          <Pick
            label="Who speaks"
            value={d.who}
            options={who}
            onChange={(w) => {
              set(i, { who: w });
            }}
          />
          <Text
            label="Line"
            value={d.text}
            onChange={(text) => {
              set(i, { text });
            }}
            wide
            maxLength={600}
          />
          <Text
            label="How (optional)"
            value={d.direction}
            onChange={(direction) => {
              set(i, { direction });
            }}
            maxLength={120}
          />
          <span className="plan-time" title="When the line is spoken">
            at {String(times[i]?.startSec ?? 0)}s
          </span>
        </Row>
      ))}
    </Group>
  );
}

function SoundNeeds({ scene }: { scene: PlanScene }) {
  return (
    <Group
      title="Sound this scene needs"
      count={scene.audio.length}
      addLabel="Add"
      onAdd={() => {
        patchScene(scene.key, (s) => ({ ...s, audio: [...s.audio, { kind: "sfx", description: "Sound" }] }));
      }}
    >
      {scene.audio.map((a, i) => (
        <Row
          key={`${String(i)}-${a.kind}`}
          removeLabel="Remove this sound"
          onRemove={() => {
            patchScene(scene.key, (s) => ({ ...s, audio: without(s.audio, i) }));
          }}
        >
          <Pick
            label="Kind"
            value={a.kind}
            options={[
              { value: "music", label: "Music" },
              { value: "sfx", label: "Sound effect" },
              { value: "ambient", label: "Ambience" },
            ]}
            onChange={(kind) => {
              patchScene(scene.key, (s) => ({ ...s, audio: replaceAt(s.audio, i, { ...a, kind }) }));
            }}
          />
          <Text
            label="What"
            value={a.description}
            wide
            onChange={(description) => {
              patchScene(scene.key, (s) => ({ ...s, audio: replaceAt(s.audio, i, { ...a, description }) }));
            }}
          />
        </Row>
      ))}
      {scene.audio.length > 0 && (
        <p className="plan-hint">Toonix adds an empty track for each; drop your own sound onto it.</p>
      )}
    </Group>
  );
}

// ---------------------------------------------------------------------------------------- scenes

function useCanAsk(): boolean {
  const viaClaudeCode = useAssistantPrefs((s) => s.chatVia === "claudeCode");
  const claudeCode = useClaudeCode((s) => s.status);
  const apiReady = useApiReady();
  return viaClaudeCode ? claudeCode?.installed === true : apiReady;
}

function SceneCard({
  scene,
  index,
  total,
  state,
  editedByHand,
  forced,
  startOpen,
}: {
  scene: PlanScene;
  index: number;
  total: number;
  state: "new" | "changed" | "unchanged";
  editedByHand: boolean;
  forced: boolean;
  startOpen: boolean;
}) {
  const cast = usePlan((s) => s.draft?.cast ?? []);
  const [open, setOpen] = useState(startOpen);
  const [ask, setAsk] = useState<string | null>(null);
  const canAsk = useCanAsk();
  const bodyId = useId();
  const set = (patch: Partial<PlanScene>) => {
    patchScene(scene.key, (s) => ({ ...s, ...patch }));
  };

  const send = () => {
    const text = (ask ?? "").trim();
    if (!text) return;
    setAsk(null);
    setPlanOpen(false);
    toggleAssistant(true);
    void sendChat(
      `Redo the scene "${scene.title}" (key ${scene.key}) of the story plan. ${text}\nCall propose_scene_rewrite with the complete new scene; keep its key, and keep the cast and props that should stay.`,
    );
  };

  const badge =
    state === "new"
      ? { text: "New", cls: "is-new" }
      : state === "changed"
        ? { text: "Will be rebuilt", cls: "is-changed" }
        : forced
          ? { text: "Will be rebuilt", cls: "is-changed" }
          : { text: "Already built", cls: "is-built" };

  return (
    <li className="plan-scene" data-scene-key={scene.key}>
      <header className="plan-scene-head">
        <button
          type="button"
          className="plan-scene-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => {
            setOpen(!open);
          }}
        >
          {open ? (
            <ChevronDown className="tx-icon" aria-hidden />
          ) : (
            <ChevronRight className="tx-icon" aria-hidden />
          )}
          <span className="plan-scene-no">{index + 1}</span>
          <span className="plan-scene-title">{scene.title}</span>
          <span className="plan-scene-meta">
            {scene.durationSec}s · {SETTING_LABEL[scene.setting]}
          </span>
        </button>
        <span className={`plan-badge ${badge.cls}`}>{badge.text}</span>
        {editedByHand && (
          <span
            className="plan-badge is-warning"
            title="You changed this scene by hand since it was generated. Rebuilding replaces those edits."
          >
            <AlertTriangle className="tx-icon" aria-hidden /> Edited by hand
          </span>
        )}
        <IconButton
          size="sm"
          icon={ArrowUp}
          label="Move scene earlier"
          disabled={index === 0}
          onClick={() => {
            editPlan((p) => {
              const scenes = [...p.scenes];
              const [m] = scenes.splice(index, 1);
              if (m) scenes.splice(index - 1, 0, m);
              return { ...p, scenes };
            });
          }}
        />
        <IconButton
          size="sm"
          icon={ArrowDown}
          label="Move scene later"
          disabled={index === total - 1}
          onClick={() => {
            editPlan((p) => {
              const scenes = [...p.scenes];
              const [m] = scenes.splice(index, 1);
              if (m) scenes.splice(index + 1, 0, m);
              return { ...p, scenes };
            });
          }}
        />
        <IconButton
          size="sm"
          icon={Trash2}
          label="Remove scene from the plan"
          disabled={total === 1}
          onClick={() => {
            void (async () => {
              if (scene.sceneId) {
                const yes = await confirmAction({
                  title: "Remove from the plan?",
                  message: `“${scene.title}” was already built. It stays in your project; it just stops being part of the plan.`,
                  confirmLabel: "Remove from plan",
                });
                if (!yes) return;
              }
              editPlan((p) => ({ ...p, scenes: p.scenes.filter((s) => s.key !== scene.key) }));
            })();
          }}
        />
      </header>
      {open && (
        <div className="plan-scene-body" id={bodyId}>
          <div className="plan-grid">
            <Text
              label="Scene title"
              value={scene.title}
              onChange={(title) => {
                set({ title });
              }}
              maxLength={120}
            />
            <Num
              label="Length (s)"
              value={scene.durationSec}
              step={1}
              min={1}
              max={300}
              onChange={(durationSec) => {
                set({ durationSec });
              }}
            />
            <Pick
              label="Setting"
              value={scene.setting}
              options={PLAN_SETTINGS.map((v) => ({ value: v, label: SETTING_LABEL[v] }))}
              onChange={(setting) => {
                set({ setting });
              }}
            />
            <Text
              label="The place, in words"
              value={scene.settingNote}
              onChange={(settingNote) => {
                set({ settingNote });
              }}
              wide
            />
            <Pick
              label="Transition in"
              value={scene.transition.kind}
              options={[
                { value: "cut", label: "Cut" },
                { value: "fade", label: "Fade through black" },
                { value: "dissolve", label: "Dissolve" },
              ]}
              onChange={(kind) => {
                set({ transition: { ...scene.transition, kind } });
              }}
            />
            {scene.transition.kind !== "cut" && (
              <Num
                label="Transition (s)"
                value={scene.transition.seconds}
                step={0.1}
                min={0.1}
                max={5}
                onChange={(seconds) => {
                  set({ transition: { ...scene.transition, seconds } });
                }}
              />
            )}
            <Area
              label="What happens in this scene"
              value={scene.summary}
              onChange={(summary) => {
                set({ summary });
              }}
            />
          </div>

          <Group
            title="Camera"
            count={scene.camera ? 1 : 0}
            addLabel="Frame the shot"
            onAdd={
              scene.camera
                ? undefined
                : () => {
                    set({ camera: { x: 0.5, y: 0.5, zoom: 1.2, note: "" } });
                  }
            }
          >
            {scene.camera && (
              <Row
                removeLabel="Use the normal framing"
                onRemove={() => {
                  const { camera: _c, ...rest } = scene;
                  editPlan((p) => ({
                    ...p,
                    scenes: p.scenes.map((s) => (s.key === scene.key ? (rest as PlanScene) : s)),
                  }));
                }}
              >
                <Num
                  label="Zoom"
                  value={scene.camera.zoom}
                  step={0.1}
                  min={0.3}
                  max={4}
                  onChange={(zoom) => {
                    set({ camera: { ...(scene.camera ?? { x: 0.5, y: 0.5, note: "" }), zoom } });
                  }}
                />
                <Num
                  label="Looks at across"
                  value={scene.camera.x}
                  step={0.05}
                  onChange={(x) => {
                    set({ camera: { ...(scene.camera ?? { y: 0.5, zoom: 1, note: "" }), x } });
                  }}
                />
                <Num
                  label="Looks at down"
                  value={scene.camera.y}
                  step={0.05}
                  onChange={(y) => {
                    set({ camera: { ...(scene.camera ?? { x: 0.5, zoom: 1, note: "" }), y } });
                  }}
                />
                <Text
                  label="Direction"
                  wide
                  value={scene.camera.note}
                  onChange={(note) => {
                    set({ camera: { ...(scene.camera ?? { x: 0.5, y: 0.5, zoom: 1 }), note } });
                  }}
                />
              </Row>
            )}
          </Group>
          <CastPlacements scene={scene} cast={cast} />
          <Props scene={scene} />
          <Actions
            scene={scene}
            cast={cast}
            onRedo={(text) => {
              setAsk(text);
            }}
          />
          <Dialogue scene={scene} cast={cast} />
          <SoundNeeds scene={scene} />

          <div className="plan-scene-foot">
            {state === "unchanged" && (
              <label className="plan-check">
                <input
                  type="checkbox"
                  checked={forced}
                  onChange={(e) => {
                    markRegenerate(scene.key, e.target.checked);
                  }}
                />
                Rebuild this scene from the plan when I apply
              </label>
            )}
            {ask === null ? (
              <Button
                size="sm"
                icon={RefreshCw}
                disabled={!canAsk}
                title={canAsk ? undefined : "Connect an AI model in Settings → Assistant first"}
                onClick={() => {
                  setAsk("");
                }}
              >
                Ask the assistant to redo this scene
              </Button>
            ) : (
              <div className="plan-ask">
                <textarea
                  className="tx-input plan-area"
                  rows={2}
                  autoFocus
                  value={ask}
                  placeholder="What should be different? (the rest of the plan stays as it is)"
                  aria-label="What should be different in this scene"
                  onChange={(e) => {
                    setAsk(e.target.value);
                  }}
                />
                <Button size="sm" variant="primary" icon={Send} disabled={ask.trim() === ""} onClick={send}>
                  Send
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setAsk(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

// ------------------------------------------------------------------------------------------ cast

function CastCard({ member, usedBy }: { member: PlanCastMember; usedBy: number }) {
  const exists = useDocument((d) =>
    member.characterId ? d.characters[member.characterId] !== undefined : false,
  );
  const byName = useDocument((d) =>
    Object.values(d.characters).some((c) => c.name.trim().toLowerCase() === member.name.trim().toLowerCase()),
  );
  const set = (patch: Partial<PlanCastMember>) => {
    editPlan((p) => ({ ...p, cast: p.cast.map((c) => (c.key === member.key ? { ...c, ...patch } : c)) }));
  };
  const look = (patch: Partial<PlanCastMember["look"]>) => {
    set({ look: { ...member.look, ...patch } });
  };
  const reused = exists || byName;
  return (
    <li className="plan-cast">
      <div className="plan-cast-main">
        <Text
          label="Name"
          value={member.name}
          onChange={(name) => {
            set({ name });
          }}
          maxLength={120}
        />
        <Pick
          label="Kind"
          value={member.kind}
          options={[
            { value: "person", label: "Person" },
            { value: "animal", label: "Animal" },
          ]}
          onChange={(kind) => {
            set({ kind });
          }}
        />
        <Text
          label="Who they are"
          value={member.description}
          wide
          onChange={(description) => {
            set({ description });
          }}
          maxLength={400}
        />
        <Swatch
          label={member.kind === "person" ? "Skin" : "Body"}
          value={member.look.skin ?? (member.kind === "person" ? "#f2c9a0" : "#c9925a")}
          onChange={(skin) => {
            look({ skin });
          }}
        />
        <Swatch
          label="Hair"
          value={member.look.hair ?? "#4a3326"}
          onChange={(hair) => {
            look({ hair });
          }}
        />
        <Swatch
          label={member.kind === "person" ? "Top" : "Ears and tail"}
          value={member.look.top ?? "#4f8fe0"}
          onChange={(top) => {
            look({ top });
          }}
        />
        {member.kind === "person" && (
          <Swatch
            label="Trousers"
            value={member.look.bottom ?? "#3b4a6b"}
            onChange={(bottom) => {
              look({ bottom });
            }}
          />
        )}
      </div>
      <div className="plan-cast-side">
        {reused ? (
          <span
            className="plan-badge is-built"
            title="A character with this name is already in your library. It is used as it is, not redrawn."
          >
            <Check className="tx-icon" aria-hidden /> In your library
          </span>
        ) : (
          <span className="plan-badge is-new">Will be drawn</span>
        )}
        <span className="plan-hint">
          In {usedBy} scene{usedBy === 1 ? "" : "s"}
        </span>
        <IconButton
          size="sm"
          icon={Trash2}
          label={`Remove ${member.name} from the cast`}
          onClick={() => {
            editPlan((p) => ({
              ...p,
              cast: p.cast.filter((c) => c.key !== member.key),
              scenes: p.scenes.map((s) => ({
                ...s,
                cast: s.cast.filter((c) => c.who !== member.key),
                actions: s.actions.filter((a) => a.who !== member.key),
                dialogue: s.dialogue.filter((d) => d.who !== member.key),
              })),
            }));
          }}
        />
      </div>
    </li>
  );
}

// ---------------------------------------------------------------------------------------- dialog

export function PlanReviewHost() {
  const draft = usePlan((s) => s.draft);
  const open = usePlan((s) => s.open);
  if (!draft || !open) return null;
  return <PlanReviewDialog />;
}

function PlanReviewDialog() {
  const draft = usePlan((s) => s.draft) as StoryPlan;
  const regenerate = usePlan((s) => s.regenerate);
  const from = usePlan((s) => s.from);
  const focusKey = usePlan((s) => s.focusKey);
  const doc = useDocument((d) => d);
  const [applying, setApplying] = useState(false);

  const review = useMemo(() => reviewDraft(doc, draft, regenerate), [doc, draft, regenerate]);
  const problems = useMemo(() => {
    const r = StoryPlan.safeParse(draft);
    return r.success
      ? []
      : r.error.issues.slice(0, 8).map((i) => `${i.path.map(String).join(" › ")}: ${i.message}`);
  }, [draft]);

  const counts = { new: 0, changed: 0, unchanged: 0 };
  for (const s of draft.scenes) counts[review.states[s.key] ?? "new"]++;
  const forcedBuilt = draft.scenes.filter(
    (s) => review.states[s.key] === "unchanged" && regenerate.includes(s.key),
  ).length;
  const rebuilding = counts.changed + forcedBuilt;
  const nothing = counts.new === 0 && rebuilding === 0;
  const total = draft.scenes.reduce((n, s) => n + s.durationSec, 0);
  const intro =
    from === "assistant"
      ? "The assistant planned this. Nothing is built yet: read it, change anything you like, then apply."
      : from === "saved"
        ? "The plan this project was built from. Change it and apply to rebuild only the scenes you changed."
        : "Describe your story here by hand. Nothing is built until you apply.";

  const apply = () => {
    setApplying(true);
    void applyDraft().finally(() => {
      setApplying(false);
    });
  };

  return (
    <Dialog
      title="Story plan"
      description={intro}
      width={980}
      onClose={() => {
        setPlanOpen(false);
      }}
      footer={
        <>
          <span className="plan-summary" role="status">
            {counts.new} new · {rebuilding} to rebuild · {counts.unchanged - forcedBuilt} as they are
            {review.dropped.length > 0 &&
              ` · ${String(review.dropped.length)} dropped from the plan (kept in the project)`}
          </span>
          <Button
            variant="ghost"
            onClick={() => {
              discardPlan();
            }}
          >
            Discard plan
          </Button>
          <Button
            onClick={() => {
              setPlanOpen(false);
            }}
          >
            Keep for later
          </Button>
          <Button
            variant="primary"
            icon={Check}
            loading={applying}
            disabled={problems.length > 0 || nothing}
            onClick={apply}
          >
            Apply plan
          </Button>
        </>
      }
    >
      <div className="plan">
        {problems.length > 0 && (
          <div className="plan-problems" role="alert">
            <strong>Fix these before applying</strong>
            <ul>
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="plan-grid">
          <Text
            label="Title"
            value={draft.title}
            onChange={(title) => {
              editPlan((p) => ({ ...p, title }));
            }}
            wide
            maxLength={120}
          />
          <Area
            label="The story in one line"
            value={draft.logline}
            onChange={(logline) => {
              editPlan((p) => ({ ...p, logline }));
            }}
          />
        </div>
        <p className="plan-total">
          {draft.scenes.length} scene{draft.scenes.length === 1 ? "" : "s"} · {total}s in all
        </p>

        {draft.structure.length > 0 && (
          <Group title="Story structure" count={draft.structure.length}>
            <ol className="plan-beats">
              {draft.structure.map((b, i) => (
                <li key={`${String(i)}-${b.beat}`}>
                  <input
                    className="tx-input plan-beat-name"
                    aria-label="Beat"
                    value={b.beat}
                    onChange={(e) => {
                      editPlan((p) => ({
                        ...p,
                        structure: replaceAt(p.structure, i, { ...b, beat: e.target.value }),
                      }));
                    }}
                  />
                  <input
                    className="tx-input"
                    aria-label="What happens"
                    value={b.summary}
                    onChange={(e) => {
                      editPlan((p) => ({
                        ...p,
                        structure: replaceAt(p.structure, i, { ...b, summary: e.target.value }),
                      }));
                    }}
                  />
                </li>
              ))}
            </ol>
          </Group>
        )}

        <Group
          title="Cast"
          count={draft.cast.length}
          addLabel="Add a character"
          onAdd={() => {
            editPlan((p) => {
              const key = newKey(
                "character",
                p.cast.map((c) => c.key),
              );
              return {
                ...p,
                cast: [
                  ...p.cast,
                  {
                    key,
                    name: "New character",
                    kind: "person",
                    description: "",
                    look: {},
                    characterId: null,
                  },
                ],
              };
            });
          }}
        >
          <ul className="plan-cast-list">
            {draft.cast.map((c) => (
              <CastCard
                key={c.key}
                member={c}
                usedBy={draft.scenes.filter((s) => s.cast.some((p) => p.who === c.key)).length}
              />
            ))}
          </ul>
        </Group>

        <Group
          title="Scenes"
          count={draft.scenes.length}
          addLabel="Add a scene"
          onAdd={() => {
            editPlan((p) => {
              const key = newKey(
                "scene",
                p.scenes.map((s) => s.key),
              );
              const scene = PlanScene.parse({
                key,
                title: `Scene ${String(p.scenes.length + 1)}`,
                durationSec: 5,
              });
              return { ...p, scenes: [...p.scenes, scene] };
            });
          }}
        >
          <ol className="plan-scenes">
            {draft.scenes.map((s, i) => (
              <SceneCard
                key={s.key}
                scene={s}
                index={i}
                total={draft.scenes.length}
                state={review.states[s.key] ?? "new"}
                editedByHand={review.editedByHand.includes(s.key)}
                forced={regenerate.includes(s.key)}
                startOpen={focusKey === s.key || draft.scenes.length === 1}
              />
            ))}
          </ol>
        </Group>
      </div>
    </Dialog>
  );
}
