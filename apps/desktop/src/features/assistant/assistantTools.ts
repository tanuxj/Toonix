/**
 * The tools Claude can use, and how each call is carried out.
 *
 * Almost every tool is one of the project's commands, generated from its definition (`@toonix/core`
 * tools.ts), so a tool call is validated and applied exactly like a click and lands in undo history.
 * The rest only read the project, switch the scene on screen, or voice a line through the same code as
 * the Voice button. No tool reaches files, the network or settings directly: `asset.add` and
 * `asset.relink` (which take file paths) are left out, and destructive commands wait for the user to
 * confirm.
 */
import {
  builtinCommands,
  describeCommandsAsTools,
  storyPlanSchemas,
  type ProjectDocument,
  type ProjectEditor,
} from "@toonix/core";
import { backend, errorMessage } from "../../platform/backend";
import { useStudio } from "../../stores/studio";
import { confirmAction } from "../../ui/overlays";
import { cannotVoice, generateLine, PROVIDER, voiceFor } from "../voice/voiceActions";
import { parsePlan, proposePlan, rewriteScene, usePlan } from "../storyplan/planStore";
import { characterDetails, sceneDetails } from "./projectContext";

/**
 * Commands the assistant never gets. The two story commands are how a plan is built and kept; only the
 * user's Apply runs them, so a plan is always reviewed before it changes the project.
 */
const HIDDEN_COMMANDS = new Set(["asset.add", "asset.relink", "story.setPlan", "story.resetScene"]);

/** Most characters of a tool result sent back to Claude. */
const RESULT_LIMIT = 60_000;

export interface AssistantTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  /** The command a tool call runs, for command tools. */
  command: string | null;
  destructive: boolean;
}

const idInput = (key: string, description: string) => ({
  type: "object",
  properties: { [key]: { type: "string", description } },
  required: [key],
  additionalProperties: false,
});

const planSchemas = storyPlanSchemas();

const EXTRA_TOOLS: AssistantTool[] = [
  {
    name: "propose_story_plan",
    description:
      "Sends a whole story (cast, scenes, props, actions, dialogue, camera, transitions, sound needs) to the user's review window as a plan. It changes nothing in the project: the user reads it, edits it and presses Apply themselves, and Toonix then builds editable scenes, characters, keyframes and script lines from it. Use this for any request to make a whole animation, cartoon or story; do not build such a story scene by scene with other tools. Calling it again replaces the plan being reviewed (scenes keep their keys so unchanged ones are not rebuilt).",
    input_schema: planSchemas.plan,
    command: null,
    destructive: false,
  },
  {
    name: "propose_scene_rewrite",
    description:
      "Replaces ONE scene of the current story plan (the one being reviewed, else the project's saved plan) and sends the result to the review window. Nothing else in the plan or project changes until the user applies it, and applying rebuilds only that scene. Use it when the user wants a scene or an action in it redone. Keep the scene's cast and prop keys consistent with the plan; to change the cast, use propose_story_plan.",
    input_schema: {
      type: "object",
      properties: {
        sceneKey: { type: "string", description: "The key of the plan scene to replace." },
        scene: planSchemas.scene,
      },
      required: ["sceneKey", "scene"],
      additionalProperties: false,
    },
    command: null,
    destructive: false,
  },
  {
    name: "get_story_plan",
    description:
      "Returns the story plan the project was built from (saved) and the plan now being reviewed (draft), if any, with which scenes were built. Read-only.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    command: null,
    destructive: false,
  },
  {
    name: "get_scene_details",
    description:
      "Returns one scene in full: every object (as a tree, with position, size, colours), keyframe tracks, audio clips, camera and notes. Read-only.",
    input_schema: idInput("sceneId", "The scene's ID."),
    command: null,
    destructive: false,
  },
  {
    name: "get_character_details",
    description:
      "Returns one library character in full: its parts (as a tree), bones, animation clips with keyframes, and voice. Read-only.",
    input_schema: idInput("characterId", "The character's ID."),
    command: null,
    destructive: false,
  },
  {
    name: "show_scene",
    description:
      "Shows a scene on the canvas so the user can see it (does not change the project). Use after working on a scene other than the one on screen.",
    input_schema: idInput("sceneId", "The scene's ID."),
    command: null,
    destructive: false,
  },
  {
    name: "list_voices",
    description:
      "Lists the ElevenLabs voices available with the user's key (id, name, category, labels such as accent, age, gender). Needed before voice_assign. Read-only.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    command: null,
    destructive: false,
  },
  {
    name: "generate_voiceover",
    description:
      "Generates the spoken audio of one dialogue or narration line with its speaker's assigned voice and puts it on the line's scene timeline. Uses the user's ElevenLabs credits, so the user confirms each call. The line must be in a scene and its speaker must have a voice.",
    input_schema: idInput("blockId", "The script block's ID."),
    command: null,
    destructive: false,
  },
];

