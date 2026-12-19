import { assetUsage, type Asset, type AssetId } from "@toonix/core";
import { FileWarning, FolderClosed, ImagePlus, MoreHorizontal, Search } from "lucide-react";
import { useMemo, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import {
  cleanUpProjectFolder,
  importAssetsWithPicker,
  moveAssetsToFolder,
  placeAssets,
  relinkAsset,
  removeAssets,
  removeUnusedAssets,
  renameAsset,
} from "../../app/assetActions";
import { useAssetFiles } from "../../stores/assets";
import { useDocument, useEditor } from "../../stores/session";
import { spaceIdOf, useStudio } from "../../stores/studio";
import { Button, IconButton } from "../../ui/Button";
import { EmptyState } from "../../ui/fields";
import { openMenu } from "../../ui/overlays";
import { addAudioClips } from "../audio/audioActions";
import { beginAssetDrag } from "./assetDrag";
import { AssetPreviewDialog } from "./AssetPreviewDialog";
import { AssetThumb } from "./AssetThumb";
import { assetMeta, groupByFolder, matchesFilter, type AssetFilter } from "./assetFormat";
import { FolderDialog } from "./FolderDialog";
import "./assets.css";

const FILTERS: { id: AssetFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "visual", label: "Images" },
  { id: "audio", label: "Audio" },
  { id: "font", label: "Fonts" },
];

function RenameInput({ asset, onDone }: { asset: Asset; onDone: () => void }) {
  const [value, setValue] = useState(asset.name);
  const commit = () => {
    const name = value.trim();
    if (name !== "" && name !== asset.name) renameAsset(asset.id, name);
    onDone();
  };
  return (
    <input
      className="tx-input asset-rename"
      aria-label={`Rename ${asset.name}`}
      value={value}
      maxLength={120}
      autoFocus
      onFocus={(e) => {
        e.currentTarget.select();
      }}
      onChange={(e) => {
        setValue(e.target.value);
      }}
      onBlur={commit}
      onClick={(e) => {
        e.stopPropagation();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") commit();
        if (e.key === "Escape") onDone();
      }}
    />
  );
}

/**
 * The project's asset library: import, browse by folder, preview, rename, move, relink missing files,
 * and drag images onto the canvas.
 */
