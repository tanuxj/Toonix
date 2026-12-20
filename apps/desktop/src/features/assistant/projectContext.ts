/**
 * What the assistant knows about the open project. Claude gets a compact summary with each request
 * (scenes, characters, the script, what is on screen) and asks for details of one scene or character
 * through read-only tools. Everything here is derived from the document; nothing is sent that is not
 * in the project file, and file paths on disk are never included.
 */
import type {
  AnimationClip,
  Character,
  Paint,
  ProjectDocument,
  PropertyTrack,
  Scene,
  SceneNode,
} from "@toonix/core";

/** Largest summary sent with a message, in characters (about 10k tokens). */
export const SUMMARY_LIMIT = 40_000;
/** Largest scene or character detail returned by a tool, in characters. */
export const DETAIL_LIMIT = 60_000;

/** What the user is looking at. */
export interface ViewState {
  activeSceneId: string | null;
  editingCharacterId: string | null;
  selectedNodeIds: readonly string[];
  frame: number;
}

const round = (n: number) => Math.round(n * 100) / 100;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function paint(p: Paint): string {
  return p.kind === "solid" ? p.color : "none";
}

function capJson(value: unknown, limit: number): string {
  const text = JSON.stringify(value);
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}… (cut: too large to show whole)`;
}

/** A node with its own properties, rounded, without children lists (the tree gives those). */
function describeNode(node: SceneNode): Record<string, unknown> {
  const t = node.transform;
  const out: Record<string, unknown> = {
    id: node.id,
    type: node.type,
    name: node.name,
    x: round(t.x),
    y: round(t.y),
  };
  if (t.rotation !== 0) out.rotation = round(t.rotation);
  if (t.scaleX !== 1 || t.scaleY !== 1) out.scale = [round(t.scaleX), round(t.scaleY)];
  if (t.pivotX !== 0 || t.pivotY !== 0) out.pivot = [round(t.pivotX), round(t.pivotY)];
  if (node.opacity !== 1) out.opacity = round(node.opacity);
  if (!node.visible) out.hidden = true;
  if (node.locked) out.locked = true;
  switch (node.type) {
    case "rect":
      Object.assign(out, {
        width: round(node.width),
        height: round(node.height),
        fill: paint(node.fill),
        ...(node.cornerRadius ? { cornerRadius: round(node.cornerRadius) } : {}),
        ...(node.stroke.width > 0
          ? { stroke: `${paint(node.stroke.paint)} ${String(node.stroke.width)}` }
          : {}),
      });
      break;
    case "ellipse":
      Object.assign(out, {
        radiusX: round(node.radiusX),
        radiusY: round(node.radiusY),
        fill: paint(node.fill),
        ...(node.stroke.width > 0
          ? { stroke: `${paint(node.stroke.paint)} ${String(node.stroke.width)}` }
          : {}),
      });
      break;
    case "polygon":
      Object.assign(out, { points: node.points.length, closed: node.closed, fill: paint(node.fill) });
      break;
    case "path":
      Object.assign(out, { segments: node.segments.length, fill: paint(node.fill) });
      break;
    case "text":
      Object.assign(out, {
        text: clip(node.text, 200),
        fontSize: node.fontSize,
        fontFamily: node.fontFamily,
        fill: paint(node.fill),
      });
      break;
    case "image":
    case "svg":
      Object.assign(out, { assetId: node.assetId, width: round(node.width), height: round(node.height) });
      break;
    case "character":
      Object.assign(out, {
        characterId: node.characterId,
        clips: node.clips.map((p) => ({
          placementId: p.id,
          clipId: p.clipId,
          start: p.startFrame,
          frames: p.durationFrames,
        })),
      });
      break;
    case "group":
      break;
  }
  return out;
}

/** Nodes as a tree, children nested, bottom-to-top drawing order. */
function nodeTree(nodes: Record<string, SceneNode>, rootIds: readonly string[], depth = 0): unknown[] {
  return rootIds.flatMap((id) => {
    const node = nodes[id];
    if (!node) return [];
    const out = describeNode(node);
    if (node.type === "group") {
      out.children =
        depth < 12 ? nodeTree(nodes, node.children, depth + 1) : `${String(node.children.length)} more`;
    }
    return [out];
  });
}

function describeTrack(track: PropertyTrack): Record<string, unknown> {
  return {
    id: track.id,
    target: track.target,
    property: track.property,
    keys: track.keyframes.map((k) => [k.frame, round(k.value), k.easing.kind]),
  };
}

function describeClip(clipDef: AnimationClip): Record<string, unknown> {
  return {
    id: clipDef.id,
    name: clipDef.name,
    frames: clipDef.durationFrames,
    loop: clipDef.loop,
    tracks: Object.values(clipDef.tracks).map(describeTrack),
  };
}

function seconds(frames: number, fps: number): number {
  return round(frames / fps);
}

/** Everything about one scene: objects, keyframes, audio, camera. Returned by `get_scene_details`. */
export function sceneDetails(doc: ProjectDocument, scene: Scene): string {
  return capJson(
    {
      id: scene.id,
      name: scene.name,
      durationFrames: scene.durationFrames,
      seconds: seconds(scene.durationFrames, doc.settings.fps),
      background: paint(scene.background),
      camera: scene.camera,
      transitionIn: scene.transitionIn,
      notes: clip(scene.notes, 2000),
      objects: nodeTree(scene.nodes, scene.rootIds),
      keyframeTracks: Object.values(scene.tracks).map(describeTrack),
      audioTracks: scene.audioTrackOrder.flatMap((id) => {
        const track = scene.audioTracks[id];
        if (!track) return [];
        return [
          {
            id: track.id,
            name: track.name,
            role: track.role,
            volume: track.volume,
            ...(track.muted ? { muted: true } : {}),
            clips: Object.values(track.clips).map((c) => ({
              id: c.id,
              assetId: c.assetId,
              asset: doc.assets[c.assetId]?.name,
              startFrame: c.startFrame,
              seconds: round(c.outSec - c.inSec),
              ...(c.scriptBlockId ? { scriptBlockId: c.scriptBlockId } : {}),
            })),
          },
        ];
      }),
    },
    DETAIL_LIMIT,
  );
}

/** Everything about one library character: parts, bones, clips, voice. */
export function characterDetails(character: Character): string {
  return capJson(
    {
      id: character.id,
      name: character.name,
      description: clip(character.description, 2000),
      tags: character.tags,
      voice: character.voice ? { voiceId: character.voice.voiceId, name: character.voice.voiceName } : null,
      parts: nodeTree(character.nodes, character.rootIds),
      bones: Object.values(character.bones).map((b) => ({
        id: b.id,
        name: b.name,
        parentId: b.parentId,
        role: b.role,
        x: round(b.x),
        y: round(b.y),
        length: round(b.length),
        rotation: round(b.rotation),
        bound: b.boundNodeIds,
      })),
      clips: Object.values(character.clips).map(describeClip),
    },
    DETAIL_LIMIT,
  );
}

function countNodes(scene: Scene): number {
  return Object.keys(scene.nodes).length;
}

/**
 * The summary sent with each message: project settings, scene list, characters, assets, the script,
 * and the active scene in full when it fits. Kept under `SUMMARY_LIMIT` by dropping detail, never by
 * cutting JSON in half.
 */
export function projectSummary(doc: ProjectDocument, view: ViewState): string {
  const fps = doc.settings.fps;
  const scenes = doc.sceneOrder.flatMap((id, index) => {
    const scene = doc.scenes[id];
    if (!scene) return [];
    return [
      {
        n: index + 1,
        id: scene.id,
        name: scene.name,
        frames: scene.durationFrames,
        seconds: seconds(scene.durationFrames, fps),
        objects: countNodes(scene),
        keyframeTracks: Object.keys(scene.tracks).length,
        audioClips: Object.values(scene.audioTracks).reduce((n, t) => n + Object.keys(t.clips).length, 0),
      },
    ];
  });
  const characters = Object.values(doc.characters).map((c) => ({
    id: c.id,
    name: c.name,
    description: clip(c.description, 200),
    parts: Object.keys(c.nodes).length,
    bones: Object.keys(c.bones).length,
    clips: Object.values(c.clips).map((k) => ({
      id: k.id,
      name: k.name,
      frames: k.durationFrames,
      loop: k.loop,
    })),
    voice: c.voice ? c.voice.voiceName || c.voice.voiceId : null,
  }));
  const assets = Object.values(doc.assets).map((a) => ({
    id: a.id,
    kind: a.kind,
    name: a.name,
    ...(a.width && a.height ? { size: [a.width, a.height] } : {}),
    ...(a.durationSec ? { seconds: round(a.durationSec) } : {}),
  }));
  const script = doc.script.blocks.map((b) => ({
    id: b.id,
    kind: b.kind,
    ...(b.speaker ? { speaker: b.speaker } : {}),
    ...(b.characterId ? { characterId: b.characterId } : {}),
    ...(b.sceneId ? { sceneId: b.sceneId } : {}),
    ...(b.direction ? { direction: b.direction } : {}),
    text: clip(b.text, 300),
  }));

  const head = {
    project: {
      name: doc.meta.name,
      width: doc.settings.width,
      height: doc.settings.height,
      fps,
      backgroundColor: doc.settings.backgroundColor,
      narratorVoice: doc.narratorVoice ? doc.narratorVoice.voiceName || doc.narratorVoice.voiceId : null,
    },
    view: {
      activeSceneId: view.activeSceneId,
      editingCharacterId: view.editingCharacterId,
      selectedObjectIds: view.selectedNodeIds,
      playheadFrame: view.frame,
    },
    scenes,
    characters,
    ...(doc.storyPlan
      ? {
          storyPlan: {
            title: doc.storyPlan.title,
            cast: doc.storyPlan.cast.map((c) => ({ key: c.key, name: c.name, characterId: c.characterId })),
            scenes: doc.storyPlan.scenes.map((s) => ({
              key: s.key,
              title: s.title,
              seconds: s.durationSec,
              sceneId: s.sceneId,
            })),
          },
        }
      : {}),
    assets: assets.slice(0, 200),
    ...(assets.length > 200 ? { moreAssets: assets.length - 200 } : {}),
  };

  let text = `Project summary (JSON):\n${JSON.stringify(head)}`;
  const scriptText = JSON.stringify(script);
  text +=
    text.length + scriptText.length < SUMMARY_LIMIT * 0.7
      ? `\n\nScript blocks (JSON):\n${scriptText}`
      : `\n\nScript: ${String(script.length)} blocks, too long to include. The script source starts:\n${clip(doc.script.source, 4000)}`;

  const active = view.activeSceneId ? doc.scenes[view.activeSceneId as keyof typeof doc.scenes] : undefined;
  if (active) {
    const detail = sceneDetails(doc, active);
    text +=
      text.length + detail.length < SUMMARY_LIMIT
        ? `\n\nActive scene in full (JSON):\n${detail}`
        : `\n\nThe active scene is too large to include; call get_scene_details for it.`;
  }
  return text;
}
