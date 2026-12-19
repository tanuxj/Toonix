/**
 * The Story workspace: the story as a whole. Scenes in order (with the selected scene's settings), the
 * script and what Toonix read from it, and the finished story playing through every scene.
 */
import { useRef } from "react";
import { useShortcut } from "../../app/shortcuts";
import { useStudio } from "../../stores/studio";
import { SceneInspector } from "../studio/Inspector";
import { addScene } from "../studio/sceneActions";
import "../studio/studio.css";
import { SceneManager } from "./SceneManager";
import { ScriptBreakdown } from "./ScriptBreakdown";
import { ScriptEditor, type ScriptEditorHandle } from "./ScriptEditor";
import { StoryPreview } from "./StoryPreview";
import { StoryStrip } from "./StoryStrip";
import { pauseStory, toggleStoryPlayback } from "./storyState";
import { useEffect } from "react";
import "./story.css";

export function StoryWorkspace() {
  const script = useRef<ScriptEditorHandle>(null);
  const activeSceneId = useStudio((s) => s.activeSceneId);
  useShortcut("scene.new", () => {
    addScene(useStudio.getState().activeSceneId ?? undefined);
  });
  useShortcut("timeline.play", toggleStoryPlayback);
  // Leaving the workspace stops the story where it is.
  useEffect(() => pauseStory, []);
  return (
    <div className="workspace story-workspace">
      <div className="story-grid">
        <aside className="story-left" aria-label="Scenes">
          <SceneManager />
          <div className="story-scene-details" aria-label="Scene settings">
            {activeSceneId && <SceneInspector sceneId={activeSceneId} />}
          </div>
        </aside>
        <ScriptEditor ref={script} />
        <ScriptBreakdown
          onReveal={(line) => {
            script.current?.revealLine(line);
          }}
        />
      </div>
      <div className="story-bottom">
        <StoryPreview />
        <StoryStrip />
      </div>
    </div>
  );
}
