import {
  animateNode,
  applyPartValues,
  characterFrame,
  indexTracks,
  instancesOf,
  isCharacterId,
  spaceOf,
  type AnimatableProperty,
  type CharacterId,
  type Paint,
  type PayloadOf,
  type SceneId,
  type SceneNode,
  type SpaceId,
  findAudioClip,
  type AudioClipId,
} from "@toonix/core";
import { AudioInspector } from "../audio/AudioInspector";
import { useAudioSelection } from "../audio/audioActions";
import {
  AlignCenter,
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignLeft,
  AlignRight,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowDown,
  ArrowUp,
  BringToFront,
  Check,
  Copy,
  Group,
  PersonStanding,
  Pencil,
  Shapes,
  Spline,
  Ungroup,
  SendToBack,
  Settings2,
  type LucideIcon,
} from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { useDialogs } from "../../app/dialogs";
import { requireEditor, useDocument } from "../../stores/session";
import { spaceIdOf, useStudio } from "../../stores/studio";
import { Button, IconButton } from "../../ui/Button";
import {
  alignSelection,
  arrangeSelection,
  canGroup,
  duplicateSelection,
  finishCharacterEditing,
  groupSelection,
  resizeObject,
  setObjectProps,
  type AlignEdge,
} from "../canvas/canvasActions";
import { activeCanvas } from "../canvas/controller";
import { useDrawStyle, useTool } from "../canvas/canvasState";
import {
  canMakeCharacter,
  convertSvgToShapes,
  convertToPaths,
  detachSelectedCharacter,
  editPlacedCharacter,
  makeCharacterFromSelection,
  renameCharacter,
  updateCharacterDetails,
} from "../canvas/characterActions";
import { ColorField, CommitTextField, NumberField } from "../../ui/fields";
import { toast } from "../../ui/overlays";
import { KeyedField } from "../timeline/KeyToggle";
import { useTimelineContext } from "../timeline/context";
import { updateObject } from "./sceneActions";
import { Section } from "./InspectorSection";
import { SceneExtraSections } from "../story/SceneSettings";
import {
  BoneInspector,
  BonePoseInspector,
  ClipSection,
  PartBoneField,
  PlacedAnimationSection,
  SkeletonSection,
} from "../rig/RigInspector";
import { parseBoneKey, useRig } from "../rig/rigState";

function sceneUpdate(
  sceneId: SceneId,
  change: { name?: string; durationFrames?: number; backgroundColor?: string },
) {
  const result = requireEditor().execute("scene.update", { sceneId, ...change });
  if (!result.ok) toast("error", result.error.message);
}

function SceneBasics({ sceneId }: { sceneId: SceneId }) {
  const scene = useDocument((d) => d.scenes[sceneId]);
  const fps = useDocument((d) => d.settings.fps);
  if (!scene) return null;
  const background = scene.background.kind === "solid" ? scene.background.color : "#ffffff";
  return (
    <Section title="Scene">
      <CommitTextField
        label="Name"
        value={scene.name}
        onCommit={(name) => {
          sceneUpdate(sceneId, { name });
        }}
      />
      <div className="inspector-grid">
        <NumberField
          label="Length"
          value={scene.durationFrames / fps}
          precision={2}
          step={0.5}
          min={1 / fps}
          max={3600}
          suffix="s"
          onCommit={(seconds) => {
            sceneUpdate(sceneId, { durationFrames: Math.max(1, Math.round(seconds * fps)) });
          }}
        />
        <NumberField
          label="Frames"
          value={scene.durationFrames}
          min={1}
          max={100_000}
          onCommit={(frames) => {
            sceneUpdate(sceneId, { durationFrames: frames });
          }}
        />
      </div>
      <ColorField
        label="Background"
        value={background}
        onCommit={(backgroundColor) => {
          sceneUpdate(sceneId, { backgroundColor });
        }}
      />
    </Section>
  );
}

/** Everything about a scene: name, length, background, transition, camera, cast and notes. */
export function SceneInspector({ sceneId }: { sceneId: SceneId }) {
  return (
    <>
      <SceneBasics sceneId={sceneId} />
      <SceneExtraSections sceneId={sceneId} />
    </>
  );
}

