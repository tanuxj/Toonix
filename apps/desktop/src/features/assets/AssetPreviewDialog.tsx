import { assetUsage, type AssetId } from "@toonix/core";
import { projectFileUrl } from "../../platform/backend";
import { useAssetFiles } from "../../stores/assets";
import { useDocument } from "../../stores/session";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { relinkAsset } from "../../app/assetActions";
import { AudioWaveform } from "../audio/AudioWaveform";
import { KIND_LABEL, formatBytes, formatDuration } from "./assetFormat";

export function AssetPreviewDialog({ assetId, onClose }: { assetId: AssetId; onClose: () => void }) {
  const asset = useDocument((d) => d.assets[assetId]);
  const usage = useDocument((d) => assetUsage(d, assetId).places.join(", "));
  const missing = useAssetFiles((s) => (asset ? s.missing.has(asset.file) : false));
  if (!asset) return null;
  const url = projectFileUrl(asset.file);
  const rows: [string, string][] = [
    ["Type", `${KIND_LABEL[asset.kind]} · ${asset.mime}`],
    ["File size", formatBytes(asset.bytes)],
  ];
  if (asset.width !== null && asset.height !== null) {
    rows.push(["Dimensions", `${Math.round(asset.width)} × ${Math.round(asset.height)}`]);
  }
  if (asset.durationSec !== null) rows.push(["Length", formatDuration(asset.durationSec)]);
  rows.push(["Folder", asset.folder || "Top level"]);
  rows.push(["Used in", usage || "Not used yet"]);
  rows.push(["Stored as", asset.file]);
  rows.push(["Imported", new Date(asset.importedAt).toLocaleString()]);

  return (
    <Dialog
      title={asset.name}
      onClose={onClose}
      width={560}
      footer={
        <>
          {missing && (
            <Button
              onClick={() => {
                void relinkAsset(assetId);
              }}
            >
              Find file…
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      <div className="asset-preview">
        {missing ? (
          <p className="asset-preview-missing">
            The file for this asset is missing from the project folder. Find it to use the asset again.
          </p>
        ) : url === null ? null : asset.kind === "audio" ? (
          <div className="asset-preview-sound">
            {asset.durationSec !== null && asset.durationSec > 0 && (
              <AudioWaveform
                file={asset.file}
                inSec={0}
                outSec={asset.durationSec}
                width={480}
                height={72}
                gain={1}
              />
            )}
            <audio className="asset-preview-audio" src={url} controls preload="metadata" />
          </div>
        ) : asset.kind === "font" ? (
          <p className="asset-preview-font">Fonts are used by text objects.</p>
        ) : (
          <div className="asset-preview-stage">
            <img src={url} alt={asset.name} draggable={false} />
          </div>
        )}
        <dl className="asset-preview-details">
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd className="selectable">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Dialog>
  );
}
