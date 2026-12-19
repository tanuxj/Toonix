/**
 * The scene's audio in the timeline, under the animation rows: one row per audio track (name, kind,
 * mute and solo) with its clips drawn as waveforms. Drag a clip to move it (onto another track too),
 * drag its ends to trim, drag the small corner handles to fade; right-click for split, duplicate,
 * fades and delete. Sounds dragged from Assets or dropped from the computer land where they are let go.
 */
import {
  AUDIO_ROLES,
  MIN_CLIP_SECONDS,
  clipEndFrame,
  clipLengthFrames,
  clipSeconds,
  findAudioClip,
  type AudioClip,
  type AudioClipId,
  type AudioRole,
  type AudioTrack,
  type AudioTrackId,
  type SceneId,
} from "@toonix/core";
import {
  AudioLines,
  MessageSquare,
  Mic,
  MoreHorizontal,
  Music,
  Plus,
  Wind,
  Zap,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { formatTimecode } from "../../app/time";
import { useAssetFiles } from "../../stores/assets";
import { requireEditor, useDocument } from "../../stores/session";
import { IconButton } from "../../ui/Button";
import { ask, openMenu, toast, type MenuItem } from "../../ui/overlays";
import { registerTimelineDrop } from "../assets/assetDrag";
import {
  addAudioClips,
  deleteAudio,
  duplicateAudio,
  setFades,
  splitAudioAt,
  updateTrack,
  useAudioSelection,
} from "./audioActions";
import { AudioWaveform } from "./AudioWaveform";
import "./audio.css";

export const AUDIO_HEADER_HEIGHT = 28;
export const AUDIO_ROW_HEIGHT = 48;
/** How close (in pixels) a dragged clip edge snaps to the playhead or another clip's edge. */
const SNAP_PX = 6;

export const ROLE_ICONS: Record<AudioRole, LucideIcon> = {
  dialogue: MessageSquare,
  voiceover: Mic,
  music: Music,
  sfx: Zap,
  ambient: Wind,
};

/** Row heights the audio section adds to the timeline grid. */
export function audioRowHeights(trackCount: number): number[] {
  return [AUDIO_HEADER_HEIGHT, ...Array.from({ length: trackCount }, () => AUDIO_ROW_HEIGHT)];
}

export interface AudioLanesProps {
  sceneId: SceneId;
  frame: number;
  duration: number;
  ppf: number;
  xOf: (frame: number) => number;
  frameAt: (clientX: number) => number;
  setFrame: (frame: number) => void;
}

type Gesture =
  | { kind: "move"; ids: AudioClipId[]; x0: number; moved: boolean; additive: boolean }
  | { kind: "start" | "end" | "fadeIn" | "fadeOut"; ids: [AudioClipId]; x0: number; moved: boolean };

/** A drag in progress, previewed before it is committed as one undo step. */
interface Preview {
  kind: Gesture["kind"];
  ids: AudioClipId[];
  dFrames: number;
  dSec: number;
  trackId: AudioTrackId | null;
}

function capture(e: ReactPointerEvent): void {
  try {
    e.currentTarget.setPointerCapture(e.pointerId);
  } catch {
    /* synthetic events have no active pointer */
  }
}

/** A clip as the drag would leave it. */
function previewed(clip: AudioClip, p: Preview | null, fps: number, fileSec: number | null): AudioClip {
  if (!p || !p.ids.includes(clip.id)) return clip;
  const length = clipSeconds(clip);
  switch (p.kind) {
    case "move":
      return { ...clip, startFrame: Math.max(0, clip.startFrame + p.dFrames) };
    case "start": {
      const d = Math.max(-clip.startFrame, Math.max(-clip.inSec * fps, p.dFrames));
      const inSec = Math.min(clip.outSec - MIN_CLIP_SECONDS, clip.inSec + d / fps);
      return { ...clip, startFrame: clip.startFrame + Math.round((inSec - clip.inSec) * fps), inSec };
    }
    case "end": {
      const max = fileSec ?? Infinity;
      const outSec = Math.min(max, Math.max(clip.inSec + MIN_CLIP_SECONDS, clip.outSec + p.dFrames / fps));
      return { ...clip, outSec };
    }
    case "fadeIn":
      return { ...clip, fadeInSec: Math.min(length - clip.fadeOutSec, Math.max(0, clip.fadeInSec + p.dSec)) };
    case "fadeOut":
      return {
        ...clip,
        fadeOutSec: Math.min(length - clip.fadeInSec, Math.max(0, clip.fadeOutSec - p.dSec)),
      };
  }
}

export function AudioLanes(props: AudioLanesProps) {
  const { sceneId, frame, duration, ppf, xOf } = props;
  const tracks = useDocument((d) => d.scenes[sceneId]?.audioTracks);
  const order = useDocument((d) => d.scenes[sceneId]?.audioTrackOrder);
  const assets = useDocument((d) => d.assets);
  const fps = useDocument((d) => d.settings.fps);
  const missing = useAssetFiles((s) => s.missing);
  const selection = useAudioSelection((s) => (s.sceneId === sceneId ? s.clipIds : null));
  const [preview, setPreview] = useState<Preview | null>(null);
  const [renaming, setRenaming] = useState<AudioTrackId | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });

  // Sounds dragged from Assets (or dropped from the computer) land under the pointer.
  useEffect(
    () =>
      registerTimelineDrop((x, y) => {
        const el = document.elementFromPoint(x, y);
        if (!el?.closest("[aria-label='Tracks']")) return null;
        const lane = el.closest<HTMLElement>("[data-audio-track]");
        return {
          sceneId: latest.current.sceneId,
          frame: latest.current.frameAt(x),
          trackId: (lane?.dataset.audioTrack as AudioTrackId | undefined) ?? null,
        };
      }),
    [],
  );

  if (!tracks || !order) return null;
  const selected = new Set(selection ?? []);
  const doc = () => requireEditor().document;

  const select = (ids: AudioClipId[]) => {
    useAudioSelection.getState().select(sceneId, ids);
  };

  /** Snaps a frame to the playhead or another clip's edge when close. */
  const snap = (f: number, skip: Set<AudioClipId>): number => {
    const reach = SNAP_PX / Math.max(ppf, 1e-6);
    const edges = [frame, 0];
    for (const t of Object.values(tracks))
      for (const c of Object.values(t.clips)) {
        if (skip.has(c.id)) continue;
        edges.push(c.startFrame, clipEndFrame(c, fps));
      }
    let best = f;
    let gap = reach;
    for (const e of edges) {
      const d = Math.abs(e - f);
      if (d <= gap) {
        best = e;
        gap = d;
      }
    }
    return best;
  };

  const onClipDown = (e: ReactPointerEvent<HTMLElement>, clip: AudioClip) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.focus();
    const handle = (e.target as HTMLElement).dataset.handle as Gesture["kind"] | undefined;
    capture(e);
    if (handle && handle !== "move") {
      gesture.current = { kind: handle, ids: [clip.id], x0: e.clientX, moved: false };
      select([clip.id]);
      return;
    }
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const ids = selected.has(clip.id) ? [...selected] : additive ? [...selected, clip.id] : [clip.id];
    if (!selected.has(clip.id)) select(ids);
    gesture.current = { kind: "move", ids, x0: e.clientX, moved: false, additive };
  };

  const onClipMove = (e: ReactPointerEvent<HTMLElement>, clip: AudioClip) => {
    const g = gesture.current;
    if (!g) return;
    const dx = e.clientX - g.x0;
    if (!g.moved && Math.abs(dx) < 3) return;
    g.moved = true;
    const raw = Math.round(dx / Math.max(ppf, 1e-6));
    let dFrames = raw;
    if (g.kind === "move") {
      // Either edge may snap; the nearer snap wins.
      const end = clipEndFrame(clip, fps);
      const byStart = snap(clip.startFrame + raw, new Set(g.ids)) - clip.startFrame;
      const byEnd = snap(end + raw, new Set(g.ids)) - end;
      const startGap = byStart !== raw ? Math.abs(byStart - raw) : Infinity;
      const endGap = byEnd !== raw ? Math.abs(byEnd - raw) : Infinity;
      if (startGap !== Infinity || endGap !== Infinity) dFrames = startGap <= endGap ? byStart : byEnd;
    } else if (g.kind === "start") {
      dFrames = snap(clip.startFrame + dFrames, new Set(g.ids)) - clip.startFrame;
    } else if (g.kind === "end") {
      const end = clipEndFrame(clip, fps);
      dFrames = snap(end + dFrames, new Set(g.ids)) - end;
    }
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-audio-track]");
    setPreview({
      kind: g.kind,
      ids: g.ids,
      dFrames,
      dSec: dx / Math.max(ppf, 1e-6) / fps,
      trackId:
        g.kind === "move" && g.ids.length === 1
          ? ((over?.dataset.audioTrack as AudioTrackId | undefined) ?? null)
          : null,
    });
  };

  const onClipUp = (clip: AudioClip) => {
    const g = gesture.current;
    gesture.current = null;
    const p = preview;
    setPreview(null);
    if (!g) return;
    if (!g.moved) {
      if (g.kind === "move" && !g.additive) select([clip.id]);
      return;
    }
    if (!p) return;
    const d = doc();
    const scene = d.scenes[sceneId];
    if (!scene) return;
    const editor = requireEditor();
    const label = {
      move: "Move audio",
      start: "Trim audio",
      end: "Trim audio",
      fadeIn: "Fade in",
      fadeOut: "Fade out",
    }[g.kind];
    const result = editor.transaction(label, (tx) => {
      for (const id of p.ids) {
        const found = findAudioClip(scene, id);
        if (!found) continue;
        const next = previewed(found.clip, p, fps, d.assets[found.clip.assetId]?.durationSec ?? null);
        tx.execute("audio.updateClip", {
          sceneId,
          clipId: id,
          startFrame: next.startFrame,
          inSec: next.inSec,
          outSec: next.outSec,
          fadeInSec: next.fadeInSec,
          fadeOutSec: next.fadeOutSec,
          ...(p.trackId && p.trackId !== found.track.id ? { trackId: p.trackId } : {}),
        });
      }
    });
    if (!result.ok) toast("error", "Could not change the clip", result.error.message);
  };

  const clipMenu = (x: number, y: number, clip: AudioClip) => {
    const ids = selected.has(clip.id) ? [...selected] : [clip.id];
    if (!selected.has(clip.id)) select(ids);
    const others = order.filter((id) => tracks[id] && !tracks[id].clips[clip.id]);
    const items: MenuItem[] = [
      {
        label: "Split at playhead",
        shortcut: "S",
        onSelect: () => {
          splitAudioAt(sceneId, ids, frame);
        },
      },
      {
        label: "Duplicate",
        shortcut: "Mod+D",
        onSelect: () => {
          duplicateAudio(sceneId, ids);
        },
      },
      { kind: "separator" },
      {
        label: "Fade in ½ second",
        onSelect: () => {
          setFades(sceneId, ids, { fadeInSec: 0.5 });
        },
      },
      {
        label: "Fade out ½ second",
        onSelect: () => {
          setFades(sceneId, ids, { fadeOutSec: 0.5 });
        },
      },
      {
        label: "Remove fades",
        onSelect: () => {
          setFades(sceneId, ids, { fadeInSec: 0, fadeOutSec: 0 });
        },
      },
    ];
    if (ids.length === 1 && others.length > 0) {
      items.push({ kind: "separator" });
      for (const id of others) {
        const t = tracks[id];
        if (!t) continue;
        items.push({
          label: `Move to ${t.name}`,
          onSelect: () => {
            const r = requireEditor().execute("audio.updateClip", { sceneId, clipId: clip.id, trackId: id });
            if (!r.ok) toast("error", "Could not move the clip", r.error.message);
          },
        });
      }
    }
    items.push(
      { kind: "separator" },
      {
        label: "Delete",
        shortcut: "Delete",
        danger: true,
        onSelect: () => {
          deleteAudio(sceneId, ids);
        },
      },
    );
    openMenu({ x, y, items });
  };

  const onClipKey = (e: KeyboardEvent<HTMLElement>, clip: AudioClip) => {
    const ids = selected.has(clip.id) ? [...selected] : [clip.id];
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === "Delete" || e.key === "Backspace") deleteAudio(sceneId, ids);
    else if (mod && e.key.toLowerCase() === "d") duplicateAudio(sceneId, ids);
    else if (!mod && e.key.toLowerCase() === "s") splitAudioAt(sceneId, ids, frame);
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const step = (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? fps : 1);
      const scene = doc().scenes[sceneId];
      const result = requireEditor().transaction("Nudge audio", (tx) => {
        for (const id of ids) {
          const found = scene ? findAudioClip(scene, id) : null;
          if (found)
            tx.execute("audio.updateClip", {
              sceneId,
              clipId: id,
              startFrame: Math.max(0, found.clip.startFrame + step),
            });
        }
      });
      if (!result.ok) toast("error", "Could not move the clip", result.error.message);
    } else if (e.key === "Escape") useAudioSelection.getState().clear();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const addTrackMenu = (anchor: DOMRect) => {
    openMenu({
      x: 0,
      y: 0,
      anchor,
      items: AUDIO_ROLES.map((r) => ({
        label: `${r.label} track`,
        onSelect: () => {
          const result = requireEditor().execute("audio.addTrack", { sceneId, role: r.role });
          if (!result.ok) toast("error", "Could not add the track", result.error.message);
        },
      })),
    });
  };

  const trackMenu = (anchor: DOMRect | { x: number; y: number }, track: AudioTrack) => {
    const index = order.indexOf(track.id);
    const move = (toIndex: number) => {
      const r = requireEditor().execute("audio.reorderTrack", { sceneId, trackId: track.id, toIndex });
      if (!r.ok) toast("error", "Could not move the track", r.error.message);
    };
    openMenu({
      ...("width" in anchor ? { x: 0, y: 0, anchor } : anchor),
      items: [
        {
          label: "Rename",
          shortcut: "F2",
          onSelect: () => {
            setRenaming(track.id);
          },
        },
        { kind: "separator" },
        ...AUDIO_ROLES.map((r) => ({
          label: r.label,
          checked: track.role === r.role,
          onSelect: () => {
            updateTrack(sceneId, track.id, { role: r.role });
          },
        })),
        { kind: "separator" },
        {
          label: "Move up",
          disabled: index <= 0,
          onSelect: () => {
            move(index - 1);
          },
        },
        {
          label: "Move down",
          disabled: index >= order.length - 1,
          onSelect: () => {
            move(index + 1);
          },
        },
        { kind: "separator" },
        {
          label: "Delete track…",
          danger: true,
          onSelect: () => {
            void deleteTrack(track);
          },
        },
      ],
    });
  };

  const deleteTrack = async (track: AudioTrack) => {
    const count = Object.keys(track.clips).length;
    if (count > 0) {
      const answer = await ask({
        title: `Delete ${track.name}?`,
        message: `Its ${count === 1 ? "clip" : `${String(count)} clips`} will be removed from the timeline. The audio files stay in the project, and Undo brings the track back.`,
        buttons: [
          { id: "cancel", label: "Cancel" },
          { id: "delete", label: "Delete track", variant: "danger" },
        ],
        cancelId: "cancel",
      });
      if (answer !== "delete") return;
    }
    const r = requireEditor().execute("audio.deleteTrack", { sceneId, trackId: track.id });
    if (!r.ok) toast("error", "Could not delete the track", r.error.message);
  };

  const laneDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("[data-audio-clip]")) return;
    useAudioSelection.getState().clear();
    props.setFrame(props.frameAt(e.clientX));
  };

  const laneMenu = (e: React.MouseEvent<HTMLElement>, trackId: AudioTrackId | null) => {
    if ((e.target as HTMLElement).closest("[data-audio-clip]")) return;
    e.preventDefault();
    const at = props.frameAt(e.clientX);
    const sounds = Object.values(assets).filter((a) => a.kind === "audio" && !missing.has(a.file));
    openMenu({
      x: e.clientX,
      y: e.clientY,
      items:
        sounds.length === 0
          ? [{ label: "Import audio in the Assets tab first", disabled: true, onSelect: () => undefined }]
          : sounds.slice(0, 20).map((a) => ({
              label: `Add ${a.name} here`,
              onSelect: () => {
                addAudioClips(sceneId, [a.id], at, trackId ?? undefined);
              },
            })),
    });
  };

  const header = [
    <div key="audio-h" className="tl-head tl-head--audio-section">
      <AudioLines className="tx-icon tl-row-icon" aria-hidden />
      <span className="tl-prop-label">Audio</span>
      <IconButton
        size="sm"
        icon={Plus}
        label="Add audio track"
        onClick={(e) => {
          addTrackMenu(e.currentTarget.getBoundingClientRect());
        }}
      />
    </div>,
    <div
      key="audio-l"
      className="tl-lane tl-lane--audio-section"
      data-audio-drop=""
      onPointerDown={laneDown}
      onContextMenu={(e) => {
        laneMenu(e, null);
      }}
    >
      <div className="tl-lane-end" style={{ left: xOf(duration) }} />
      {order.length === 0 && (
        <span className="tl-audio-hint">
          Drag sounds here from Assets, or drop audio files from your computer
        </span>
      )}
    </div>,
  ];

  const rows = order.flatMap((trackId) => {
    const track = tracks[trackId];
    if (!track) return [];
    const Icon = ROLE_ICONS[track.role];
    const role = AUDIO_ROLES.find((r) => r.role === track.role)?.label ?? track.role;
    const dropTarget = preview?.kind === "move" && preview.trackId === track.id;
    return [
      <div
        key={`ah-${trackId}`}
        className={`tl-head tl-head--audio${track.muted ? " is-muted" : ""}`}
        data-audio-track={trackId}
        onContextMenu={(e) => {
          e.preventDefault();
          trackMenu({ x: e.clientX, y: e.clientY }, track);
        }}
      >
        <Icon className="tx-icon tl-row-icon" aria-label={role} />
        {renaming === trackId ? (
          <input
            className="tx-input tl-audio-rename"
            aria-label="Track name"
            defaultValue={track.name}
            maxLength={120}
            autoFocus
            onFocus={(e) => {
              e.currentTarget.select();
            }}
            onBlur={(e) => {
              const name = e.currentTarget.value.trim();
              if (name && name !== track.name) updateTrack(sceneId, trackId, { name });
              setRenaming(null);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                e.currentTarget.value = track.name;
                e.currentTarget.blur();
              }
            }}
          />
        ) : (
          <span
            className="tl-audio-track-name"
            title={`${track.name} · ${role}${track.volume !== 1 ? ` · ${String(Math.round(track.volume * 100))}%` : ""}`}
            onDoubleClick={() => {
              setRenaming(trackId);
            }}
          >
            {track.name}
          </span>
        )}
        <button
          type="button"
          className={`tl-audio-toggle${track.muted ? " is-on is-mute" : ""}`}
          aria-pressed={track.muted}
          aria-label={`Mute ${track.name}`}
          title="Mute"
          onClick={() => {
            updateTrack(sceneId, trackId, { muted: !track.muted });
          }}
        >
          M
        </button>
        <button
          type="button"
          className={`tl-audio-toggle${track.solo ? " is-on is-solo" : ""}`}
          aria-pressed={track.solo}
          aria-label={`Solo ${track.name}`}
          title="Solo: hear only soloed tracks"
          onClick={() => {
            updateTrack(sceneId, trackId, { solo: !track.solo });
          }}
        >
          S
        </button>
        <IconButton
          size="sm"
          icon={MoreHorizontal}
          label={`${track.name} track options`}
          onClick={(e) => {
            trackMenu(e.currentTarget.getBoundingClientRect(), track);
          }}
        />
      </div>,
      <div
        key={`al-${trackId}`}
        className={`tl-lane tl-lane--audio${track.muted ? " is-muted" : ""}${dropTarget ? " is-drop" : ""}`}
        data-audio-track={trackId}
        onPointerDown={laneDown}
        onContextMenu={(e) => {
          laneMenu(e, trackId);
        }}
      >
        <div className="tl-lane-end" style={{ left: xOf(duration) }} />
        {Object.values(track.clips).map((original) => {
          const asset = assets[original.assetId];
          const clip = previewed(original, preview, fps, asset?.durationSec ?? null);
          const lengthFrames = clipLengthFrames(clip, fps);
          const width = Math.max(4, lengthFrames * ppf);
          const name = asset?.name ?? "Missing file";
          const lost = !asset || missing.has(asset.file);
          const isSelected = selected.has(clip.id);
          const fadeIn = clip.fadeInSec * fps * ppf;
          const fadeOut = clip.fadeOutSec * fps * ppf;
          return (
            <div
              key={clip.id}
              className={`tl-audio-clip tl-audio-clip--${track.role}${isSelected ? " is-selected" : ""}${lost ? " is-missing" : ""}`}
              data-audio-clip={clip.id}
              role="button"
              tabIndex={0}
              aria-pressed={isSelected}
              aria-label={`${name}: ${clipSeconds(clip).toFixed(1)} s from ${formatTimecode(clip.startFrame, fps)}`}
              style={{ left: xOf(clip.startFrame), width }}
              onPointerDown={(e) => {
                onClipDown(e, original);
              }}
              onPointerMove={(e) => {
                onClipMove(e, original);
              }}
              onPointerUp={() => {
                onClipUp(original);
              }}
              onPointerCancel={() => {
                gesture.current = null;
                setPreview(null);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                clipMenu(e.clientX, e.clientY, original);
              }}
              onKeyDown={(e) => {
                onClipKey(e, original);
              }}
            >
              {asset && !lost && (
                <AudioWaveform
                  file={asset.file}
                  inSec={clip.inSec}
                  outSec={clip.outSec}
                  width={width}
                  height={AUDIO_ROW_HEIGHT - 8}
                  gain={clip.gain * track.volume}
                />
              )}
              <svg
                className="tl-audio-fades"
                width={width}
                height="100%"
                preserveAspectRatio="none"
                aria-hidden
              >
                {fadeIn > 0 && <polygon points={`0,0 ${String(fadeIn)},0 0,40`} />}
                {fadeOut > 0 && (
                  <polygon points={`${String(width)},0 ${String(width - fadeOut)},0 ${String(width)},40`} />
                )}
              </svg>
              <span className="tl-audio-name">{lost ? `${name} (missing)` : name}</span>
              <span className="tl-audio-trim is-start" data-handle="start" title="Drag to trim the start" />
              <span className="tl-audio-trim is-end" data-handle="end" title="Drag to trim the end" />
              <span
                className="tl-audio-fade is-in"
                data-handle="fadeIn"
                title="Drag to fade in"
                style={{ left: Math.min(width - 8, fadeIn) }}
              />
              <span
                className="tl-audio-fade is-out"
                data-handle="fadeOut"
                title="Drag to fade out"
                style={{ left: Math.max(0, width - fadeOut - 8) }}
              />
            </div>
          );
        })}
      </div>,
    ];
  });

  return (
    <>
      {header}
      {rows}
    </>
  );
}