function ProjectSummary() {
  const settings = useDocument((d) => d.settings);
  const sceneCount = useDocument((d) => d.sceneOrder.length);
  const show = useDialogs((s) => s.show);
  return (
    <Section title="Project">
      <dl className="inspector-facts">
        <dt>Canvas</dt>
        <dd className="tabular">
          {settings.width} × {settings.height}
        </dd>
        <dt>Frame rate</dt>
        <dd className="tabular">{settings.fps} fps</dd>
        <dt>Scenes</dt>
        <dd className="tabular">{sceneCount}</dd>
      </dl>
      <Button
        size="sm"
        icon={Settings2}
        onClick={() => {
          show("projectSettings");
        }}
      >
        Project settings…
      </Button>
    </Section>
  );
}

type ObjectNode = SceneNode;

function TransformSection({ sceneId, node: stored }: { sceneId: SpaceId; node: ObjectNode }) {
  // Values as they are at the playhead (of the scene, or of the character's open clip); the diamonds
  // add or remove keyframes there.
  const ctx = useTimelineContext();
  const active =
    ctx !== null && (ctx.kind === "scene" ? ctx.sceneId === sceneId : ctx.characterId === sceneId)
      ? ctx
      : null;
  const animatable = active !== null;
  const frame = active?.frame ?? 0;
  const tracks = useMemo(
    () => (active ? indexTracks(active.tracks).get(stored.id) : undefined),
    [active, stored.id],
  );
  const node = useMemo(() => {
    if (!active) return stored;
    const ctx = active;
    if (ctx.kind === "clip") {
      return applyPartValues(
        stored,
        characterFrame(ctx.character, { frame, clipId: ctx.clipId }).parts.get(stored.id),
      );
    }
    return animateNode(stored, tracks, frame);
  }, [active, stored, tracks, frame]);
  const target = useMemo(() => ({ nodeId: stored.id }), [stored.id]);
  const keyed = (property: AnimatableProperty, field: ReactNode) => (
    <KeyedField
      target={target}
      property={property}
      track={tracks?.[property]}
      frame={frame}
      enabled={animatable}
      locked={node.locked}
    >
      {field}
    </KeyedField>
  );
  const t = node.transform;
  const locked = node.locked;
  const set = (transform: Record<string, number>) => {
    updateObject(sceneId, node.id, { transform });
  };
  // Size changes keep the top-left in place and a centred pivot centred.
  const ratio = (next: number, prev: number) => (prev > 0 ? next / prev : 1);
  const size =
    node.type === "rect" || node.type === "image" || node.type === "svg"
      ? {
          w: node.width,
          h: node.height,
          set: (w: number, h: number) => {
            resizeObject(
              sceneId,
              node.id,
              { width: w, height: h },
              ratio(w, node.width),
              ratio(h, node.height),
            );
          },
        }
      : node.type === "ellipse"
        ? {
            w: node.radiusX * 2,
            h: node.radiusY * 2,
            set: (w: number, h: number) => {
              resizeObject(
                sceneId,
                node.id,
                { radiusX: w / 2, radiusY: h / 2 },
                ratio(w, node.radiusX * 2),
                ratio(h, node.radiusY * 2),
              );
            },
          }
        : null;
  return (
    <Section title="Transform">
      <div className="inspector-grid">
        {keyed(
          "x",
          <NumberField
            label="X"
            value={t.x}
            precision={1}
            disabled={locked}
            onCommit={(x) => {
              set({ x });
            }}
          />,
        )}
        {keyed(
          "y",
          <NumberField
            label="Y"
            value={t.y}
            precision={1}
            disabled={locked}
            onCommit={(y) => {
              set({ y });
            }}
          />,
        )}
        {size && (
          <>
            <NumberField
              label="Width"
              value={size.w}
              precision={1}
              min={0}
              disabled={locked}
              onCommit={(w) => {
                size.set(w, size.h);
              }}
            />
            <NumberField
              label="Height"
              value={size.h}
              precision={1}
              min={0}
              disabled={locked}
              onCommit={(h) => {
                size.set(size.w, h);
              }}
            />
          </>
        )}
        {keyed(
          "rotation",
          <NumberField
            label="Rotation"
            value={t.rotation}
            precision={1}
            suffix="°"
            disabled={locked}
            onCommit={(rotation) => {
              set({ rotation });
            }}
          />,
        )}
        {keyed(
          "opacity",
          <NumberField
            label="Opacity"
            value={Math.round(node.opacity * 100)}
            min={0}
            max={100}
            suffix="%"
            disabled={locked}
            onCommit={(pct) => {
              updateObject(sceneId, node.id, { opacity: pct / 100 });
            }}
          />,
        )}
        {keyed(
          "scaleX",
          <NumberField
            label="Scale X"
            value={t.scaleX * 100}
            precision={1}
            suffix="%"
            disabled={locked}
            onCommit={(v) => {
              set({ scaleX: v / 100 });
            }}
          />,
        )}
        {keyed(
          "scaleY",
          <NumberField
            label="Scale Y"
            value={t.scaleY * 100}
            precision={1}
            suffix="%"
            disabled={locked}
            onCommit={(v) => {
              set({ scaleY: v / 100 });
            }}
          />,
        )}
      </div>
    </Section>
  );
}