let cached: AssistantTool[] | null = null;

/** Every tool, in a fixed order (a stable list keeps the prompt cache valid between requests). */
export function assistantTools(): AssistantTool[] {
  cached ??= [
    ...describeCommandsAsTools(builtinCommands)
      .filter((t) => !HIDDEN_COMMANDS.has(t.command))
      .map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.input_schema,
        command: t.command,
        destructive: t.destructive,
      })),
    ...EXTRA_TOOLS,
  ];
  return cached;
}

/** The tools as the API takes them. */
export function toolDefinitions(): {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}[] {
  return assistantTools().map(({ name, description, input_schema }) => ({ name, description, input_schema }));
}

export interface ToolOutcome {
  /** Sent back to Claude as the tool result. */
  content: string;
  isError: boolean;
  /** Shown in the activity row. */
  summary: string;
  status: "done" | "error" | "declined";
}

export interface ToolContext {
  editor: ProjectEditor;
  /** Undo key of this request: every change in it merges into one undo step. */
  runId: string;
  /** Label of that undo step. */
  label: string;
}

function done(content: unknown, summary: string): ToolOutcome {
  const text = typeof content === "string" ? content : JSON.stringify(content ?? { ok: true });
  return {
    content: text.length > RESULT_LIMIT ? `${text.slice(0, RESULT_LIMIT)}…` : text,
    isError: false,
    summary,
    status: "done",
  };
}

function failed(message: string): ToolOutcome {
  return { content: message, isError: true, summary: message, status: "error" };
}

const DECLINED: ToolOutcome = {
  content: "The user declined this action. Do not retry it unless they ask.",
  isError: true,
  summary: "You declined",
  status: "declined",
};