export function AssetsPanel() {
  const editor = useEditor();
  const assetsRecord = useDocument((d) => d.assets);
  const missing = useAssetFiles((s) => s.missing);
  const activeSceneId = useStudio(spaceIdOf);
  const [filter, setFilter] = useState<AssetFilter>("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<AssetId[]>([]);
  const [renaming, setRenaming] = useState<AssetId | null>(null);
  const [preview, setPreview] = useState<AssetId | null>(null);
  const [moving, setMoving] = useState<AssetId[] | null>(null);

  const all = useMemo(() => Object.values(assetsRecord), [assetsRecord]);
  const groups = useMemo(
    () => groupByFolder(all.filter((a) => matchesFilter(a, filter, query))),
    [all, filter, query],
  );
  const folders = useMemo(() => [...new Set(all.map((a) => a.folder).filter((f) => f !== ""))].sort(), [all]);
  const missingCount = all.filter((a) => missing.has(a.file)).length;
  const live = selected.filter((id) => id in assetsRecord);

  const select = (id: AssetId, event: MouseEvent | KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey) {
      setSelected(live.includes(id) ? live.filter((x) => x !== id) : [...live, id]);
    } else {
      setSelected([id]);
    }
  };

  const openContextMenu = (asset: Asset, x: number, y: number) => {
    const ids = live.includes(asset.id) ? live : [asset.id];
    if (!live.includes(asset.id)) setSelected([asset.id]);
    const usage = assetUsage(editor.document, asset.id);
    const inUse = usage.nodes > 0 || usage.clips > 0;
    const placeable = asset.kind === "image" || asset.kind === "svg";
    const isMissing = missing.has(asset.file);
    openMenu({
      x,
      y,
      items: [
        asset.kind === "audio"
          ? {
              label: "Add to timeline at playhead",
              disabled: isMissing || useStudio.getState().editingCharacterId !== null,
              onSelect: () => {
                const audio = ids.filter((id) => editor.document.assets[id]?.kind === "audio");
                const { activeSceneId: scene, frame } = useStudio.getState();
                if (scene) addAudioClips(scene, audio, frame);
              },
            }
          : {
              label: "Add to scene",
              disabled: !placeable || isMissing || activeSceneId === null,
              onSelect: () => {
                if (activeSceneId) placeAssets([asset.id], { sceneId: activeSceneId });
              },
            },
        {
          label: "Preview",
          onSelect: () => {
            setPreview(asset.id);
          },
        },
        { kind: "separator" },
        {
          label: "Rename",
          shortcut: "F2",
          disabled: ids.length > 1,
          onSelect: () => {
            setRenaming(asset.id);
          },
        },
        {
          label: ids.length > 1 ? `Move ${ids.length} to folder…` : "Move to folder…",
          onSelect: () => {
            setMoving(ids);
          },
        },
        {
          label: isMissing ? "Find missing file…" : "Replace file…",
          disabled: ids.length > 1,
          onSelect: () => {
            void relinkAsset(asset.id);
          },
        },
        { kind: "separator" },
        {
          label: inUse && ids.length === 1 ? `In use in ${usage.places.join(", ")}` : "Remove from project",
          danger: true,
          disabled: inUse && ids.length === 1,
          shortcut: inUse && ids.length === 1 ? undefined : "Delete",
          onSelect: () => {
            void removeAssets(ids);
          },
        },
      ],
    });
  };

  const onTileKeyDown = (asset: Asset, e: KeyboardEvent<HTMLLIElement>) => {
    if (e.key === "Enter") setPreview(asset.id);
    else if (e.key === "F2") setRenaming(asset.id);
    else if (e.key === "Delete" || e.key === "Backspace")
      void removeAssets(live.length > 0 ? live : [asset.id]);
    else if (e.key === " ") select(asset.id, e);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const onPointerDown = (asset: Asset, e: PointerEvent) => {
    if (missing.has(asset.file)) return;
    if (asset.kind === "audio") {
      const audio = (live.includes(asset.id) ? live : [asset.id]).filter((id) => {
        const a = assetsRecord[id];
        return a?.kind === "audio" && !missing.has(a.file);
      });
      beginAssetDrag(
        e,
        audio,
        audio.length === 1 ? asset.name : `${String(audio.length)} sounds`,
        null,
        (slot, dropped) => {
          addAudioClips(slot.sceneId, dropped, slot.frame, slot.trackId ?? undefined);
        },
      );
      return;
    }
    if (asset.kind !== "image" && asset.kind !== "svg") return;
    const ids = (live.includes(asset.id) ? live : [asset.id]).filter((id) => {
      const a = assetsRecord[id];
      return a !== undefined && (a.kind === "image" || a.kind === "svg") && !missing.has(a.file);
    });
    const label = ids.length === 1 ? asset.name : `${ids.length} assets`;
    beginAssetDrag(e, ids, label, (at, dropped) => {
      const sceneId = spaceIdOf(useStudio.getState());
      if (sceneId) placeAssets(dropped, { sceneId, x: at.x, y: at.y });
    });
  };

  return (
    <section className="assets-panel" aria-label="Assets">
      <div className="assets-toolbar">
        <Button size="sm" icon={ImagePlus} onClick={() => void importAssetsWithPicker()}>
          Import…
        </Button>
        <span className="panel-header-spacer" />
        <IconButton
          size="sm"
          icon={MoreHorizontal}
          label="More asset actions"
          onClick={(e) => {
            openMenu({
              x: 0,
              y: 0,
              anchor: e.currentTarget.getBoundingClientRect(),
              items: [
                { label: "Remove unused assets…", onSelect: () => void removeUnusedAssets() },
                { label: "Clean up project folder…", onSelect: () => void cleanUpProjectFolder() },
              ],
            });
          }}
        />
      </div>
      <div className="assets-filters">
        <label className="assets-search">
          <Search className="tx-icon" aria-hidden />
          <input
            className="assets-search-input"
            type="search"
            placeholder="Search assets"
            aria-label="Search assets"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
          />
        </label>
        <div className="assets-kinds" role="radiogroup" aria-label="Asset type">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="radio"
              aria-checked={filter === f.id}
              className={`assets-kind${filter === f.id ? " is-on" : ""}`}
              onClick={() => {
                setFilter(f.id);
              }}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>
      {missingCount > 0 && (
        <div className="assets-warning" role="status">
          <FileWarning className="tx-icon" aria-hidden />
          <span>
            {missingCount === 1 ? "1 file is missing" : `${missingCount} files are missing`} from the project
            folder. Right-click an asset to find it.
          </span>
        </div>
      )}
      <div className="assets-body">
        {all.length === 0 ? (
          <EmptyState title="No assets yet">
            Import images, SVG drawings, audio and fonts, or drop files onto the window. Toonix copies them
            into the project folder.
          </EmptyState>
        ) : groups.length === 0 ? (
          <EmptyState title="No matches">Nothing matches that search and filter.</EmptyState>
        ) : (
          groups.map((group) => (
            <div key={group.folder} className="assets-group">
              {(group.folder !== "" || folders.length > 0) && (
                <h3 className="assets-group-title">
                  <FolderClosed className="tx-icon" aria-hidden />
                  {group.folder || "Top level"}
                  <span className="assets-group-count tabular">{group.assets.length}</span>
                </h3>
              )}
              <ul
                className="assets-grid"
                role="listbox"
                aria-label={group.folder || "Assets"}
                aria-multiselectable
              >
                {group.assets.map((asset) => {
                  const isMissing = missing.has(asset.file);
                  const isSelected = live.includes(asset.id);
                  return (
                    <li
                      key={asset.id}
                      className={`asset-tile${isSelected ? " is-selected" : ""}${isMissing ? " is-missing" : ""}`}
                      role="option"
                      aria-selected={isSelected}
                      aria-label={asset.name}
                      tabIndex={0}
                      title={`${asset.name}${isMissing ? " (file missing)" : ""}`}
                      onPointerDown={(e) => {
                        onPointerDown(asset, e);
                      }}
                      onClick={(e) => {
                        select(asset.id, e);
                      }}
                      onDoubleClick={() => {
                        setPreview(asset.id);
                      }}
                      onKeyDown={(e) => {
                        onTileKeyDown(asset, e);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        openContextMenu(asset, e.clientX, e.clientY);
                      }}
                    >
                      <div className="asset-thumb">
                        <AssetThumb asset={asset} missing={isMissing} />
                      </div>
                      {renaming === asset.id ? (
                        <RenameInput
                          asset={asset}
                          onDone={() => {
                            setRenaming(null);
                          }}
                        />
                      ) : (
                        <span className="asset-name">{asset.name}</span>
                      )}
                      <span className="asset-meta tabular">{isMissing ? "Missing" : assetMeta(asset)}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))
        )}
      </div>
      {preview !== null && (
        <AssetPreviewDialog
          assetId={preview}
          onClose={() => {
            setPreview(null);
          }}
        />
      )}
      {moving !== null && (
        <FolderDialog
          count={moving.length}
          current={moving.length === 1 ? (assetsRecord[moving[0] ?? ("" as AssetId)]?.folder ?? "") : ""}
          folders={folders}
          onClose={() => {
            setMoving(null);
          }}
          onMove={(folder) => {
            moveAssetsToFolder(moving, folder);
          }}
        />
      )}
    </section>
  );
}