const DEFAULT_FILL = "#7438f8";
const DEFAULT_STROKE = "#1a1917";

function PaintField({
  label,
  paint,
  disabled,
  fallback,
  onChange,
}: {
  label: string;
  paint: Paint;
  disabled: boolean;
  fallback: string;
  onChange: (paint: Paint) => void;
}) {
  const on = paint.kind === "solid";
  return (
    <div className="inspector-paint">
      <label className="inspector-check">
        <input
          type="checkbox"
          checked={on}
          disabled={disabled}
          onChange={(e) => {
            onChange(e.target.checked ? { kind: "solid", color: fallback } : { kind: "none" });
          }}
        />
        {label}
      </label>
      {on && !disabled && (
        <ColorField
          label={`${label} colour`}
          alpha
          value={paint.color}
          onCommit={(color) => {
            onChange({ kind: "solid", color });
          }}
        />
      )}
    </div>
  );
}

function AppearanceSection({ sceneId, node }: { sceneId: SpaceId; node: ObjectNode }) {
  if (node.type !== "rect" && node.type !== "ellipse" && node.type !== "polygon" && node.type !== "path")
    return null;
  const props = (change: PayloadOf<"node.setProps">["props"]) => {
    setObjectProps(sceneId, node.id, change);
  };
  const locked = node.locked;
  const fillable = node.type !== "polygon" || node.closed;
  return (
    <Section title="Appearance">
      {fillable && (
        <PaintField
          label="Fill"
          paint={node.fill}
          disabled={locked}
          fallback={DEFAULT_FILL}
          onChange={(fill) => {
            props({ fill });
          }}
        />
      )}
      <PaintField
        label="Stroke"
        paint={node.stroke.paint}
        disabled={locked}
        fallback={DEFAULT_STROKE}
        onChange={(paint) => {
          props({
            stroke: paint.kind === "solid" && node.stroke.width === 0 ? { paint, width: 4 } : { paint },
          });
        }}
      />
      <div className="inspector-grid">
        {node.stroke.paint.kind === "solid" && (
          <NumberField
            label="Stroke width"
            value={node.stroke.width}
            min={0}
            max={1000}
            precision={1}
            disabled={locked}
            onCommit={(width) => {
              props({ stroke: { width } });
            }}
          />
        )}
        {node.stroke.paint.kind === "solid" && (
          <label className="tx-number">
            <span className="tx-number-label">Corners</span>
            <select
              className="tx-input"
              value={node.stroke.join}
              disabled={locked}
              onChange={(e) => {
                props({ stroke: { join: e.target.value as "miter" | "round" | "bevel" } });
              }}
            >
              <option value="round">Round</option>
              <option value="miter">Sharp</option>
              <option value="bevel">Bevelled</option>
            </select>
          </label>
        )}
        {node.stroke.paint.kind === "solid" && node.type !== "rect" && node.type !== "ellipse" && (
          <label className="tx-number">
            <span className="tx-number-label">Line ends</span>
            <select
              className="tx-input"
              value={node.stroke.cap}
              disabled={locked}
              onChange={(e) => {
                props({ stroke: { cap: e.target.value as "butt" | "round" | "square" } });
              }}
            >
              <option value="round">Round</option>
              <option value="butt">Flat</option>
              <option value="square">Square</option>
            </select>
          </label>
        )}
        {node.type === "path" && node.fill.kind === "solid" && (
          <label className="tx-number">
            <span className="tx-number-label">Overlaps</span>
            <select
              className="tx-input"
              value={node.fillRule}
              disabled={locked}
              onChange={(e) => {
                props({ fillRule: e.target.value as "nonzero" | "evenodd" });
              }}
            >
              <option value="nonzero">Filled</option>
              <option value="evenodd">Cut holes</option>
            </select>
          </label>
        )}
        {node.type === "rect" && (
          <NumberField
            label="Corner radius"
            value={node.cornerRadius}
            min={0}
            precision={1}
            disabled={locked}
            onCommit={(cornerRadius) => {
              props({ cornerRadius });
            }}
          />
        )}
      </div>
      {node.type === "polygon" && (
        <label className="inspector-check">
          <input
            type="checkbox"
            checked={node.closed}
            disabled={locked || node.points.length < 6}
            onChange={(e) => {
              props(
                e.target.checked && node.fill.kind === "none"
                  ? { closed: true, fill: { kind: "solid", color: DEFAULT_FILL } }
                  : { closed: e.target.checked },
              );
            }}
          />
          Closed shape
        </label>
      )}
    </Section>
  );
}

