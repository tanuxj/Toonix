import type { Draft } from "immer";
import { z } from "zod";
import {
  AssetId,
  AssetKind,
  GeneratedSpeech,
  EntityName,
  ProjectRelativePath,
  type AssetId as AssetIdType,
  type ProjectDocument,
} from "../schema.js";
import { CommandError, defineCommand } from "./types.js";

/** Where an asset is used. An asset in use cannot be deleted. */
export interface AssetUsage {
  /** Scene and character objects showing the asset. */
  nodes: number;
  /** Audio clips playing it. */
  clips: number;
  /** Names of scenes (and characters) that use it, for messages. */
  places: string[];
}

export function assetUsage(doc: ProjectDocument | Draft<ProjectDocument>, assetId: AssetIdType): AssetUsage {
  const usage: AssetUsage = { nodes: 0, clips: 0, places: [] };
  const note = (place: string) => {
    if (!usage.places.includes(place)) usage.places.push(place);
  };
  for (const sceneId of doc.sceneOrder) {
    const scene = doc.scenes[sceneId];
    if (!scene) continue;
    for (const node of Object.values(scene.nodes)) {
      if ((node.type === "image" || node.type === "svg") && node.assetId === assetId) {
        usage.nodes += 1;
        note(scene.name);
      }
    }
    for (const track of Object.values(scene.audioTracks)) {
      for (const clip of Object.values(track.clips)) {
        if (clip.assetId === assetId) {
          usage.clips += 1;
          note(scene.name);
        }
      }
    }
  }
  for (const character of Object.values(doc.characters)) {
    for (const node of Object.values(character.nodes)) {
      if ((node.type === "image" || node.type === "svg") && node.assetId === assetId) {
        usage.nodes += 1;
        note(character.name);
      }
    }
  }
  return usage;
}

/** Asset IDs nothing in the project uses. */
export function unusedAssetIds(doc: ProjectDocument): AssetIdType[] {
  return Object.values(doc.assets)
    .filter((a) => {
      const u = assetUsage(doc, a.id);
      return u.nodes === 0 && u.clips === 0;
    })
    .map((a) => a.id);
}

/** Folder names are flat labels ("Backgrounds"), trimmed; "" is the top level. */
export const FolderName = z
  .string()
  .max(80)
  .transform((s) => s.trim().replace(/\s+/g, " "))
  .refine((s) => !/[/\\]/.test(s), "Folder names cannot contain slashes");

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const Dimension = z.number().min(0).max(100_000).nullable();

/** File facts reported by the backend after copying a file into the project. */
export const StoredFile = z
  .object({
    file: ProjectRelativePath,
    mime: z.string().min(1).max(100),
    bytes: z.number().int().min(0),
    sha256: Sha256,
    width: Dimension,
    height: Dimension,
    durationSec: z.number().min(0).max(1_000_000).nullable(),
  })
  .strict();

export const addAssets = defineCommand({
  name: "asset.add",
  title: "Import assets",
  description:
    "Registers files that were already copied into the project folder as assets. A file whose content is already an asset is not added again; its existing ID is returned.",
  destructive: false,
  payload: z
    .object({
      assets: z
        .array(
          StoredFile.extend({
            kind: AssetKind,
            name: EntityName,
            folder: FolderName.optional(),
            generated: GeneratedSpeech.optional(),
          }).strict(),
        )
        .min(1)
        .max(500),
    })
    .strict(),
  run({ doc, ids, now }, { assets }) {
    const results: { assetId: AssetIdType; reused: boolean }[] = [];
    for (const input of assets) {
      const existing = Object.values(doc.assets).find(
        (a) => a.sha256 === input.sha256 && a.kind === input.kind,
      );
      if (existing) {
        results.push({ assetId: existing.id, reused: true });
        continue;
      }
      const id = ids.next("asset") as AssetIdType;
      doc.assets[id] = {
        id,
        kind: input.kind,
        name: input.name,
        file: input.file,
        mime: input.mime,
        bytes: input.bytes,
        sha256: input.sha256,
        width: input.width,
        height: input.height,
        durationSec: input.durationSec,
        folder: input.folder ?? "",
        importedAt: now(),
        generated: input.generated ?? null,
      };
      results.push({ assetId: id, reused: false });
    }
    return { assets: results };
  },
});

function requireAsset(doc: Draft<ProjectDocument>, assetId: AssetIdType) {
  const asset = doc.assets[assetId];
  if (!asset) throw new CommandError("not_found", `Asset ${assetId} does not exist.`);
  return asset;
}

export const renameAsset = defineCommand({
  name: "asset.rename",
  title: "Rename asset",
  description: "Changes an asset's display name. The file on disk is not renamed.",
  destructive: false,
  payload: z.object({ assetId: AssetId, name: EntityName }).strict(),
  run({ doc }, { assetId, name }) {
    requireAsset(doc, assetId).name = name;
  },
});

export const moveAssets = defineCommand({
  name: "asset.move",
  title: "Move assets",
  description: 'Puts assets in a folder of the asset library ("" for the top level).',
  destructive: false,
  payload: z.object({ assetIds: z.array(AssetId).min(1).max(5000), folder: FolderName }).strict(),
  run({ doc }, { assetIds, folder }) {
    for (const id of assetIds) requireAsset(doc, id).folder = folder;
  },
});

export const deleteAssets = defineCommand({
  name: "asset.delete",
  title: "Remove assets",
  description:
    "Removes assets from the project library. Assets used by any object or audio clip are refused. The files stay in the project folder until the folder is cleaned up, so undo always works.",
  destructive: true,
  payload: z.object({ assetIds: z.array(AssetId).min(1).max(5000) }).strict(),
  run({ doc }, { assetIds }) {
    for (const id of assetIds) {
      const asset = requireAsset(doc, id);
      const usage = assetUsage(doc, id);
      if (usage.nodes > 0 || usage.clips > 0) {
        throw new CommandError(
          "not_allowed",
          `${asset.name} is used in ${usage.places.join(", ")}. Remove it from there first.`,
        );
      }
    }
    for (const id of assetIds) delete doc.assets[id];
    return { removed: assetIds.length };
  },
});

export const relinkAsset = defineCommand({
  name: "asset.relink",
  title: "Replace asset file",
  description:
    "Points an asset at a different stored file (for example after its file went missing). Everything using the asset shows the new file.",
  destructive: false,
  payload: StoredFile.extend({ assetId: AssetId }).strict(),
  run({ doc }, { assetId, ...file }) {
    const asset = requireAsset(doc, assetId);
    Object.assign(asset, file);
  },
});
