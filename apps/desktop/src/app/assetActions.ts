/**
 * Asset library actions: import (picker or dropped files), place in a scene, rename/move through the
 * asset commands, relink missing files, remove unused assets and clean up the project folder.
 */
import {
  assetUsage,
  unusedAssetIds,
  type Asset,
  type AssetId,
  type NodeId,
  isCharacterId,
  type ProjectDocument,
  type SpaceId,
} from "@toonix/core";
import { backend, errorMessage, projectFileUrl, type ImportedFile } from "../platform/backend";
import { useAssetFiles } from "../stores/assets";
import { useSession } from "../stores/session";
import { spaceIdOf, useStudio } from "../stores/studio";

/** Makes sure the space objects were just added to is the one on the canvas. */
function showSpace(spaceId: SpaceId): void {
  const state = useStudio.getState();
  if (spaceIdOf(state) === spaceId) return;
  if (isCharacterId(spaceId)) state.editCharacter(spaceId);
  else state.setActiveScene(spaceId);
}
import { confirmAction, toast } from "../ui/overlays";

function openProject() {
  const project = useSession.getState().project;
  if (!project) throw new Error("No project is open.");
  return project;
}

/** Reads an audio file's length in the window (the browser decodes every format we import). */
export function measureAudioDuration(url: string | null, timeoutMs = 5000): Promise<number | null> {
  if (url === null || typeof Audio === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const audio = new Audio();
    const done = (value: number | null) => {
      clearTimeout(timer);
      audio.removeAttribute("src");
      resolve(value);
    };
    const timer = setTimeout(() => {
      done(null);
    }, timeoutMs);
    audio.preload = "metadata";
    audio.onloadedmetadata = () => {
      done(Number.isFinite(audio.duration) ? audio.duration : null);
    };
    audio.onerror = () => {
      done(null);
    };
    audio.src = url;
  });
}

export interface PlaceAt {
  /** The scene, or the character being edited. */
  sceneId: SpaceId;
  /** Coordinates of the centre; default: the middle of the page (a character's origin). */
  x?: number;
  y?: number;
}

/** Size to place an image at: its own size, scaled down to fit 80% of the page. */
export function placementSize(
  asset: Pick<Asset, "width" | "height">,
  page: { width: number; height: number },
): { width: number; height: number } {
  const w = asset.width ?? page.width / 3;
  const h = asset.height ?? page.height / 3;
  const scale = Math.min(1, (page.width * 0.8) / w, (page.height * 0.8) / h);
  return { width: Math.round(w * scale * 100) / 100, height: Math.round(h * scale * 100) / 100 };
}

function nodeSpecFor(
  asset: Pick<Asset, "id" | "kind" | "width" | "height">,
  doc: ProjectDocument,
  at: PlaceAt,
  offset = 0,
) {
  if (asset.kind !== "image" && asset.kind !== "svg") return null;
  const { width, height } = placementSize(asset, doc.settings);
  return {
    sceneId: at.sceneId,
    shape: { type: asset.kind, assetId: asset.id, width, height },
    // Pivot at the centre, so the drop point is the centre and rotation spins in place.
    transform: {
      x: (at.x ?? (isCharacterId(at.sceneId) ? 0 : doc.settings.width / 2)) + offset,
      y: (at.y ?? (isCharacterId(at.sceneId) ? 0 : doc.settings.height / 2)) + offset,
      pivotX: width / 2,
      pivotY: height / 2,
    },
  };
}

/**
 * Adds image or SVG assets to a scene in one undo step and selects them. Several assets fan out by
 * 24 px so they do not hide each other.
 */
export function placeAssets(assetIds: readonly AssetId[], at: PlaceAt): boolean {
  const { editor } = openProject();
  const doc = editor.document;
  const specs = assetIds.flatMap((id, i) => {
    const asset = doc.assets[id];
    const spec = asset ? nodeSpecFor(asset, doc, at, i * 24) : null;
    return spec ? [spec] : [];
  });
  if (specs.length === 0) {
    toast(
      "info",
      "Audio goes on the timeline",
      "Drag it onto the timeline, or right-click it: Add to timeline.",
    );
    return false;
  }
  const result = editor.transaction("Add to scene", (tx) =>
    specs.map((spec) => tx.execute("node.create", spec).nodeId),
  );
  if (!result.ok) {
    toast("error", "Could not add the asset", result.error.message);
    return false;
  }
  showSpace(at.sceneId);
  useStudio.getState().select(result.value);
  return true;
}