function ShapeActionsSection({ node }: { node: ObjectNode }) {
  const editable = node.type === "path" || node.type === "polygon";
  const convertible = node.type === "rect" || node.type === "ellipse" || node.type === "polygon";
  if (node.type === "svg") {
    return (
      <Section title="Drawing">
        <p className="inspector-note">Turn the SVG into vector shapes you can recolour and reshape.</p>
        <Button
          size="sm"
          icon={Shapes}
          disabled={node.locked}
          onClick={() => void convertSvgToShapes(node.id)}
        >
          Convert to editable shapes
        </Button>
      </Section>
    );
  }
  if (!editable && !convertible) return null;
  return (
    <Section title="Shape">
      <div className="inspector-actions">
        {editable && (
          <Button
            size="sm"
            icon={Spline}
            disabled={node.locked}
            onClick={() => {
              activeCanvas()?.editPoints(node.id);
            }}
          >
            Edit points
          </Button>
        )}
        {convertible && (
          <Button size="sm" disabled={node.locked} onClick={convertToPaths}>
            Convert to path
          </Button>
        )}
      </div>
    </Section>
  );
}

function PlacedCharacterSection({ node }: { node: ObjectNode }) {
  const characterId = node.type === "character" ? node.characterId : null;
  const character = useDocument((d) => (characterId ? d.characters[characterId] : undefined));
  const uses = useDocument((d) => (characterId ? instancesOf(d, characterId).length : 0));
  if (node.type !== "character") return null;
  if (!character) {
    return (
      <Section title="Character">
        <p className="inspector-note">This character is missing from the library.</p>
      </Section>
    );
  }
  return (
    <Section title="Character">
      <dl className="inspector-facts">
        <dt>Library</dt>
        <dd>{character.name}</dd>
        <dt>Parts</dt>
        <dd className="tabular">{Object.keys(character.nodes).length}</dd>
        <dt>Placed</dt>
        <dd className="tabular">{uses === 1 ? "once" : `${String(uses)} times`}</dd>
      </dl>
      <div className="inspector-actions">
        <Button
          size="sm"
          icon={PersonStanding}
          onClick={() => {
            editPlacedCharacter(node.id, null);
          }}
        >
          Edit character
        </Button>
        <Button size="sm" icon={Ungroup} disabled={node.locked} onClick={detachSelectedCharacter}>
          Break apart
        </Button>
      </div>
      <p className="inspector-note">Editing changes every place this character is used.</p>
    </Section>
  );
}

/** Details of the library character open on the canvas (when no part is selected). */
function CharacterDetails({ characterId }: { characterId: CharacterId }) {
  const character = useDocument((d) => d.characters[characterId]);
  const uses = useDocument((d) => instancesOf(d, characterId).length);
  if (!character) return null;
  return (
    <Section title="Character">
      <CommitTextField
        label="Name"
        value={character.name}
        onCommit={(name) => {
          renameCharacter(characterId, name);
        }}
      />
      <CommitTextField
        label="Description"
        value={character.description}
        placeholder="Who they are, how they look and move"
        onCommit={(description) => {
          updateCharacterDetails(characterId, { description });
        }}
      />
      <CommitTextField
        label="Tags"
        value={character.tags.join(", ")}
        placeholder="hero, kid, villain"
        onCommit={(text) => {
          updateCharacterDetails(characterId, {
            tags: text
              .split(",")
              .map((t) => t.trim())
              .filter(Boolean)
              .slice(0, 50),
          });
        }}
      />
      <dl className="inspector-facts">
        <dt>Parts</dt>
        <dd className="tabular">{Object.keys(character.nodes).length}</dd>
        <dt>Placed</dt>
        <dd className="tabular">{uses === 0 ? "not yet" : uses === 1 ? "once" : `${String(uses)} times`}</dd>
      </dl>
      <p className="inspector-note">
        Draw parts with the tools, or paste them here. The cross on the canvas is the character&apos;s anchor:
        the point placed in scenes.
      </p>
      <Button size="sm" variant="primary" icon={Check} onClick={finishCharacterEditing}>
        Done editing
      </Button>
    </Section>
  );
}

