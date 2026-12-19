import { ProjectEditor, createProject, sequentialIds, type SceneId } from "@toonix/core";
import { describe, expect, it } from "vitest";
import {
  anchorsToProps,
  editableAnchors,
  evaluateScene,
  hitPart,
  hitTest,
  parseColor,
  parsePathData,
  parseTransform,
  spaceToSvg,
  svgToPaths,
  worldBounds,
  type SvgElementLike,
} from "../src/index.js";

const NOW = "2026-01-01T00:00:00.000Z";

function setup() {
  const ids = sequentialIds();
  const doc = createProject({ name: "T", now: NOW, ids, appVersion: "0" });
  const editor = new ProjectEditor(doc, { ids, now: () => NOW });
  return { editor, sceneId: doc.sceneOrder[0] as SceneId };
}

function ok<T>(r: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

/** A tiny element tree standing in for DOMParser output. */
function el(
  tagName: string,
  attrs: Record<string, string> = {},
  children: SvgElementLike[] = [],
): SvgElementLike {
  return { tagName, getAttribute: (name) => attrs[name] ?? null, children };
}

describe("placed characters", () => {
  function scene() {
    const { editor, sceneId } = setup();
    const head = ok(
      editor.execute("node.create", {
        sceneId,
        transform: { x: 100, y: 100 },
        shape: { type: "ellipse", radiusX: 20, radiusY: 20 },
      }),
    ).nodeId;
    const { characterId, instanceId } = ok(
      editor.execute("character.fromNodes", {
        sceneId,
        nodeIds: [head],
        name: "Boy",
        origin: { x: 100, y: 120 },
      }),
    );
    const second = ok(
      editor.execute("node.create", {
        sceneId,
        transform: { x: 400, y: 120 },
        shape: { type: "character", characterId },
      }),
    ).nodeId;
    return { editor, sceneId, head, characterId, instanceId, second };
  }

  it("draws each placed copy's parts under its own key", () => {
    const { editor, sceneId, head, instanceId, second } = scene();
    const doc = editor.document;
    const resolved = evaluateScene(doc.scenes[sceneId]!, { characters: doc.characters });
    const keys = resolved.order.map((r) => r.key);
    expect(keys).toEqual([instanceId, `${instanceId}/${head}`, second, `${second}/${head}`]);
    expect(resolved.partsOf.get(second)?.[0]?.owner).toBe(second);
    expect(resolved.byId.has(head)).toBe(false);
    expect(worldBounds(resolved, second)).toEqual({ x: 380, y: 80, width: 40, height: 40 });
  });

  it("hits a part but selects the placed character", () => {
    const { editor, sceneId, head, second } = scene();
    const doc = editor.document;
    const resolved = evaluateScene(doc.scenes[sceneId]!, { characters: doc.characters });
    expect(hitTest(resolved, { x: 400, y: 100 }, 1)?.node.id).toBe(second);
    expect(hitPart(resolved, { x: 400, y: 100 }, 1)?.node.id).toBe(head);
    expect(hitTest(resolved, { x: 250, y: 100 }, 1)).toBeNull();
  });

  it("evaluates a character on its own for editing", () => {
    const { editor, characterId, head } = scene();
    const character = editor.document.characters[characterId]!;
    const resolved = evaluateScene(character);
    expect(resolved.byId.get(head)?.world).toEqual([1, 0, 0, 1, 0, -20]);
  });

  it("draws a thumbnail of a character as SVG", () => {
    const { editor, characterId } = scene();
    const svg = spaceToSvg(editor.document.characters[characterId]!, { padding: 0 })!;
    expect(svg).toContain('viewBox="-20 -40 40 40"');
    expect(svg).toContain("<ellipse");
    expect(spaceToSvg({ name: "Empty", nodes: {}, rootIds: [] })).toBeNull();
  });
});

describe("paths", () => {
  it("hit tests a stroked open path along its curve only", () => {
    const { editor, sceneId } = setup();
    const id = ok(
      editor.execute("node.create", {
        sceneId,
        shape: {
          type: "path",
          segments: [
            { op: "M", x: 0, y: 0 },
            { op: "C", x1: 0, y1: -100, x2: 100, y2: -100, x: 100, y: 0 },
          ],
          stroke: { color: "#000000", width: 4 },
        },
      }),
    ).nodeId;
    const resolved = evaluateScene(editor.document.scenes[sceneId]!);
    expect(hitTest(resolved, { x: 50, y: -75 }, 2)?.node.id).toBe(id);
    expect(hitTest(resolved, { x: 50, y: -30 }, 2)).toBeNull();
  });

  it("does not hit the hole of a filled ring", () => {
    const { editor, sceneId } = setup();
    const id = ok(
      editor.execute("node.create", {
        sceneId,
        shape: {
          type: "path",
          segments: [...parsePathData("M0 0H100V100H0Z"), ...parsePathData("M25 25H75V75H25Z")],
          fill: "#ff0000",
          fillRule: "evenodd",
          stroke: { color: null, width: 0 },
        },
      }),
    ).nodeId;
    const resolved = evaluateScene(editor.document.scenes[sceneId]!);
    expect(hitTest(resolved, { x: 10, y: 50 }, 1)?.node.id).toBe(id);
    expect(hitTest(resolved, { x: 50, y: 50 }, 1)).toBeNull();
  });

  it("edits polygon and path points through anchors", () => {
    const poly = { type: "polygon", points: [0, 0, 10, 0, 10, 10], closed: true } as const;
    const anchors = editableAnchors({ ...poly } as never);
    anchors[0]!.anchors[1]!.x = 20;
    expect(anchorsToProps(poly as never, anchors)).toEqual({ points: [0, 0, 20, 0, 10, 10], closed: true });
    anchors[0]!.anchors.splice(1, 2);
    expect(anchorsToProps(poly as never, anchors)).toBeNull();
  });
});

describe("SVG import", () => {
  it("parses every path command, relative and absolute", () => {
    const segs = parsePathData("M10 10 h10 v10 H10 Z m5 5 l1 1 c1 0 2 1 2 2 s1 2 2 2 q1 1 2 0 t2 0");
    expect(segs[0]).toEqual({ op: "M", x: 10, y: 10 });
    expect(segs[1]).toEqual({ op: "L", x: 20, y: 10 });
    expect(segs[4]).toEqual({ op: "Z" });
    expect(segs[5]).toEqual({ op: "M", x: 15, y: 15 });
    const s = segs[8]!;
    // Smooth curve: first control point mirrors the previous curve's second one.
    expect(s).toEqual({ op: "C", x1: 18, y1: 19, x2: 19, y2: 20, x: 20, y: 20 });
    const t = segs[10]!;
    expect(t).toEqual({ op: "Q", x1: 23, y1: 19, x: 24, y: 20 });
    expect(parsePathData("M0 0 10 0 10 10")).toHaveLength(3);
    expect(() => parsePathData("10 10")).toThrow();
  });

  it("turns arcs into curves that end exactly at the arc's end", () => {
    const segs = parsePathData("M0 50 A50 50 0 0 1 100 50");
    expect(segs.length).toBeGreaterThanOrEqual(3);
    const last = segs[segs.length - 1]!;
    expect(last).toMatchObject({ op: "C", x: 100, y: 50 });
    // Compact flags: "a1 1 0 011 1" means flags 0 and 1, then the point (1, 1).
    const compact = parsePathData("M0 0a1 1 0 011 1");
    expect(compact[compact.length - 1]).toMatchObject({ x: 1, y: 1 });
  });

  it("parses transforms and colours", () => {
    expect(parseTransform("translate(10 20) scale(2)")).toEqual([2, 0, 0, 2, 10, 20]);
    const r = parseTransform("rotate(90 10 10)");
    expect(r.map((v) => Math.round(v * 1000) / 1000)).toEqual([0, 1, -1, 0, 20, 0]);
    expect(parseColor("#abc")).toBe("#aabbcc");
    expect(parseColor("rgb(255, 0, 0)")).toBe("#ff0000");
    expect(parseColor("rgba(0,0,0,0.5)")).toBe("#00000080");
    expect(parseColor("tomato")).toBe("#ff6347");
    expect(parseColor("url(#g)")).toBe("gradient");
  });

  it("converts shapes with viewBox, transforms and inherited styles", () => {
    const root = el("svg", { viewBox: "0 0 50 50", width: "100", height: "100" }, [
      el("g", { fill: "#00ff00", transform: "translate(10 0)" }, [
        el("rect", { x: "0", y: "0", width: "10", height: "10", id: "Body" }),
        el("circle", { cx: "20", cy: "20", r: "5", style: "fill:none;stroke:#000;stroke-width:2" }),
      ]),
      el("line", { x1: "0", y1: "0", x2: "10", y2: "0", stroke: "red" }),
      el("text", {}, []),
      el("defs", {}, [el("rect", { width: "5", height: "5" })]),
      el("rect", { width: "5", height: "5", display: "none" }),
    ]);
    const result = svgToPaths(root);
    expect(result.width).toBe(100);
    expect(result.paths).toHaveLength(3);
    const [body, ring, line] = result.paths;
    expect(body).toMatchObject({ name: "Body", fill: "#00ff00", stroke: null });
    // viewBox scale 2, translated 10 user units: x 0 -> 20.
    expect(body!.segments[0]).toEqual({ op: "M", x: 20, y: 0 });
    expect(ring).toMatchObject({ fill: null, stroke: { color: "#000000", width: 4 } });
    expect(line).toMatchObject({ name: "Line", fill: null, stroke: { color: "#ff0000" } });
    expect(result.skipped).toBe(1);
  });
});
