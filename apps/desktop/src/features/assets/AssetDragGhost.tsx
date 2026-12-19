import { ImagePlus } from "lucide-react";
import { useAssetDrag } from "./assetDrag";

/** Follows the pointer while assets are dragged from the library. */
export function AssetDragGhost() {
  const { active, x, y, label, overCanvas, overTimeline } = useAssetDrag();
  if (!active) return null;
  return (
    <div
      className={`asset-drag-ghost${overCanvas || overTimeline ? " is-over" : ""}`}
      style={{ left: x + 12, top: y + 12 }}
    >
      <ImagePlus className="tx-icon" aria-hidden />
      {label}
    </div>
  );
}