/** Stroke and fill for new pen and pencil drawings, shown while those tools are active. */
function DrawStyleSection() {
  const tool = useTool((s) => s.tool);
  const style = useDrawStyle();
  if (tool !== "pen" && tool !== "pencil") return null;
  return (
    <Section title={tool === "pen" ? "Pen" : "Pencil"}>
      <ColorField
        label="Stroke colour"
        alpha
        value={style.strokeColor}
        onCommit={(strokeColor) => {
          style.set({ strokeColor });
        }}
      />
      <NumberField
        label="Stroke width"
        value={style.strokeWidth}
        min={0.5}
        max={200}
        precision={1}
        onCommit={(strokeWidth) => {
          style.set({ strokeWidth });
        }}
      />
      {tool === "pen" && (
        <div className="inspector-paint">
          <label className="inspector-check">
            <input
              type="checkbox"
              checked={style.fillColor !== null}
              onChange={(e) => {
                style.set({ fillColor: e.target.checked ? DEFAULT_FILL : null });
              }}
            />
            Fill closed shapes
          </label>
          {style.fillColor !== null && (
            <ColorField
              label="Fill colour"
              alpha
              value={style.fillColor}
              onCommit={(fillColor) => {
                style.set({ fillColor });
              }}
            />
          )}
        </div>
      )}
      <p className="inspector-note">
        {tool === "pen"
          ? "Click to place corners, drag to curve. Click the first point to close; Enter finishes."
          : "Drag to draw. The stroke is smoothed when you let go."}
      </p>
    </Section>
  );
}

const WEIGHTS = [
  [300, "Light"],
  [400, "Regular"],
  [500, "Medium"],
  [600, "Semibold"],
  [700, "Bold"],
  [800, "Extra bold"],
] as const;

