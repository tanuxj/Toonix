/**
 * AI tool definitions derived from commands.
 *
 * The assistant (Phase 10) does not get its own way of changing projects: each tool it sees is
 * generated from a command definition, and each tool call it makes is run through
 * `Transaction.executeUnknown`, i.e. the same validation, undo history and integrity checks as a
 * mouse click. This file only describes commands; it makes no network calls.
 */
import { z } from "zod";
import type { CommandDef } from "./commands/types.js";

export interface ToolDefinition {
  /** Tool names allow only [a-zA-Z0-9_-], so `scene.create` becomes `scene_create`. */
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  /** Not sent to the model; the bridge asks the user before running destructive tools. */
  destructive: boolean;
  command: string;
}

export function toolNameFor(commandName: string): string {
  return commandName.replace(/\./g, "_");
}

export function describeCommandAsTool(command: CommandDef): ToolDefinition {
  const schema = z.toJSONSchema(command.payload, { io: "input", unrepresentable: "throw" }) as Record<
    string,
    unknown
  >;
  delete schema.$schema;
  return {
    name: toolNameFor(command.name),
    description: command.destructive
      ? `${command.description} Destructive: requires user confirmation.`
      : command.description,
    input_schema: schema,
    destructive: command.destructive,
    command: command.name,
  };
}

export function describeCommandsAsTools(commands: Iterable<CommandDef>): ToolDefinition[] {
  return [...commands].map(describeCommandAsTool);
}