function summarizeFailures(failed: { source: string; message: string }[]) {
  if (failed.length === 0) return;
  const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;
  const first = failed[0];
  if (failed.length === 1 && first) {
    toast("error", `Could not import ${fileName(first.source)}`, first.message);
  } else {
    toast(
      "error",
      `${failed.length} files could not be imported`,
      failed
        .slice(0, 3)
        .map((f) => `${fileName(f.source)}: ${f.message}`)
        .join("\n"),
    );
  }
}

/**
 * Copies files into the project and adds them to the library in one undo step. With `place`, images
 * and SVGs are also added to that scene. Returns the asset IDs (existing ones for duplicates).
 */
export async function importAssetFiles(
  paths: string[],
  options: { place?: PlaceAt; folder?: string } = {},
): Promise<AssetId[]> {
  if (paths.length === 0) return [];
  const { path, editor } = openProject();
  let outcomes;
  try {
    outcomes = await backend.importAssets(path, paths);
  } catch (error) {
    toast("error", "Could not import files", errorMessage(error));
    return [];
  }
  const imported: ImportedFile[] = [];
  const failed: { source: string; message: string }[] = [];
  for (const outcome of outcomes) {
    if (outcome.status === "imported") imported.push(outcome.asset);
    else failed.push(outcome);
  }
  summarizeFailures(failed);
  if (imported.length === 0) return [];

  const durations = await Promise.all(
    imported.map((f) =>
      f.kind === "audio" ? measureAudioDuration(projectFileUrl(f.file)) : Promise.resolve(null),
    ),
  );
  // The project may have been closed while files were copying.
  if (useSession.getState().project?.editor !== editor) return [];

  const before = new Set(Object.keys(editor.document.assets));
  const result = editor.transaction(options.place ? "Import and place" : "Import assets", (tx) => {
    const added = tx.execute("asset.add", {
      assets: imported.map((f, i) => ({
        kind: f.kind,
        name: f.name,
        file: f.file,
        mime: f.mime,
        bytes: f.bytes,
        sha256: f.sha256,
        width: f.width,
        height: f.height,
        durationSec: durations[i] ?? null,
        ...(options.folder !== undefined ? { folder: options.folder } : {}),
      })),
    });
    const placed: NodeId[] = [];
    if (options.place) {
      let offset = 0;
      added.assets.forEach(({ assetId }, i) => {
        const file = imported[i];
        if (!file || !options.place) return;
        // Several dropped images fan out slightly so they do not hide each other.
        const spec = nodeSpecFor(
          { id: assetId, kind: file.kind, width: file.width, height: file.height },
          editor.document,
          options.place,
          offset,
        );
        if (spec) {
          placed.push(tx.execute("node.create", spec).nodeId);
          offset += 24;
        }
      });
    }
    return { ids: added.assets.map((a) => a.assetId), placed };
  });
  if (!result.ok) {
    toast("error", "Could not add the files to the project", result.error.message);
    return [];
  }
  const fresh = result.value.ids.filter((id) => !before.has(id)).length;
  const again = result.value.ids.length - fresh;
  toast(
    "success",
    fresh === 1 ? "Imported 1 file" : `Imported ${fresh} files`,
    again > 0 ? `${again} ${again === 1 ? "was" : "were"} already in the project.` : undefined,
  );
  if (result.value.placed.length > 0 && options.place) {
    showSpace(options.place.sceneId);
    useStudio.getState().select(result.value.placed);
  }
  void useAssetFiles.getState().check(path, editor.document);
  return result.value.ids;
}

export async function importAssetsWithPicker(
  options: { place?: PlaceAt; folder?: string } = {},
): Promise<void> {
  try {
    const paths = await backend.pickAssetFiles("Import images, SVGs, audio or fonts");
    await importAssetFiles(paths, options);
  } catch (error) {
    toast("error", "Could not open the file picker", errorMessage(error));
  }
}