function TextSection({ sceneId, node }: { sceneId: SpaceId; node: ObjectNode }) {
  if (node.type !== "text") return null;
  const props = (change: PayloadOf<"node.setProps">["props"]) => {
    setObjectProps(sceneId, node.id, change);
  };
  const locked = node.locked;
  return (
    <Section title="Text">
      <Button
        size="sm"
        icon={Pencil}
        disabled={locked}
        onClick={() => {
          activeCanvas()?.editText(node.id);
        }}
      >
        Edit text on canvas
      </Button>
      <div className="inspector-grid">
        <NumberField
          label="Size"
          value={node.fontSize}
          min={1}
          max={2000}
          suffix="px"
          disabled={locked}
          onCommit={(fontSize) => {
            props({ fontSize });
          }}
        />
        <label className="tx-number">
          <span className="tx-number-label">Weight</span>
          <select
            className="tx-input"
            value={node.fontWeight}
            disabled={locked}
            onChange={(e) => {
              props({ fontWeight: Number(e.target.value) });
            }}
          >
            {WEIGHTS.map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <NumberField
          label="Line height"
          value={node.lineHeight}
          min={0.5}
          max={4}
          step={0.1}
          precision={2}
          disabled={locked}
          onCommit={(lineHeight) => {
            props({ lineHeight });
          }}
        />
        <NumberField
          label="Wrap width"
          value={node.maxWidth ?? 0}
          min={0}
          suffix="px"
          disabled={locked}
          onCommit={(w) => {
            props({ maxWidth: w >= 1 ? w : null });
          }}
        />
      </div>
      <div className="inspector-segmented" role="radiogroup" aria-label="Alignment">
        {(
          [
            ["left", AlignLeft, "Align left"],
            ["center", AlignCenter, "Align centre"],
            ["right", AlignRight, "Align right"],
          ] as const
        ).map(([value, Icon, label]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={node.align === value}
            aria-label={label}
            title={label}
            disabled={locked}
            className={node.align === value ? "is-active" : undefined}
            onClick={() => {
              props({ align: value });
            }}
          >
            <Icon className="tx-icon" aria-hidden />
          </button>
        ))}
      </div>
      <PaintField
        label="Colour"
        paint={node.fill}
        disabled={locked}
        fallback={DEFAULT_STROKE}
        onChange={(fill) => {
          props({ fill });
        }}
      />
    </Section>
  );
}

function ArrangeSection({ count, toPage = true }: { count: number; toPage?: boolean }) {
  const align: [AlignEdge, LucideIcon, string][] = [
    ["left", AlignStartVertical, "Align left"],
    ["centerX", AlignCenterVertical, "Align centres horizontally"],
    ["right", AlignEndVertical, "Align right"],
    ["top", AlignStartHorizontal, "Align top"],
    ["centerY", AlignCenterHorizontal, "Align centres vertically"],
    ["bottom", AlignEndHorizontal, "Align bottom"],
  ];
  return (
    <Section title="Arrange">
      <div className="inspector-icon-row" role="group" aria-label={count === 1 ? "Align to page" : "Align"}>
        {align.map(([edge, Icon, label]) => (
          <IconButton
            key={edge}
            size="sm"
            icon={Icon}
            label={count === 1 ? `${label} (to page)` : label}
            disabled={count === 1 && !toPage}
            onClick={() => {
              alignSelection(edge);
            }}
          />
        ))}
      </div>
      <div className="inspector-icon-row" role="group" aria-label="Stacking order">
        <IconButton
          size="sm"
          icon={BringToFront}
          label="Bring to front"
          shortcut="Mod+Shift+]"
          onClick={() => {
            arrangeSelection("front");
          }}
        />
        <IconButton
          size="sm"
          icon={ArrowUp}
          label="Bring forward"
          shortcut="Mod+]"
          onClick={() => {
            arrangeSelection("forward");
          }}
        />
        <IconButton
          size="sm"
          icon={ArrowDown}
          label="Send backward"
          shortcut="Mod+["
          onClick={() => {
            arrangeSelection("backward");
          }}
        />
        <IconButton
          size="sm"
          icon={SendToBack}
          label="Send to back"
          shortcut="Mod+Shift+["
          onClick={() => {
            arrangeSelection("back");
          }}
        />
      </div>
    </Section>
  );
}

const TYPE_LABEL: Record<SceneNode["type"], string> = {
  group: "Group",
  rect: "Rectangle",
  ellipse: "Ellipse",
  polygon: "Shape",
  path: "Path",
  text: "Text",
  image: "Image",
  svg: "SVG drawing",
  character: "Character",
};

function ObjectInspector({ sceneId, node }: { sceneId: SpaceId; node: SceneNode }) {
  return (
    <>
      <Section title={TYPE_LABEL[node.type]}>
        <CommitTextField
          label="Name"
          value={node.name}
          onCommit={(name) => {
            updateObject(sceneId, node.id, { name });
          }}
        />
        {node.locked && <p className="inspector-note">Locked. Unlock it in the layers panel to edit.</p>}
        {node.type === "group" && (
          <p className="inspector-note">
            Double-click the group on the canvas (or press Enter) to edit what is inside.
          </p>
        )}
      </Section>
      <PlacedCharacterSection node={node} />
      {!isCharacterId(sceneId) && <PlacedAnimationSection sceneId={sceneId} node={node} />}
      {isCharacterId(sceneId) && <PartBoneField characterId={sceneId} nodeId={node.id} />}
      <TransformSection sceneId={sceneId} node={node} />
      <AppearanceSection sceneId={sceneId} node={node} />
      <ShapeActionsSection node={node} />
      <TextSection sceneId={sceneId} node={node} />
      {!node.locked && <ArrangeSection count={1} toPage={!isCharacterId(sceneId)} />}
      {!node.locked && node.type !== "character" && !isCharacterId(sceneId) && (
        <Section title="Reuse">
          <p className="inspector-note">
            Turn this into a library character you can place in any scene. Select several parts first to build
            it from all of them.
          </p>
          <Button size="sm" icon={PersonStanding} onClick={makeCharacterFromSelection}>
            Make character
          </Button>
        </Section>
      )}
    </>
  );
}

function SelectionInspector({
  count,
  groupable,
  inScene,
}: {
  count: number;
  groupable: boolean;
  inScene: boolean;
}) {
  return (
    <>
      <Section title="Selection">
        <p className="inspector-note">{count} objects selected.</p>
        <div className="inspector-actions">
          <Button size="sm" icon={Group} disabled={!groupable} onClick={groupSelection}>
            Group
          </Button>
          <Button size="sm" icon={Copy} onClick={duplicateSelection}>
            Duplicate
          </Button>
          {inScene && (
            <Button
              size="sm"
              icon={PersonStanding}
              disabled={!canMakeCharacter()}
              onClick={makeCharacterFromSelection}
            >
              Make character
            </Button>
          )}
        </div>
      </Section>
      <ArrangeSection count={count} />
    </>
  );
}

/**
 * Properties of the selection; with nothing selected, the drawing tool's settings and the scene and
 * project (or the character being edited).
 */
export function Inspector() {
  const sceneId = useStudio((s) => s.activeSceneId);
  const spaceId = useStudio(spaceIdOf);
  const characterId = useStudio((s) => s.editingCharacterId);
  const selected = useStudio((s) => s.selectedNodeIds);
  const only = selected.length === 1 ? selected[0] : undefined;
  const node = useDocument((d) => (spaceId && only ? spaceOf(d, spaceId)?.nodes[only] : undefined));
  const groupable = useDocument((d) => {
    const space = spaceId ? spaceOf(d, spaceId) : undefined;
    return space ? canGroup(space, selected) : false;
  });
  const mode = useRig((s) => s.mode);
  const boneKey = useRig((s) => s.selectedBone);
  const clipId = useRig((s) => (characterId ? s.clipOf[characterId] : undefined));
  const hasClip = useDocument((d) =>
    characterId && clipId ? d.characters[characterId]?.clips[clipId] !== undefined : false,
  );
  const audioScene = useAudioSelection((s) => s.sceneId);
  const audioIds = useAudioSelection((s) => s.clipIds);
  // Joined to a string so the selector's result is stable between renders.
  const liveAudio = useDocument((d) => {
    const scene = audioScene ? d.scenes[audioScene] : undefined;
    return scene ? audioIds.filter((id) => findAudioClip(scene, id)).join(" ") : "";
  });
  if (!sceneId || !spaceId) return null;
  if (!characterId && selected.length === 0 && audioScene === sceneId && liveAudio) {
    return <AudioInspector sceneId={sceneId} clipIds={liveAudio.split(" ") as AudioClipId[]} />;
  }
  const bone = boneKey ? parseBoneKey(boneKey) : null;
  // Bones take over the inspector while one is selected.
  if (characterId && bone && !bone.nodeId) {
    return (
      <div className="inspector">
        {mode === "rig" ? (
          <BoneInspector characterId={characterId} boneId={bone.boneId} />
        ) : mode === "animate" && hasClip ? (
          <BonePoseInspector target={{ boneId: bone.boneId }} />
        ) : null}
      </div>
    );
  }
  if (!characterId && bone?.nodeId && only === bone.nodeId) {
    return (
      <div className="inspector">
        <BonePoseInspector target={{ nodeId: bone.nodeId, boneId: bone.boneId }} />
      </div>
    );
  }
  return (
    <div className="inspector">
      {node ? (
        <ObjectInspector sceneId={spaceId} node={node} />
      ) : selected.length > 1 ? (
        <SelectionInspector count={selected.length} groupable={groupable} inScene={characterId === null} />
      ) : (
        <>
          <DrawStyleSection />
          {characterId ? (
            <>
              {mode === "rig" && <SkeletonSection characterId={characterId} />}
              {mode === "animate" && clipId && hasClip && (
                <ClipSection characterId={characterId} clipId={clipId} />
              )}
              {mode === "animate" && !hasClip && (
                <Section title="Animate">
                  <p className="inspector-note">
                    Pick a clip in the bar above the canvas, or make a new one: blank, or a ready-made walk,
                    run, jump, sit, wave, talk and more. Bones need jobs (set in Bones mode) for ready-made
                    motions.
                  </p>
                </Section>
              )}
              {mode !== "animate" && <CharacterDetails characterId={characterId} />}
            </>
          ) : (
            <>
              <SceneInspector sceneId={sceneId} />
              <ProjectSummary />
            </>
          )}
        </>
      )}
    </div>
  );
}
