import { describe, expect, it } from "vitest";
import { assetUsage, checkIntegrity, parseProject, serializeProject, unusedAssetIds } from "../src/index.js";
import { makeEditor, unwrap } from "./helpers.js";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

function stored(sha: string, kind: "image" | "svg" | "audio" = "image", name = "Tree") {
  return {
    kind,
    name,
    file: `assets/${kind === "image" ? "images" : kind}/${sha.slice(0, 24)}.png`,
    mime: kind === "audio" ? "audio/wav" : "image/png",
    bytes: 1234,
    sha256: sha,
    width: kind === "audio" ? null : 400,
    height: kind === "audio" ? null : 300,
    durationSec: kind === "audio" ? 2.5 : null,
  };
}

describe("asset commands", () => {
  it("adds assets once per content hash, in one undo step", () => {
    const { editor } = makeEditor();
    const result = unwrap(
      editor.execute("asset.add", {
        assets: [stored(SHA_A), stored(SHA_B, "audio", "Line 1"), stored(SHA_A)],
      }),
    );
    expect(result.assets.map((a) => a.reused)).toEqual([false, false, true]);
    expect(result.assets[2]!.assetId).toBe(result.assets[0]!.assetId);
    expect(Object.keys(editor.document.assets)).toHaveLength(2);
    const tree = editor.document.assets[result.assets[0]!.assetId]!;
    expect(tree).toMatchObject({
      name: "Tree",
      folder: "",
      width: 400,
      importedAt: "2026-01-01T00:00:00.000Z",
    });
    editor.undo();
    expect(Object.keys(editor.document.assets)).toHaveLength(0);
  });

  it("rejects paths outside the project and bad hashes", () => {
    const { editor } = makeEditor();
    expect(editor.execute("asset.add", { assets: [{ ...stored(SHA_A), file: "../secret.png" }] }).ok).toBe(
      false,
    );
    expect(editor.execute("asset.add", { assets: [{ ...stored(SHA_A), file: "C:/x.png" }] }).ok).toBe(false);
    expect(editor.execute("asset.add", { assets: [{ ...stored(SHA_A), sha256: "xyz" }] }).ok).toBe(false);
  });

  it("renames, files into folders and relinks", () => {
    const { editor } = makeEditor();
    const id = unwrap(editor.execute("asset.add", { assets: [stored(SHA_A)] })).assets[0]!.assetId;
    unwrap(editor.execute("asset.rename", { assetId: id, name: "Oak tree" }));
    unwrap(editor.execute("asset.move", { assetIds: [id], folder: "  Back   grounds " }));
    expect(editor.document.assets[id]).toMatchObject({ name: "Oak tree", folder: "Back grounds" });
    expect(editor.execute("asset.move", { assetIds: [id], folder: "a/b" }).ok).toBe(false);
    const { kind: _kind, name: _name, ...replacement } = stored(SHA_B);
    unwrap(editor.execute("asset.relink", { assetId: id, ...replacement }));
    expect(editor.document.assets[id]).toMatchObject({ sha256: SHA_B, name: "Oak tree" });
  });

  it("places image assets in scenes and refuses kind mismatches", () => {
    const { editor, sceneId } = makeEditor();
    const [img, audio] = unwrap(
      editor.execute("asset.add", { assets: [stored(SHA_A), stored(SHA_B, "audio", "Boom")] }),
    ).assets;
    const a = unwrap(
      editor.execute("node.create", {
        sceneId,
        shape: { type: "image", assetId: img!.assetId, width: 400, height: 300 },
        transform: { x: 100, y: 50 },
      }),
    ).nodeId;
    const b = unwrap(
      editor.execute("node.create", {
        sceneId,
        shape: { type: "image", assetId: img!.assetId, width: 400, height: 300 },
      }),
    ).nodeId;
    const scene = editor.document.scenes[sceneId]!;
    expect(scene.nodes[a]).toMatchObject({ type: "image", name: "Tree", transform: { x: 100, y: 50 } });
    expect(scene.nodes[b]!.name).toBe("Tree 2");
    expect(
      editor.execute("node.create", {
        sceneId,
        shape: { type: "svg", assetId: img!.assetId, width: 1, height: 1 },
      }).ok,
    ).toBe(false);
    expect(
      editor.execute("node.create", {
        sceneId,
        shape: { type: "image", assetId: audio!.assetId, width: 1, height: 1 },
      }).ok,
    ).toBe(false);
    expect(checkIntegrity(editor.document)).toEqual([]);
  });

  it("refuses to remove assets in use and finds unused ones", () => {
    const { editor, sceneId } = makeEditor();
    const [used, spare] = unwrap(
      editor.execute("asset.add", { assets: [stored(SHA_A), stored(SHA_B, "image", "Rock")] }),
    ).assets;
    unwrap(
      editor.execute("node.create", {
        sceneId,
        shape: { type: "image", assetId: used!.assetId, width: 10, height: 10 },
      }),
    );
    expect(assetUsage(editor.document, used!.assetId)).toEqual({ nodes: 1, clips: 0, places: ["Scene 1"] });
    expect(unusedAssetIds(editor.document)).toEqual([spare!.assetId]);
    const refused = editor.execute("asset.delete", { assetIds: [used!.assetId, spare!.assetId] });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toContain("Scene 1");
    // Refusal is atomic: the unused one was not removed either.
    expect(Object.keys(editor.document.assets)).toHaveLength(2);
    unwrap(editor.execute("asset.delete", { assetIds: [spare!.assetId] }));
    expect(Object.keys(editor.document.assets)).toHaveLength(1);
  });

  it("assets survive a save and reload", () => {
    const { editor, sceneId } = makeEditor();
    const id = unwrap(editor.execute("asset.add", { assets: [stored(SHA_A)] })).assets[0]!.assetId;
    unwrap(
      editor.execute("node.create", { sceneId, shape: { type: "image", assetId: id, width: 4, height: 3 } }),
    );
    const reloaded = parseProject(serializeProject(editor.document));
    expect(reloaded.ok).toBe(true);
    if (reloaded.ok) expect(reloaded.doc.assets[id]?.sha256).toBe(SHA_A);
  });
});