function stringInput(input: unknown, key: string): string | null {
  if (typeof input !== "object" || input === null) return null;
  const value = (input as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
}

/** Names of the scenes, characters and assets a call refers to, for confirmation messages. */
function targetNames(input: unknown, doc: ProjectDocument): string {
  const names: string[] = [];
  const sceneId = stringInput(input, "sceneId");
  const scene = sceneId ? doc.scenes[sceneId as keyof typeof doc.scenes] : undefined;
  if (scene) names.push(`the scene “${scene.name}”`);
  const characterId = stringInput(input, "characterId");
  const character = characterId ? doc.characters[characterId as keyof typeof doc.characters] : undefined;
  if (character) names.push(`the character “${character.name}”`);
  const assetId = stringInput(input, "assetId");
  const asset = assetId ? doc.assets[assetId as keyof typeof doc.assets] : undefined;
  if (asset) names.push(`the asset “${asset.name}”`);
  return names.join(" and ");
}

/**
 * Asks before changes that cannot be seen at a glance or that replace the user's own work. Returns the
 * question to show, or null when no confirmation is needed.
 */
function confirmation(tool: AssistantTool, input: unknown, doc: ProjectDocument): string | null {
  if (tool.destructive) {
    const what = targetNames(input, doc);
    const description = tool.description.replace(/ Destructive: requires user confirmation\.$/, "");
    return `Claude wants to use “${title(tool)}”${what ? ` on ${what}` : ""}. ${description}`;
  }
  if (tool.command === "script.setText" && doc.script.source.trim() !== "") {
    return "Claude wants to replace your script text. Lines it keeps stay linked to their characters and scenes.";
  }
  if (tool.command === "voice.assign") {
    const target = stringInput(input, "target");
    const current =
      target === "narrator"
        ? doc.narratorVoice
        : target
          ? doc.characters[target as keyof typeof doc.characters]?.voice
          : null;
    if (current) {
      const who =
        target === "narrator"
          ? "the narrator"
          : (doc.characters[target as keyof typeof doc.characters]?.name ?? "a character");
      return `Claude wants to change the voice of ${who} (now ${current.voiceName || current.voiceId}).`;
    }
  }
  return null;
}

function title(tool: AssistantTool): string {
  const command = tool.command ? builtinCommands.find((c) => c.name === tool.command) : undefined;
  return command?.title ?? tool.name.replace(/_/g, " ");
}

/** What an activity row says before the call finishes. */
export function describeCall(name: string): string {
  const tool = assistantTools().find((t) => t.name === name);
  return tool ? title(tool) : name;
}

/** Runs one tool call. Never throws: problems become error results Claude can read and fix. */
export async function runTool(name: string, input: unknown, ctx: ToolContext): Promise<ToolOutcome> {
  const tool = assistantTools().find((t) => t.name === name);
  if (!tool) return failed(`There is no tool called "${name}".`);
  const doc = ctx.editor.document;

  if (tool.command !== null) {
    const question = confirmation(tool, input, doc);
    if (question) {
      const yes = await confirmAction({
        title: title(tool),
        message: `${question} You can undo it afterwards.`,
        confirmLabel: tool.destructive ? "Allow" : "Allow change",
        danger: tool.destructive,
      });
      if (!yes) return DECLINED;
    }
    const command = tool.command;
    const result = ctx.editor.transaction(ctx.label, (tx) => tx.executeUnknown(command, input), {
      source: "ai",
      coalesceKey: ctx.runId,
    });
    if (!result.ok) {
      const issues = result.error.issues?.length ? ` Details: ${JSON.stringify(result.error.issues)}` : "";
      return failed(`${result.error.message}${issues}`);
    }
    return done(result.value ?? { ok: true }, result.changed ? title(tool) : `${title(tool)} (no change)`);
  }

  switch (tool.name) {
    case "get_scene_details": {
      const id = stringInput(input, "sceneId");
      const scene = id ? doc.scenes[id as keyof typeof doc.scenes] : undefined;
      return scene
        ? done(sceneDetails(doc, scene), `Read ${scene.name}`)
        : failed(`Scene ${String(id)} does not exist.`);
    }
    case "get_character_details": {
      const id = stringInput(input, "characterId");
      const character = id ? doc.characters[id as keyof typeof doc.characters] : undefined;
      return character
        ? done(characterDetails(character), `Read ${character.name}`)
        : failed(`Character ${String(id)} does not exist.`);
    }
    case "propose_story_plan": {
      const parsed = parsePlan(input);
      if (!parsed.ok) return failed(parsed.message);
      proposePlan(parsed.plan, "assistant");
      return done(
        {
          status: "shown_to_the_user_for_review",
          scenes: parsed.plan.scenes.map((s) => s.key),
          note: "Nothing has been built. Tell the user the plan is open for them to read and edit, and that Apply builds it. Do not try to build the scenes yourself.",
        },
        `Sent the plan “${parsed.plan.title}” for review`,
      );
    }
    case "propose_scene_rewrite": {
      const key = stringInput(input, "sceneKey");
      const scene =
        typeof input === "object" && input !== null ? (input as Record<string, unknown>).scene : null;
      if (!key) return failed("sceneKey is required.");
      const result = rewriteScene(doc, key, scene);
      if (!result.ok) return failed(result.message);
      proposePlan(result.plan, "assistant", key);
      return done(
        {
          status: "shown_to_the_user_for_review",
          scene: key,
          note: "Only this scene changes, and only when the user applies the plan. Nothing has been built yet.",
        },
        `Sent a new version of the scene “${key}” for review`,
      );
    }
    case "get_story_plan": {
      const draft = usePlan.getState().draft;
      return done(
        { saved: doc.storyPlan, draft },
        doc.storyPlan || draft ? "Read the story plan" : "No story plan yet",
      );
    }
    case "show_scene": {
      const id = stringInput(input, "sceneId");
      const scene = id ? doc.scenes[id as keyof typeof doc.scenes] : undefined;
      if (!scene) return failed(`Scene ${String(id)} does not exist.`);
      useStudio.getState().setActiveScene(scene.id);
      return done({ shown: scene.id }, `Showed ${scene.name}`);
    }
    case "list_voices": {
      try {
        const voices = await backend.voiceList(PROVIDER);
        return done(
          voices.map((v) => ({ voiceId: v.id, name: v.name, category: v.category, labels: v.labels })),
          `Listed ${String(voices.length)} voices`,
        );
      } catch (error) {
        return failed(`Could not list voices: ${errorMessage(error)}`);
      }
    }
    case "generate_voiceover": {
      const id = stringInput(input, "blockId");
      const block = doc.script.blocks.find((b) => b.id === id);
      if (!block) return failed(`Script block ${String(id)} does not exist.`);
      const problem = cannotVoice(doc, block);
      if (problem) return failed(problem);
      const voice = voiceFor(doc, block.kind === "narration" ? "narrator" : block.characterId);
      const short = block.text.length > 80 ? `${block.text.slice(0, 79)}…` : block.text;
      const yes = await confirmAction({
        title: "Generate voiceover",
        message: `Claude wants to voice “${short}” with ${voice?.voiceName ?? "the assigned voice"}. This uses ElevenLabs credits.`,
        confirmLabel: "Generate",
      });
      if (!yes) return DECLINED;
      try {
        const assetId = await generateLine(block.id, {
          source: "ai",
          coalesceKey: ctx.runId,
        });
        return assetId
          ? done({ assetId }, "Voiced a line")
          : failed("The project was closed before the take was added.");
      } catch (error) {
        return failed(`Could not voice the line: ${errorMessage(error)}`);
      }
    }
    default:
      return failed(`There is no tool called "${name}".`);
  }
}
