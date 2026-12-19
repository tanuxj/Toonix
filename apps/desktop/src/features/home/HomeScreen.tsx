import { FolderInput, FolderOpen, Plus, TriangleAlert } from "lucide-react";
import { useEffect } from "react";
import mark from "../../assets/toonix-mark.png";
import { useDialogs } from "../../app/dialogs";
import { importProjectWithPicker, openProjectAt, openProjectWithPicker } from "../../app/projectActions";
import { useRecent } from "../../app/recent";
import { relativeTime } from "../../app/time";
import type { RecentEntry } from "../../platform/backend";
import { Button } from "../../ui/Button";
import { openMenu } from "../../ui/overlays";
import "./home.css";

function Thumbnail({ entry }: { entry: RecentEntry }) {
  const { width, height, background } = entry.preview;
  // Fit the project's aspect ratio inside the 16:10 thumbnail frame.
  const frameRatio = 16 / 10;
  const ratio = width / height;
  const style =
    ratio >= frameRatio
      ? { width: "82%", aspectRatio: `${width} / ${height}` }
      : { height: "82%", aspectRatio: `${width} / ${height}` };
  return (
    <div className="project-thumb" aria-hidden>
      <div className="project-thumb-page" style={{ ...style, background }} />
    </div>
  );
}

function ProjectCard({ entry }: { entry: RecentEntry }) {
  const remove = useRecent((s) => s.remove);
  const scenes = entry.preview.sceneCount === 1 ? "1 scene" : `${entry.preview.sceneCount} scenes`;
  const showMenu = (x: number, y: number, anchor?: DOMRect) => {
    openMenu({
      x,
      y,
      ...(anchor ? { anchor } : {}),
      items: [
        { label: "Open", disabled: !entry.exists, onSelect: () => void openProjectAt(entry.path) },
        { kind: "separator" },
        { label: "Remove from recent projects", onSelect: () => void remove(entry.path) },
      ],
    });
  };
  return (
    <li>
      <button
        type="button"
        className={`project-card${entry.exists ? "" : " is-missing"}`}
        title={entry.path}
        onClick={(e) => {
          if (entry.exists) void openProjectAt(entry.path);
          else showMenu(0, 0, e.currentTarget.getBoundingClientRect());
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          showMenu(e.clientX, e.clientY);
        }}
      >
        <Thumbnail entry={entry} />
        <span className="project-card-name">{entry.name}</span>
        <span className="project-card-meta">
          {entry.exists ? (
            <>
              {relativeTime(entry.openedAt)} · {scenes}
            </>
          ) : (
            <>
              <TriangleAlert className="tx-icon" aria-hidden /> Folder not found
            </>
          )}
        </span>
      </button>
    </li>
  );
}

/** Project library: create, open, import and reopen recent projects. */
export function HomeScreen() {
  const { entries, loaded, refresh } = useRecent();
  const show = useDialogs((s) => s.show);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const actions = (
    <div className="home-actions">
      <Button icon={FolderInput} onClick={() => void importProjectWithPicker()}>
        Import…
      </Button>
      <Button icon={FolderOpen} onClick={() => void openProjectWithPicker()}>
        Open…
      </Button>
      <Button
        variant="primary"
        icon={Plus}
        onClick={() => {
          show("newProject");
        }}
      >
        New project
      </Button>
    </div>
  );

  return (
    <main className="home">
      <div className="home-inner">
        {loaded && entries.length === 0 ? (
          <div className="home-welcome">
            <img src={mark} alt="" width={96} height={96} draggable={false} />
            <h1 className="home-welcome-title">Welcome to Toonix</h1>
            <p className="home-welcome-text">
              Create a project to start drawing characters, building scenes and animating your story. Projects
              are folders on your computer, so they are always yours.
            </p>
            {actions}
          </div>
        ) : (
          <>
            <header className="home-header">
              <h1 className="home-title">Projects</h1>
              {actions}
            </header>
            <h2 className="home-section-title">Recent</h2>
            <ul className="project-grid" aria-label="Recent projects">
              {entries.map((entry) => (
                <ProjectCard key={entry.path} entry={entry} />
              ))}
            </ul>
          </>
        )}
      </div>
    </main>
  );
}
