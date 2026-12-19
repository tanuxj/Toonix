import { FolderInput } from "lucide-react";
import { useSession } from "../../stores/session";
import { useFileDropState } from "./useFileDrop";

export function FileDropOverlay() {
  const { active, count, overCanvas } = useFileDropState();
  const name = useSession((s) => s.project?.editor.document.meta.name);
  if (!active || name === undefined) return null;
  const files = count === 1 ? "1 file" : `${count} files`;
  return (
    <div className="file-drop-overlay" aria-live="polite">
      <div className="file-drop-card">
        <FolderInput className="file-drop-icon" aria-hidden />
        <div className="file-drop-title">
          {overCanvas ? `Place ${files} in the scene` : `Import ${files}`}
        </div>
        <div className="file-drop-text">
          {overCanvas
            ? "Images and SVGs are added where you drop them. Everything is copied into the project."
            : `Copied into “${name}” and added to Assets. Drop on the canvas page to place images.`}
        </div>
      </div>
    </div>
  );
}
