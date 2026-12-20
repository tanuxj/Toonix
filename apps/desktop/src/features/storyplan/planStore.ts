/**
 * The story plan being reviewed. A plan proposed by the assistant (or started by hand, or reopened from
 * the project) lives here as a draft until the user applies or discards it; nothing in the project
 * changes before that.
 */
import {
  StoryPlan,
  applyStoryPlan,
  reviewPlan,
  type PlanReview,
  type PlanScene,
  type ProjectDocument,
  type StoryPlanInput,
} from "@toonix/core";
import { create } from "zustand";
import { requireEditor, useSession } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { confirmAction, toast } from "../../ui/overlays";
import { makeRunId, setLastRun } from "../assistant/assistantSession";

interface PlanState {
  /** The plan being reviewed, or null. */
  draft: StoryPlan | null;
  /** The review window is showing (it hides while the user talks to the assistant). */
  open: boolean;
  /** Plan scene keys the user asked to rebuild even though their plan did not change. */
  regenerate: string[];
  /** Where the draft came from, for the window's intro line. */
  from: "assistant" | "saved" | "blank";
  /** A scene the assistant just rewrote, to scroll to. */
  focusKey: string | null;
}

export const usePlan = create<PlanState>()(() => ({
  draft: null,
  open: false,
  regenerate: [],
  from: "blank",
  focusKey: null,
}));

/** Carries over what the project already knows (built scenes, characters) from a saved plan. */
export function adoptLinks(plan: StoryPlan, saved: StoryPlan | null): StoryPlan {
  if (!saved) return plan;
  const scenes = new Map(saved.scenes.map((s) => [s.key, s]));
  const cast = new Map(saved.cast.map((c) => [c.key, c]));
  return {
    ...plan,
    cast: plan.cast.map((c) => ({
      ...c,
      characterId: c.characterId ?? cast.get(c.key)?.characterId ?? null,
    })),
    scenes: plan.scenes.map((s) => {
      const old = scenes.get(s.key);
      return old
        ? { ...s, sceneId: s.sceneId ?? old.sceneId, fingerprint: s.fingerprint ?? old.fingerprint }
        : s;
    }),
  };
}

export type ParsedPlan = { ok: true; plan: StoryPlan } | { ok: false; message: string };

/** Checks a plan the assistant sent. Problems come back as text the assistant can read and fix. */
export function parsePlan(input: unknown): ParsedPlan {
  const result = StoryPlan.safeParse(input);
  if (result.success) return { ok: true, plan: result.data };
  const issues = result.error.issues
    .slice(0, 12)
    .map((i) => `${i.path.map(String).join(".") || "(plan)"}: ${i.message}`);
  return { ok: false, message: `The plan is not valid. ${issues.join(" | ")}` };
}

/** Shows a plan for review (replacing any draft). */
export function proposePlan(plan: StoryPlan, from: PlanState["from"], focusKey: string | null = null): void {
  const saved = useSession.getState().project?.editor.document.storyPlan ?? null;
  usePlan.setState({ draft: adoptLinks(plan, saved), open: true, regenerate: [], from, focusKey });
}

export type SceneRewrite = { ok: true; plan: StoryPlan } | { ok: false; message: string };

/** The current plan (draft, else the saved one) with one scene replaced. */
export function rewriteScene(doc: ProjectDocument, key: string, scene: unknown): SceneRewrite {
  const base = usePlan.getState().draft ?? doc.storyPlan;
  if (!base) {
    return { ok: false, message: "There is no story plan yet. Use propose_story_plan to make one first." };
  }
  const index = base.scenes.findIndex((s) => s.key === key);
  const old = base.scenes[index];
  if (!old) {
    return {
      ok: false,
      message: `The plan has no scene "${key}". Its scenes are: ${base.scenes.map((s) => s.key).join(", ")}.`,
    };
  }
  const parsedScene = (input: unknown) => {
    // Validate the scene as part of a whole plan, so references to the cast are checked too.
    const candidate = {
      ...base,
      scenes: base.scenes.map((s, i) => (i === index ? (input as PlanScene) : s)),
    };
    return parsePlan(candidate);
  };
  if (typeof scene !== "object" || scene === null) return { ok: false, message: "scene must be an object." };
  const withKey = { ...(scene as Record<string, unknown>), key };
  const result = parsedScene(withKey);
  if (!result.ok) return result;
  const rewritten = result.plan.scenes[index];
  if (rewritten) {
    rewritten.sceneId = old.sceneId;
    rewritten.fingerprint = old.fingerprint;
  }
  return result;
}

