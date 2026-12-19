import type { Asset } from "@toonix/core";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

/** One-line description under an asset's name. */
export function assetMeta(asset: Asset): string {
  if ((asset.kind === "image" || asset.kind === "svg") && asset.width !== null && asset.height !== null) {
    return `${Math.round(asset.width)} × ${Math.round(asset.height)}`;
  }
  if (asset.kind === "audio" && asset.durationSec !== null) return formatDuration(asset.durationSec);
  return formatBytes(asset.bytes);
}

export const KIND_LABEL: Record<Asset["kind"], string> = {
  image: "Image",
  svg: "SVG drawing",
  audio: "Audio",
  font: "Font",
};

export type AssetFilter = "all" | "visual" | "audio" | "font";

export function matchesFilter(asset: Asset, filter: AssetFilter, query: string): boolean {
  if (filter === "visual" && asset.kind !== "image" && asset.kind !== "svg") return false;
  if (filter === "audio" && asset.kind !== "audio") return false;
  if (filter === "font" && asset.kind !== "font") return false;
  const q = query.trim().toLowerCase();
  return q === "" || asset.name.toLowerCase().includes(q) || asset.folder.toLowerCase().includes(q);
}

/** Groups assets by folder: top level first, then folders A–Z; names A–Z inside each. */
export function groupByFolder(assets: Asset[]): { folder: string; assets: Asset[] }[] {
  const map = new Map<string, Asset[]>();
  for (const asset of assets) {
    const list = map.get(asset.folder) ?? [];
    list.push(asset);
    map.set(asset.folder, list);
  }
  return [...map.entries()]
    .sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)))
    .map(([folder, list]) => ({ folder, assets: list.sort((x, y) => x.name.localeCompare(y.name)) }));
}
