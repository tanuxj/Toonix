/**
 * Keeps sound in step with the picture. Scene playback (the timeline) plays that scene's audio from the
 * playhead; story playback plays every scene's audio back to back. A loop, a jump of the story
 * playhead, or an audio edit while playing restarts the sound from where the picture is; pausing,
 * scrubbing or closing the project stops it.
 */
import { sceneAudioCues, storyAudioCues, type ProjectDocument } from "@toonix/core";
import { useEffect } from "react";
import { useSession } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { useStoryView } from "../story/storyState";
import { timelineContext } from "../timeline/context";
import { useTimelineSession } from "../timeline/timelineState";
import { forgetAudio, playCues, stopAudio } from "./audioEngine";

type Mode = { kind: "scene"; lastFrame: number } | { kind: "story"; lastFrame: number } | null;

function doc(): ProjectDocument | null {
  return useSession.getState().project?.editor.document ?? null;
}

/** Everything that changes what a scene sounds like. */
function soundOf(d: ProjectDocument) {
  return [d.assets, d.settings.fps, d.sceneOrder, ...d.sceneOrder.map((id) => d.scenes[id]?.audioTracks)];
}

function sameSound(a: unknown[], b: unknown[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function useAudioSync(): void {
  useEffect(() => {
    let mode: Mode = null;
    let sound: unknown[] = [];

    const startScene = () => {
      const d = doc();
      const ctx = timelineContext();
      if (!d || ctx?.kind !== "scene") return;
      mode = { kind: "scene", lastFrame: ctx.frame };
      sound = soundOf(d);
      playCues(sceneAudioCues(d, ctx.sceneId, ctx.frame));
    };
    const startStory = () => {
      const d = doc();
      if (!d) return;
      const from = useStoryView.getState().playFrame;
      mode = { kind: "story", lastFrame: from };
      sound = soundOf(d);
      playCues(storyAudioCues(d, from));
    };
    const stop = () => {
      mode = null;
      stopAudio();
    };

    const offs = [
      useTimelineSession.subscribe((s, p) => {
        if (s.playing === p.playing) return;
        if (s.playing) startScene();
        else if (mode?.kind === "scene") stop();
      }),
      useStoryView.subscribe((s, p) => {
        if (s.playing !== p.playing) {
          if (s.playing) startStory();
          else if (mode?.kind === "story") stop();
          return;
        }
        if (mode?.kind !== "story" || s.playFrame === p.playFrame) return;
        // Story time only moves forward while playing; anything else is a seek.
        const jumped = s.playFrame < mode.lastFrame || s.playFrame > mode.lastFrame + 3;
        mode.lastFrame = s.playFrame;
        if (jumped) startStory();
      }),
      useStudio.subscribe((s, p) => {
        if (mode?.kind !== "scene" || s.frame === p.frame) return;
        // A loop jumps back to the start.
        const looped = s.frame < mode.lastFrame;
        mode.lastFrame = s.frame;
        if (looped) startScene();
      }),
      useSession.subscribe((s, p) => {
        if (s.project === p.project) return;
        stop();
        forgetAudio();
        unwatchEditor();
        unwatchEditor = watchEditor();
      }),
    ];

    // An audio edit while playing (mute, volume, a moved clip) is heard straight away.
    const watchEditor = () =>
      useSession.getState().project?.editor.subscribe(() => {
        const d = doc();
        if (!mode || !d) return;
        const next = soundOf(d);
        if (sameSound(sound, next)) return;
        if (mode.kind === "scene") startScene();
        else startStory();
      }) ?? (() => undefined);
    let unwatchEditor = watchEditor();

    return () => {
      for (const off of offs) off();
      unwatchEditor();
      stop();
    };
  }, []);
}
