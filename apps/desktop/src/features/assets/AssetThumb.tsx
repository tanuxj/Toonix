import type { Asset } from "@toonix/core";
import { AudioLines, FileWarning, ImageOff } from "lucide-react";
import { useState } from "react";
import { projectFileUrl } from "../../platform/backend";

/** Small visual for an asset: the picture itself, an audio glyph, or a font sample. */
export function AssetThumb({ asset, missing }: { asset: Asset; missing: boolean }) {
  const [broken, setBroken] = useState(false);
  if (missing) return <FileWarning className="asset-thumb-icon is-missing" aria-hidden />;
  if (asset.kind === "audio") return <AudioLines className="asset-thumb-icon" aria-hidden />;
  if (asset.kind === "font") {
    return (
      <span className="asset-thumb-font" aria-hidden>
        Aa
      </span>
    );
  }
  const url = projectFileUrl(asset.file);
  if (url === null || broken) return <ImageOff className="asset-thumb-icon" aria-hidden />;
  return (
    <img
      className="asset-thumb-img"
      src={url}
      alt=""
      loading="lazy"
      draggable={false}
      onError={() => {
        setBroken(true);
      }}
    />
  );
}