/** Replaces a (usually missing) asset's file with one the user picks. Same kind only. */
export async function relinkAsset(assetId: AssetId): Promise<void> {
  const { path, editor } = openProject();
  const asset = editor.document.assets[assetId];
  if (!asset) return;
  let outcomes;
  try {
    const paths = await backend.pickAssetFiles(`Find a replacement for “${asset.name}”`);
    const first = paths[0];
    if (first === undefined) return;
    outcomes = await backend.importAssets(path, [first]);
  } catch (error) {
    toast("error", "Could not replace the file", errorMessage(error));
    return;
  }
  const outcome = outcomes[0];
  if (!outcome) return;
  if (outcome.status === "failed") {
    toast("error", "Could not use that file", outcome.message);
    return;
  }
  const file = outcome.asset;
  if (file.kind !== asset.kind) {
    toast("error", "Wrong kind of file", `${asset.name} is ${asset.kind}; the chosen file is ${file.kind}.`);
    return;
  }
  const durationSec = file.kind === "audio" ? await measureAudioDuration(projectFileUrl(file.file)) : null;
  const result = editor.execute("asset.relink", {
    assetId,
    file: file.file,
    mime: file.mime,
    bytes: file.bytes,
    sha256: file.sha256,
    width: file.width,
    height: file.height,
    durationSec,
  });
  if (!result.ok) toast("error", "Could not replace the file", result.error.message);
  else toast("success", "File replaced", asset.name);
  void useAssetFiles.getState().check(path, editor.document);
}

export function renameAsset(assetId: AssetId, name: string): boolean {
  const result = openProject().editor.execute("asset.rename", { assetId, name });
  if (!result.ok) toast("error", "Could not rename the asset", result.error.message);
  return result.ok;
}

export function moveAssetsToFolder(assetIds: AssetId[], folder: string): boolean {
  if (assetIds.length === 0) return false;
  const result = openProject().editor.execute("asset.move", { assetIds, folder });
  if (!result.ok) toast("error", "Could not move the assets", result.error.message);
  return result.ok;
}

/** Removes assets from the library after confirming. Assets in use are explained, not removed. */
export async function removeAssets(assetIds: AssetId[]): Promise<void> {
  const { editor } = openProject();
  const doc = editor.document;
  for (const id of assetIds) {
    const usage = assetUsage(doc, id);
    if (usage.nodes > 0 || usage.clips > 0) {
      toast(
        "info",
        `${doc.assets[id]?.name ?? "This asset"} is in use`,
        `Used in ${usage.places.join(", ")}.`,
      );
      return;
    }
  }
  const single = assetIds.length === 1 ? doc.assets[assetIds[0] ?? ("" as AssetId)] : undefined;
  const confirmed = await confirmAction({
    title: single ? `Remove “${single.name}”?` : `Remove ${assetIds.length} assets?`,
    message:
      "They leave the asset library. You can undo this; the files stay in the project folder until you clean it up.",
    confirmLabel: "Remove",
    danger: true,
  });
  if (!confirmed) return;
  const result = editor.execute("asset.delete", { assetIds });
  if (!result.ok) toast("error", "Could not remove the assets", result.error.message);
}

export async function removeUnusedAssets(): Promise<void> {
  const { editor } = openProject();
  const unused = unusedAssetIds(editor.document);
  if (unused.length === 0) {
    toast("info", "Nothing to remove", "Every asset in the library is used somewhere.");
    return;
  }
  const confirmed = await confirmAction({
    title: `Remove ${unused.length} unused ${unused.length === 1 ? "asset" : "assets"}?`,
    message: "Assets no scene or character uses leave the library. You can undo this.",
    confirmLabel: "Remove unused",
    danger: true,
  });
  if (!confirmed) return;
  const result = editor.execute("asset.delete", { assetIds: unused });
  if (!result.ok) toast("error", "Could not remove the assets", result.error.message);
}

function megabytes(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Deletes files in the project's asset folders that no document refers to: not the open document,
 * not the saved file, not any autosave, backup or version.
 */
export async function cleanUpProjectFolder(): Promise<void> {
  const { path, editor } = openProject();
  const referenced = Object.values(editor.document.assets).map((a) => a.file);
  try {
    const preview = await backend.assetsCleanup(path, referenced, false);
    if (preview.files === 0) {
      toast("info", "Nothing to clean up", "Every file in the asset folders is still used.");
      return;
    }
    const confirmed = await confirmAction({
      title: `Delete ${preview.files} unused ${preview.files === 1 ? "file" : "files"}?`,
      message: `${megabytes(preview.bytes)} of files that no version of this project uses will be deleted from the project folder. This cannot be undone.`,
      confirmLabel: "Delete files",
      danger: true,
    });
    if (!confirmed) return;
    const done = await backend.assetsCleanup(path, referenced, true);
    toast("success", "Project folder cleaned up", `Deleted ${done.files} files (${megabytes(done.bytes)}).`);
  } catch (error) {
    toast("error", "Could not clean up the project folder", errorMessage(error));
  }
}
