/**
 * Command definitions: the only way to change a project document.
 *
 * A command is a named, typed, validated operation. Tools in the editor, keyboard shortcuts, the AI
 * assistant and scripted tests all call the same commands, so they all get the same validation, the
 * same undo/redo and the same change notifications. See docs/COMMAND_SYSTEM.md.
 */
import type { Draft } from "immer";
import type { z } from "zod";
import type { IdFactory } from "../ids.js";
import type { ProjectDocument } from "../schema.js";

export type CommandErrorCode =
  | "unknown_command"
  | "invalid_payload"
  | "not_found"
  | "not_allowed"
  | "conflict"
  | "integrity"
  | "busy"
  | "internal";

export interface CommandErrorInfo {
  code: CommandErrorCode;
  message: string;
  /** Field-level problems for `invalid_payload`. */
  issues?: { path: string; message: string }[];
}

/** Thrown inside `run` to reject an operation. Throwing rolls back the whole transaction. */
export class CommandError extends Error {
  readonly code: CommandErrorCode;
  readonly issues: { path: string; message: string }[] | undefined;

  constructor(code: CommandErrorCode, message: string, issues?: { path: string; message: string }[]) {
    super(message);
    this.name = "CommandError";
    this.code = code;
    this.issues = issues;
  }

  toInfo(): CommandErrorInfo {
    return this.issues
      ? { code: this.code, message: this.message, issues: this.issues }
      : { code: this.code, message: this.message };
  }
}

export interface CommandContext {
  /** Mutable draft of the document. Changes are recorded as patches for undo. */
  readonly doc: Draft<ProjectDocument>;
  readonly ids: IdFactory;
  /** Current time as an ISO string. Injected for deterministic tests. */
  readonly now: () => string;
}

export interface CommandDef<N extends string = string, S extends z.ZodType = z.ZodType, R = unknown> {
  /** Dotted name, e.g. `scene.create`. Stable: saved macros and AI tool calls refer to it. */
  readonly name: N;
  /** Short label for the undo menu and the AI activity log, e.g. "Create scene". */
  readonly title: string;
  /** One or two sentences for documentation and AI tool descriptions. */
  readonly description: string;
  readonly payload: S;
  /** Deletes or overwrites user work. The AI must get confirmation before running these. */
  readonly destructive: boolean;
  /** Validates preconditions (throwing CommandError), mutates `ctx.doc` and returns a result. */
  run(ctx: CommandContext, payload: z.output<S>): R;
}

export function defineCommand<N extends string, S extends z.ZodType, R>(
  def: CommandDef<N, S, R>,
): CommandDef<N, S, R> {
  return def;
}