/** Starts an empty plan the user fills in by hand (no assistant needed). */
export function startBlankPlan(): void {
  const input: StoryPlanInput = {
    title: "My story",
    scenes: [{ key: "scene-1", title: "Scene 1", durationSec: 5 }],
  };
  usePlan.setState({
    draft: StoryPlan.parse(input),
    open: true,
    regenerate: [],
    from: "blank",
    focusKey: null,
  });
}

/** Reopens the plan saved with the project for editing. */
export function editSavedPlan(): boolean {
  const saved = useSession.getState().project?.editor.document.storyPlan;
  if (!saved) return false;
  usePlan.setState({
    draft: structuredClone(saved),
    open: true,
    regenerate: [],
    from: "saved",
    focusKey: null,
  });
  return true;
}

export function discardPlan(): void {
  usePlan.setState({ draft: null, open: false, regenerate: [], focusKey: null });
}

export function setPlanOpen(open: boolean): void {
  usePlan.setState({ open });
}

export function editPlan(change: (plan: StoryPlan) => StoryPlan): void {
  usePlan.setState((s) => (s.draft ? { draft: change(s.draft) } : s));
}

export function markRegenerate(key: string, on: boolean): void {
  usePlan.setState((s) => ({
    regenerate: on ? [...new Set([...s.regenerate, key])] : s.regenerate.filter((k) => k !== key),
  }));
}

/** What applying the current draft would do. */
export function reviewDraft(
  doc: ProjectDocument,
  plan: StoryPlan,
  regenerate: readonly string[],
): PlanReview {
  return reviewPlan(doc, plan, regenerate);
}

/** Applies the draft to the project (one undo step). Returns whether it was applied. */
export async function applyDraft(): Promise<boolean> {
  const { draft, regenerate } = usePlan.getState();
  if (!draft) return false;
  const editor = requireEditor();
  const review = reviewPlan(editor.document, draft, regenerate);
  if (review.editedByHand.length > 0) {
    const titles = review.editedByHand
      .map((k) => draft.scenes.find((s) => s.key === k)?.title ?? k)
      .map((t) => `“${t}”`)
      .join(", ");
    const yes = await confirmAction({
      title: "Replace scenes you changed?",
      message: `You have edited ${titles} since it was generated. Applying rebuilds ${review.editedByHand.length === 1 ? "that scene" : "those scenes"} from the plan and replaces your edits there. Other scenes are not touched. You can undo it afterwards.`,
      confirmLabel: "Rebuild",
      danger: true,
    });
    if (!yes) return false;
  }
  const runId = makeRunId();
  const result = applyStoryPlan(editor, draft, {
    regenerate,
    coalesceKey: runId,
    source: "ai",
    label: `Story plan: ${draft.title}`.slice(0, 80),
  });
  if (!result.ok) {
    toast("error", "Could not apply the plan", result.message);
    return false;
  }
  setLastRun(runId);
  const { createdScenes, rebuiltScenes, keptScenes, createdCharacters, warnings } = result.value;
  const parts = [
    createdScenes.length > 0 ? `${String(createdScenes.length)} new` : "",
    rebuiltScenes.length > 0 ? `${String(rebuiltScenes.length)} rebuilt` : "",
    keptScenes.length > 0 ? `${String(keptScenes.length)} left as they were` : "",
    createdCharacters.length > 0
      ? `${String(createdCharacters.length)} character${createdCharacters.length === 1 ? "" : "s"} made`
      : "",
  ].filter(Boolean);
  toast(
    warnings.length > 0 ? "info" : "success",
    "Story plan applied",
    [
      parts.join(", "),
      warnings.length > 0
        ? `${String(warnings.length)} thing${warnings.length === 1 ? "" : "s"} could not be done as planned: ${warnings.slice(0, 3).join("; ")}`
        : "",
    ]
      .filter(Boolean)
      .join(". "),
  );
  const first = createdScenes[0] ?? rebuiltScenes[0];
  if (first) useStudio.getState().setActiveScene(first);
  usePlan.setState({ draft: null, open: false, regenerate: [], focusKey: null });
  return true;
}
