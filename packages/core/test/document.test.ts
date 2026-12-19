import { describe, expect, it } from "vitest";
import {
  CURRENT_SCHEMA_VERSION,
  ProjectDocument,
  checkIntegrity,
  idPattern,
  migrateDocument,
  parseProject,
  randomIds,
  sequentialIds,
  serializeProject,
  type MigrationTable,
} from "../src/index.js";
import { makeProject } from "./helpers.js";

describe("ids", () => {
  it("creates prefixed, well-formed, unique random IDs", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i += 1) {
      const id = randomIds.next("scene");
      expect(id).toMatch(idPattern("scene"));
      seen.add(id);
    }
    expect(seen.size).toBe(2000);
  });

  it("sequential IDs are deterministic", () => {
    const a = sequentialIds();
    const b = sequentialIds();
    expect([a.next("node"), a.next("scene")]).toEqual([b.next("node"), b.next("scene")]);
    expect(a.next("node")).toMatch(idPattern("node"));
  });

  it("an ID of one kind does not validate as another", () => {
    expect(idPattern("scene").test(randomIds.next("node"))).toBe(false);
  });
});

describe("new project", () => {
  it("is schema-valid, consistent and has one scene", () => {
    const doc = makeProject();
    expect(() => ProjectDocument.parse(doc)).not.toThrow();
    expect(checkIntegrity(doc)).toEqual([]);
    expect(doc.sceneOrder).toHaveLength(1);
    expect(doc.scenes[doc.sceneOrder[0]!]?.durationFrames).toBe(24 * 5);
    expect(doc.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
  });

  it("never stores credentials-like fields", () => {
    const json = serializeProject(makeProject()).toLowerCase();
    for (const word of ["apikey", "api_key", "token", "secret", "password"]) expect(json).not.toContain(word);
  });
});

describe("parseProject", () => {
  it("round-trips a project exactly", () => {
    const doc = makeProject();
    const result = parseProject(serializeProject(doc));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.doc).toEqual(doc);
      expect(result.migratedFrom).toBeNull();
    }
  });

  it("explains invalid JSON (e.g. a truncated file)", () => {
    const text = serializeProject(makeProject());
    const result = parseProject(text.slice(0, text.length / 2));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("invalid_json");
  });

  it("refuses files that are not Toonix projects", () => {
    for (const text of ["[]", "42", "null", JSON.stringify({ hello: "world" })]) {
      const result = parseProject(text);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("not_a_project");
    }
  });

  it("refuses files from a newer version", () => {
    const result = parseProject(
      JSON.stringify({ ...makeProject(), schemaVersion: CURRENT_SCHEMA_VERSION + 1 }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("too_new");
  });

  it("reports schema problems with their paths", () => {
    const doc = makeProject();
    const broken = JSON.parse(serializeProject(doc)) as { settings: { fps: unknown } };
    broken.settings.fps = "fast";
    const result = parseProject(JSON.stringify(broken));
    expect(result.ok).toBe(false);
    if (!result.ok && result.error.code === "invalid_schema") {
      expect(result.error.issues.some((i) => i.path === "settings.fps")).toBe(true);
    } else {
      throw new Error("expected invalid_schema");
    }
  });

  it("rejects asset paths that escape the project folder", () => {
    const doc = JSON.parse(serializeProject(makeProject())) as Record<string, unknown>;
    const id = "ast_00000099";
    doc.assets = {
      [id]: {
        id,
        kind: "image",
        name: "evil",
        file: "../../Windows/system.ini",
        mime: "image/png",
        bytes: 1,
        sha256: "a".repeat(64),
        width: 1,
        height: 1,
        durationSec: null,
        folder: "",
        importedAt: "2026-01-01T00:00:00.000Z",
        generated: null,
      },
    };
    const result = parseProject(JSON.stringify(doc));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("invalid_schema");
  });

  it("reports integrity problems such as a scene missing from the order", () => {
    const doc = JSON.parse(serializeProject(makeProject())) as { sceneOrder: string[] };
    doc.sceneOrder.push("scn_0000ghost");
    const result = parseProject(JSON.stringify(doc));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("integrity");
  });
});

describe("migrations", () => {
  const v1 = () => ({
    ...(JSON.parse(serializeProject(makeProject())) as Record<string, unknown>),
    schemaVersion: 1,
  });

  it("upgrades a version 1 file: placed characters get clips, bones get limits and roles", () => {
    const doc = v1() as unknown as {
      scenes: Record<string, { nodes: Record<string, unknown>; rootIds: string[] }>;
      characters: Record<string, unknown>;
    };
    const sceneId = Object.keys(doc.scenes)[0] ?? "";
    doc.characters.chr_00000abc = {
      id: "chr_00000abc",
      name: "Old",
      description: "",
      tags: [],
      nodes: {},
      rootIds: [],
      bones: {
        bon_00000abc: {
          id: "bon_00000abc",
          name: "Arm",
          parentId: null,
          x: 0,
          y: 0,
          length: 10,
          rotation: 0,
          boundNodeIds: [],
        },
      },
      clips: {},
      voice: null,
    };
    const scene = doc.scenes[sceneId];
    if (!scene) throw new Error("no scene");
    scene.nodes.nod_00000abc = {
      id: "nod_00000abc",
      name: "Old",
      parentId: null,
      type: "character",
      characterId: "chr_00000abc",
      transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, pivotX: 0, pivotY: 0 },
      opacity: 1,
      visible: true,
      locked: false,
    };
    scene.rootIds.push("nod_00000abc");
    const result = parseProject(JSON.stringify(doc));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.doc.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(result.migratedFrom).toBe(1);
    const node = result.doc.scenes[sceneId as never]?.nodes["nod_00000abc" as never];
    expect(node).toMatchObject({ type: "character", clips: [] });
    expect(result.doc.characters["chr_00000abc" as never]?.bones["bon_00000abc" as never]).toMatchObject({
      minRotation: null,
      maxRotation: null,
      role: null,
    });
  });

  it("upgrades a version 2 file: script lines get a speaker and a timing", () => {
    const doc = {
      ...(JSON.parse(serializeProject(makeProject())) as Record<string, unknown>),
      schemaVersion: 2,
      script: {
        blocks: [
          {
            id: "scb_00000abc",
            kind: "action",
            text: "He waves.",
            characterId: null,
            sceneId: null,
            direction: "",
          },
        ],
      },
    };
    const result = parseProject(JSON.stringify(doc));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.migratedFrom).toBe(2);
    expect(result.doc.script.blocks[0]).toMatchObject({ text: "He waves.", speaker: "", seconds: null });
    expect(result.doc.script.source).toBe("Action: He waves.");
  });

  it("runs each step in order and stamps the version", () => {
    const table: MigrationTable = {
      1: (doc) => ({ ...doc, addedInV2: true }),
      2: (doc) => ({ ...doc, addedInV3: doc.addedInV2 === true }),
    };
    const result = migrateDocument(v1(), table, 3);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.applied).toEqual([1, 2]);
      expect(result.doc.schemaVersion).toBe(3);
      expect(result.doc.addedInV3).toBe(true);
    }
  });

  it("does not mutate the input", () => {
    const input = v1();
    const snapshot = JSON.stringify(input);
    migrateDocument(input, { 1: (doc) => Object.assign(doc, { meta: null }) }, 2);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it("fails clearly when a step is missing or throws", () => {
    const missing = migrateDocument(v1(), {}, 2);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe("too_old");

    const throwing = migrateDocument(
      v1(),
      {
        1: () => {
          throw new Error("boom");
        },
      },
      2,
    );
    expect(throwing.ok).toBe(false);
    if (!throwing.ok) {
      expect(throwing.code).toBe("migration_failed");
      expect(throwing.message).toContain("boom");
    }
  });
});
