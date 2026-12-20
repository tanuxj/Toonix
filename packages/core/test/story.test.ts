import { describe, expect, it } from "vitest";
import {
  StoryPlan,
  applyStoryPlan,
  dialogueTimes,
  parseProject,
  reviewPlan,
  sceneFingerprint,
  serializeProject,
  type StoryPlanInput,
} from "../src/index.js";
import { makeEditor, makeProject, unwrap } from "./helpers.js";

const PLAN: StoryPlanInput = {
  title: "The Message",
  logline: "A boy wakes up, checks his phone and runs out of his room.",
  structure: [
    { beat: "Setup", summary: "Morning in the bedroom" },
    { beat: "Turn", summary: "A surprising message" },
  ],
  cast: [
    { key: "boy", name: "Leo", look: { top: "#e0653a" } },
    { key: "cat", name: "Miso", kind: "animal" },
  ],
  scenes: [
    {
      key: "wake",
      title: "Wake up",
      summary: "Leo wakes and stretches.",
      durationSec: 6,
      setting: "room",
      cast: [
        { who: "boy", x: 0.4, y: 0.85 },
        { who: "cat", x: 0.2, y: 0.88, scale: 0.8 },
      ],
      props: [
        {
          key: "phone",
          name: "Phone",
          shape: "rect",
          x: 0.55,
          y: 0.8,
          width: 0.04,
          height: 0.08,
          color: "#222222",
        },
      ],
      actions: [
        { who: "boy", kind: "wave", startSec: 1, durationSec: 1.5 },
        { who: "boy", kind: "walk", startSec: 2.5, durationSec: 2, toX: 0.6 },
        { who: "phone", kind: "appear", startSec: 0.5, durationSec: 0.5 },
      ],
      dialogue: [{ who: "boy", text: "Five more minutes.", direction: "sleepy" }],
      audio: [{ kind: "ambient", description: "Quiet morning birds" }],
      transition: { kind: "fade", seconds: 0.5 },
    },
    {
      key: "run",
      title: "Run outside",
      summary: "Leo bolts out.",
      durationSec: 4,
      setting: "street",
      cast: [{ who: "boy", x: 0.1, y: 0.85 }],
      actions: [{ who: "boy", kind: "run", startSec: 0.5, durationSec: 3, toX: 0.9 }],
      dialogue: [{ who: "narrator", text: "And he was gone." }],
      camera: { x: 0.5, y: 0.5, zoom: 1.2, note: "slight push in" },
    },
  ],
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function parsed(): StoryPlan {
  return StoryPlan.parse(PLAN);
}

describe("story plans", () => {
  it("rejects plans that point at things that are not there", () => {
    const bad = {
      ...PLAN,
      scenes: [{ ...(PLAN.scenes[0] as object), actions: [{ who: "ghost", kind: "walk", startSec: 1 }] }],
    };
    const result = StoryPlan.safeParse(bad);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain("ghost");
  });

  it("builds scenes, characters, script lines and sound tracks as one undo step", () => {
    const { editor } = makeEditor();
    const startScenes = editor.document.sceneOrder.length;
    const result = applyStoryPlan(editor, parsed());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const doc = editor.document;

    // The empty starter scene is replaced; the plan's two scenes remain, in order.
    expect(startScenes).toBe(1);
    expect(doc.sceneOrder).toHaveLength(2);
    expect(doc.sceneOrder.map((id) => doc.scenes[id]?.name)).toEqual(["Wake up", "Run outside"]);

    // Two library characters with skeletons and clips.
    const names = Object.values(doc.characters)
      .map((c) => c.name)
      .sort();
    expect(names).toEqual(["Leo", "Miso"]);
    const leo = Object.values(doc.characters).find((c) => c.name === "Leo");
    expect(Object.keys(leo?.bones ?? {}).length).toBeGreaterThan(5);
    expect(Object.values(leo?.clips ?? {}).map((c) => c.name)).toEqual(
      expect.arrayContaining(["Idle", "Walk cycle", "Run cycle", "Wave", "Talk"]),
    );

    // The first scene has a backdrop, characters placed, a prop, keyframes, a sound track and notes.
    const wake = doc.scenes[doc.sceneOrder[0]!]!;
    const nodeNames = Object.values(wake.nodes).map((n) => n.name);
    expect(nodeNames).toEqual(expect.arrayContaining(["Backdrop", "Leo", "Miso", "Phone"]));
    expect(wake.durationFrames).toBe(6 * doc.settings.fps);
    expect(wake.transitionIn.kind).toBe("fade");
    expect(Object.keys(wake.tracks).length).toBeGreaterThan(0);
    expect(Object.values(wake.audioTracks).map((t) => t.name)).toContain("Quiet morning birds");
    expect(wake.notes).toContain("Leo wakes and stretches.");
    const leoNode = Object.values(wake.nodes).find((n) => n.name === "Leo");
    expect(leoNode?.type === "character" && leoNode.clips.length).toBeGreaterThanOrEqual(3);

    // The second scene is framed closer.
    const run = doc.scenes[doc.sceneOrder[1]!]!;
    expect(run.camera.zoom).toBe(1.2);

    // Script lines were written and linked to their scenes and characters.
    expect(doc.script.source).toContain("Leo (sleepy): Five more minutes.");
    const line = doc.script.blocks.find((b) => b.kind === "dialogue");
    expect(line?.sceneId).toBe(wake.id);
    expect(line?.characterId).toBe(leo?.id);
    const headings = doc.script.blocks.filter((b) => b.kind === "heading");
    expect(headings.map((h) => h.sceneId)).toEqual(doc.sceneOrder);
    expect(doc.script.blocks.some((b) => b.kind === "narration" && b.text === "And he was gone.")).toBe(true);

    // The plan is kept with the project, linked to its scenes.
    expect(doc.storyPlan?.scenes.map((s) => s.sceneId)).toEqual(doc.sceneOrder);
    expect(doc.storyPlan?.cast.every((c) => c.characterId !== null)).toBe(true);

    // The whole thing undoes in one step, and the saved file loads back.
    const loaded = parseProject(serializeProject(doc));
    expect(loaded.ok).toBe(true);
    expect(editor.undo()).toBe(true);
    expect(editor.document.sceneOrder).toHaveLength(1);
    expect(Object.keys(editor.document.characters)).toHaveLength(0);
    expect(editor.document.storyPlan).toBeNull();
    expect(editor.canUndo).toBe(false);
  });

  it("keeps the user's own work: scenes, script text and characters", () => {
    const { editor, sceneId } = makeEditor();
    unwrap(
      editor.execute("node.create", {
        sceneId,
        shape: { type: "rect", width: 50, height: 50 },
        name: "My box",
      }),
    );
    unwrap(editor.execute("script.setText", { text: "# My own scene\nAction: Something I wrote." }));
    const leo = unwrap(editor.execute("character.create", { name: "leo" })).characterId;
    unwrap(
      editor.execute("node.create", {
        sceneId: leo,
        shape: { type: "ellipse", radiusX: 20, radiusY: 20 },
        name: "Round head",
      }),
    );

    const result = applyStoryPlan(editor, parsed());
    expect(result.ok).toBe(true);
    const doc = editor.document;
    // Their scene is still first and still has its box; the plan's scenes follow it.
    expect(doc.sceneOrder).toHaveLength(3);
    expect(doc.scenes[sceneId]?.nodes && Object.values(doc.scenes[sceneId].nodes).map((n) => n.name)).toEqual(
      ["My box"],
    );
    expect(doc.script.source.startsWith("# My own scene\nAction: Something I wrote.")).toBe(true);
    // Their "leo" character was reused as it is, not redrawn.
    expect(Object.values(doc.characters).filter((c) => c.name.toLowerCase() === "leo")).toHaveLength(1);
    expect(Object.values(doc.characters[leo]?.nodes ?? {}).map((n) => n.name)).toEqual(["Round head"]);
  });

  it("rebuilds only the scene whose plan changed", () => {
    const { editor } = makeEditor();
    const first = applyStoryPlan(editor, parsed());
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const doc1 = editor.document;
    const [a, b] = doc1.sceneOrder as unknown as [string, string];

    // The user nudges something in scene 2 by hand, then the plan changes scene 1 only.
    const next = clone(first.value.plan);
    (next.scenes[0] as { dialogue: { text: string }[] }).dialogue[0]!.text = "Okay, okay, I'm up!";
    (next.scenes[0] as { actions: unknown[] }).actions.pop();

    const review = reviewPlan(doc1, next);
    expect(review.states).toEqual({ wake: "changed", run: "unchanged" });

    const before2 = JSON.stringify(doc1.scenes[b as never]);
    const result = applyStoryPlan(editor, next);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const doc2 = editor.document;
    expect(result.value.rebuiltScenes).toEqual([a]);
    expect(result.value.keptScenes).toEqual([b]);
    expect(JSON.stringify(doc2.scenes[b as never])).toBe(before2);
    expect(doc2.sceneOrder).toEqual(doc1.sceneOrder);
    expect(doc2.script.source).toContain("Okay, okay, I'm up!");
    expect(doc2.script.source).not.toContain("Five more minutes.");
    // Scene 1 was rebuilt in place: still one backdrop, not two.
    const backdrops = Object.values(doc2.scenes[a as never]!.nodes).filter((n) => n.name === "Backdrop");
    expect(backdrops).toHaveLength(1);
    // Characters were not made again.
    expect(Object.keys(doc2.characters)).toHaveLength(2);
    expect(result.value.createdCharacters).toHaveLength(0);
    // A rebuilt line keeps its script heading, and the rest of the script is intact.
    expect(doc2.script.blocks.filter((h) => h.kind === "heading")).toHaveLength(2);
  });

  it("says when a scene was edited by hand before it is rebuilt", () => {
    const { editor } = makeEditor();
    const first = applyStoryPlan(editor, parsed());
    if (!first.ok) throw new Error(first.message);
    const a = editor.document.sceneOrder.at(0);
    if (!a) throw new Error("no scene");
    unwrap(
      editor.execute("node.create", {
        sceneId: a,
        shape: { type: "ellipse", radiusX: 9, radiusY: 9 },
        name: "Mine",
      }),
    );

    const next = clone(first.value.plan);
    (next.scenes[0] as { summary: string }).summary = "A different morning.";
    const review = reviewPlan(editor.document, next);
    expect(review.editedByHand).toEqual(["wake"]);
    // The fingerprint ignores audio, so a plain unedited scene is not flagged.
    const clean = reviewPlan(editor.document, next, ["run"]);
    expect(clean.editedByHand).toEqual(["wake"]);
    expect(sceneFingerprint(editor.document.scenes[a]!)).not.toBe(first.value.plan.scenes[0]!.fingerprint);
  });

  it("adds scenes in plan order and leaves plan scenes it dropped in the project", () => {
    const { editor } = makeEditor();
    const first = applyStoryPlan(editor, parsed());
    if (!first.ok) throw new Error(first.message);
    const next = clone(first.value.plan);
    next.scenes.splice(1, 0, {
      ...clone(next.scenes[1]!),
      key: "middle",
      title: "Out the door",
      sceneId: null,
      fingerprint: null,
      actions: [],
      dialogue: [],
      audio: [],
    });
    const result = applyStoryPlan(editor, next);
    expect(result.ok).toBe(true);
    const doc = editor.document;
    expect(doc.sceneOrder.map((id) => doc.scenes[id]?.name)).toEqual([
      "Wake up",
      "Out the door",
      "Run outside",
    ]);

    // Dropping a scene from the plan does not delete it.
    const smaller = clone(doc.storyPlan!);
    smaller.scenes = smaller.scenes.filter((scene) => scene.key !== "middle");
    expect(reviewPlan(doc, smaller).dropped).toEqual(["middle"]);
    const dropped = applyStoryPlan(editor, smaller);
    expect(dropped.ok).toBe(true);
    expect(editor.document.sceneOrder).toHaveLength(3);
    expect(editor.document.storyPlan?.scenes.map((s) => s.key)).toEqual(["wake", "run"]);
  });

  it("explains motions a character cannot do instead of failing", () => {
    const { editor } = makeEditor();
    // A user's character with no skeleton: motions cannot be made for it.
    const bare = unwrap(editor.execute("character.create", { name: "Leo" })).characterId;
    unwrap(
      editor.execute("node.create", {
        sceneId: bare,
        shape: { type: "ellipse", radiusX: 30, radiusY: 30 },
        name: "Blob",
      }),
    );
    const result = applyStoryPlan(editor, parsed());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.warnings.some((w) => w.startsWith("Leo cannot"))).toBe(true);
    // Everything else still got built.
    expect(editor.document.sceneOrder).toHaveLength(3);
  });

  it("times dialogue one line after another unless given a start", () => {
    const plan = parsed();
    const scene = plan.scenes[0]!;
    scene.dialogue = [
      { who: "boy", text: "One two three four five.", direction: "" },
      { who: "boy", text: "Hi.", direction: "", startSec: 9 },
      { who: "boy", text: "Again.", direction: "" },
    ];
    const times = dialogueTimes(scene);
    expect(times[0]?.startSec).toBe(0);
    expect(times[1]?.startSec).toBe(9);
    expect((times[2]?.startSec ?? 0) > 9).toBe(true);
  });

  it("migrates a version 4 project to hold no plan", () => {
    const raw = JSON.parse(serializeProject(makeProject())) as Record<string, unknown>;
    raw.schemaVersion = 4;
    delete raw.storyPlan;
    const loaded = parseProject(JSON.stringify(raw));
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.doc.storyPlan).toBeNull();
  });
});
