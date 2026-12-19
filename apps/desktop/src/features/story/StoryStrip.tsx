/**
 * The whole story on one line: each scene as wide as it is long, transitions as a fade at a scene's
 * start, and the story playhead. Click or drag to move through the story; the Animation timeline,
 * preview and status bar follow.
 */
import { storyTimeline } from "@toonix/core";
import { Pause, Play } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { formatTimecode } from "../../app/time";
import { useDocument } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { IconButton } from "../../ui/Button";
import { seekStory, toggleStoryPlayback, useStoryView } from "./storyState";

export function StoryStrip() {
  const scenes = useDocument((d) => d.scenes);
  const order = useDocument((d) => d.sceneOrder);
  const timeline = useMemo(() => storyTimeline({ scenes, sceneOrder: order }), [scenes, order]);
  const fps = useDocument((d) => d.settings.fps);
  const playing = useStoryView((s) => s.playing);
  const playFrame = useStoryView((s) => s.playFrame);
  const activeSceneId = useStudio((s) => s.activeSceneId);
  const sceneFrame = useStudio((s) => s.frame);
  const track = useRef<HTMLDivElement>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const total = Math.max(1, timeline.totalFrames);
  const activeStart = timeline.scenes.find((s) => s.sceneId === activeSceneId)?.start ?? 0;
  const frame = playing ? playFrame : activeStart + sceneFrame;
  const pct = (f: number) => `${String((f / total) * 100)}%`;

  const seekAt = (clientX: number) => {
    const r = track.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return;
    seekStory(Math.floor(((clientX - r.left) / r.width) * total));
  };

  return (
    <section className="story-strip" aria-label="Story timeline">
      <div className="story-strip-bar">
        <IconButton
          icon={playing ? Pause : Play}
          label={playing ? "Pause story" : "Play story"}
          onClick={toggleStoryPlayback}
        />
        <span className="story-strip-time tabular" aria-live="off">
          {formatTimecode(Math.min(frame, total - 1), fps)}{" "}
          <span className="story-strip-total">/ {formatTimecode(total, fps)}</span>
        </span>
      </div>
      <div
        ref={track}
        className={`story-strip-track${scrubbing ? " is-scrubbing" : ""}`}
        role="slider"
        tabIndex={0}
        aria-label="Story playhead"
        aria-valuemin={0}
        aria-valuemax={total - 1}
        aria-valuenow={frame}
        aria-valuetext={formatTimecode(frame, fps)}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          setScrubbing(true);
          seekAt(e.clientX);
        }}
        onPointerMove={(e) => {
          if (scrubbing) seekAt(e.clientX);
        }}
        onPointerUp={() => {
          setScrubbing(false);
        }}
        onKeyDown={(e) => {
          const step = e.shiftKey ? fps : 1;
          if (e.key === "ArrowRight") seekStory(frame + step);
          else if (e.key === "ArrowLeft") seekStory(frame - step);
          else if (e.key === "Home") seekStory(0);
          else if (e.key === "End") seekStory(total - 1);
          else return;
          e.preventDefault();
        }}
      >
        {timeline.scenes.map((s, i) => {
          const scene = scenes[s.sceneId];
          const background = scene?.background.kind === "solid" ? scene.background.color : "#ffffff";
          return (
            <div
              key={s.sceneId}
              className={`story-strip-scene${s.sceneId === activeSceneId ? " is-active" : ""}`}
              style={{ left: pct(s.start), width: pct(s.durationFrames) }}
              title={`${String(i + 1)}. ${scene?.name ?? ""} · ${(s.durationFrames / fps).toFixed(1)}s`}
            >
              <span className="story-strip-swatch" style={{ background }} aria-hidden />
              {s.transition.kind !== "cut" && (
                <span
                  className={`story-strip-transition is-${s.transition.kind}`}
                  style={{ width: `${String((s.transition.durationFrames / s.durationFrames) * 100)}%` }}
                  aria-hidden
                />
              )}
              <span className="story-strip-name">{scene?.name}</span>
            </div>
          );
        })}
        <span
          className="story-strip-playhead"
          style={{ left: pct(Math.min(frame, total - 1)) }}
          aria-hidden
        />
      </div>
    </section>
  );
}
