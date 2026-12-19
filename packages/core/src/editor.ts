/**
 * ProjectEditor: owns the current document and its undo history.
 *
 * - The document is immutable (immer, deeply frozen). Every change produces a new root object with
 *   structural sharing, so React selectors and the renderer can compare references cheaply.
 * - Every change is a transaction of one or more commands. A transaction either applies completely or
 *   not at all: any CommandError rolls the whole thing back.
 * - Undo/redo replays the immer patches recorded for each transaction, so commands never have to
 *   implement their own inverse.
 * - Listeners receive the patches of each change; the renderer uses their paths to update only what
 *   changed, and autosave uses them to know the document is dirty.
 */
import { applyPatches, enablePatches, freeze, produceWithPatches, type Patch } from "immer";
import type { ZodError } from "zod";
import {
  builtinCommands,
  createRegistry,
  type CommandName,
  type CommandRegistry,
  type PayloadOf,
  type ResultOf,
} from "./commands/registry.js";
import { CommandError, type CommandContext, type CommandErrorInfo } from "./commands/types.js";
import { randomIds, type IdFactory } from "./ids.js";
import { checkIntegrity } from "./integrity.js";
import type { ProjectDocument } from "./schema.js";

enablePatches();

/** Who asked for a change. Shown in history and the AI activity log; AI changes are undoable like any other. */
export type ChangeSource = "user" | "ai" | "system";

export interface ExecuteOptions {
  source?: ChangeSource;
  /**
   * Consecutive changes with the same key merge into one undo step. Use one key per gesture
   * (e.g. `drag:<pointerId>:<startTime>`) so a whole drag undoes at once.
   */
  coalesceKey?: string;
}

export type ExecuteResult<R> =
  { ok: true; value: R; changed: boolean } | { ok: false; error: CommandErrorInfo };

export interface HistoryEntry {
  readonly id: number;
  readonly label: string;
  readonly source: ChangeSource;
  readonly coalesceKey: string | undefined;
  readonly patches: readonly Patch[];
  readonly inversePatches: readonly Patch[];
}

export interface DocumentChange {
  readonly kind: "execute" | "undo" | "redo" | "replace";
  readonly label: string;
  readonly source: ChangeSource;
  /** Forward patches that turned the previous document into the current one. Empty for "replace". */
  readonly patches: readonly Patch[];
  readonly document: ProjectDocument;
}

export type ChangeListener = (change: DocumentChange) => void;

/** Handle passed to transaction bodies. Commands run against the transaction's shared draft. */
export interface Transaction {
  execute<N extends CommandName>(name: N, payload: PayloadOf<N>): ResultOf<N>;
  /** Untyped entry point for the AI tool bridge: same validation, name checked at runtime. */
  executeUnknown(name: string, payload: unknown): unknown;
}

export interface EditorOptions {
  registry?: CommandRegistry;
  ids?: IdFactory;
  now?: () => string;
  /** Maximum undo steps kept. */
  historyLimit?: number;
  /** Run the full integrity check after every transaction. On in tests and development builds. */
  checkIntegrity?: boolean;
  /**
   * The document is not what is on disk (a recovered autosave, a restored version), so it starts out
   * dirty and stays dirty until saved, even if nothing is edited.
   */
  unsaved?: boolean;
}

/** `savedEntryId` value meaning "no point in this history matches the file on disk". */
const NOT_ON_DISK = -1;

function formatZodIssues(error: ZodError): { path: string; message: string }[] {
  return error.issues.slice(0, 20).map((issue) => ({
    path: issue.path.map(String).join(".") || "(payload)",
    message: issue.message,
  }));
}

export class ProjectEditor {
  private doc: ProjectDocument;
  private readonly registry: CommandRegistry;
  private readonly ids: IdFactory;
  private readonly now: () => string;
  private readonly historyLimit: number;
  private readonly integrityChecks: boolean;
  private readonly undoStack: HistoryEntry[] = [];
  private readonly redoStack: HistoryEntry[] = [];
  private readonly listeners = new Set<ChangeListener>();
  private nextEntryId = 1;
  private savedEntryId: number | null = null;
  private sealedEntryId: number | null = null;
  private running = false;

  constructor(document: ProjectDocument, options: EditorOptions = {}) {
    this.doc = freeze(document, true);
    this.registry = options.registry ?? createRegistry(builtinCommands);
    this.ids = options.ids ?? randomIds;
    this.now = options.now ?? (() => new Date().toISOString());
    this.historyLimit = options.historyLimit ?? 300;
    this.integrityChecks = options.checkIntegrity ?? true;
    if (options.unsaved === true) this.savedEntryId = NOT_ON_DISK;
  }

  get document(): ProjectDocument {
    return this.doc;
  }

  subscribe(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Runs one command as its own undo step. */
  execute<N extends CommandName>(
    name: N,
    payload: PayloadOf<N>,
    options: ExecuteOptions = {},
  ): ExecuteResult<ResultOf<N>> {
    const label = this.registry.get(name)?.title ?? name;
    return this.transaction(label, (tx) => tx.execute(name, payload), options);
  }

  /** Runs several commands as one atomic undo step. If any command fails, nothing changes. */
  transaction<R>(
    label: string,
    body: (tx: Transaction) => R,
    options: ExecuteOptions = {},
  ): ExecuteResult<R> {
    if (this.running) {
      return { ok: false, error: { code: "busy", message: "Another change is still being applied." } };
    }
    const source = options.source ?? "user";
    this.running = true;
    let value: R | undefined;
    let next: ProjectDocument;
    let patches: Patch[];
    let inversePatches: Patch[];
    try {
      [next, patches, inversePatches] = produceWithPatches(this.doc, (draft) => {
        const context: CommandContext = { doc: draft, ids: this.ids, now: this.now };
        value = body(this.createTransaction(context));
      });
    } catch (error) {
      if (error instanceof CommandError) return { ok: false, error: error.toInfo() };
      return {
        ok: false,
        error: { code: "internal", message: error instanceof Error ? error.message : String(error) },
      };
    } finally {
      this.running = false;
    }

    if (patches.length === 0) return { ok: true, value: value as R, changed: false };

    if (this.integrityChecks) {
      const issues = checkIntegrity(next);
      if (issues.length > 0) {
        return {
          ok: false,
          error: {
            code: "integrity",
            message: `"${label}" would leave the project inconsistent, so it was not applied.`,
            issues,
          },
        };
      }
    }

    this.record(label, source, options.coalesceKey, patches, inversePatches);
    this.doc = next;
    this.emit({ kind: "execute", label, source, patches, document: next });
    return { ok: true, value: value as R, changed: true };
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Label of the step Undo would revert, for menus ("Undo Move scene"). */
  get undoLabel(): string | null {
    return this.undoStack.at(-1)?.label ?? null;
  }

  get redoLabel(): string | null {
    return this.redoStack.at(-1)?.label ?? null;
  }

  get history(): readonly HistoryEntry[] {
    return this.undoStack;
  }

  undo(): boolean {
    const entry = this.undoStack.pop();
    if (!entry) return false;
    this.doc = applyPatches(this.doc, entry.inversePatches);
    this.redoStack.push(entry);
    this.emit({
      kind: "undo",
      label: entry.label,
      source: entry.source,
      patches: entry.inversePatches,
      document: this.doc,
    });
    return true;
  }

  redo(): boolean {
    const entry = this.redoStack.pop();
    if (!entry) return false;
    this.doc = applyPatches(this.doc, entry.patches);
    this.undoStack.push(entry);
    this.emit({
      kind: "redo",
      label: entry.label,
      source: entry.source,
      patches: entry.patches,
      document: this.doc,
    });
    return true;
  }

  /**
   * Swaps in a different document and clears history. With `unsaved`, the new document counts as
   * changed until saved (restoring a version, recovering an autosave).
   */
  replaceDocument(document: ProjectDocument, options: { unsaved?: boolean; label?: string } = {}): void {
    this.doc = freeze(document, true);
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.savedEntryId = options.unsaved === true ? NOT_ON_DISK : null;
    this.sealedEntryId = null;
    this.emit({
      kind: "replace",
      label: options.label ?? "Open project",
      source: "system",
      patches: [],
      document: this.doc,
    });
  }

  /**
   * Marks the current point in history as the one about to be written to disk and returns it. Pass the
   * result to `markSaved` when the write finishes: edits made while the save is in flight still count
   * as unsaved, and an ongoing gesture can no longer merge into the captured step.
   */
  captureSavePoint(): number | null {
    const position = this.undoStack.at(-1)?.id ?? null;
    this.sealedEntryId = position;
    return position;
  }

  /** Records that the document at `position` (default: now) has been written to disk. */
  markSaved(position: number | null = this.undoStack.at(-1)?.id ?? null): void {
    this.savedEntryId = position;
  }

  /** True when the document differs from the last saved state (undoing back to it clears this). */
  get isDirty(): boolean {
    return (this.undoStack.at(-1)?.id ?? null) !== this.savedEntryId;
  }

  private createTransaction(context: CommandContext): Transaction {
    const run = (name: string, payload: unknown): unknown => {
      const command = this.registry.get(name);
      if (!command) throw new CommandError("unknown_command", `There is no command called "${name}".`);
      const parsed = command.payload.safeParse(payload);
      if (!parsed.success) {
        throw new CommandError(
          "invalid_payload",
          `Invalid input for "${command.title}".`,
          formatZodIssues(parsed.error),
        );
      }
      return command.run(context, parsed.data);
    };
    return {
      execute: <N extends CommandName>(name: N, payload: PayloadOf<N>) => run(name, payload) as ResultOf<N>,
      executeUnknown: run,
    };
  }

  private record(
    label: string,
    source: ChangeSource,
    coalesceKey: string | undefined,
    patches: Patch[],
    inversePatches: Patch[],
  ): void {
    const top = this.undoStack.at(-1);
    const canMerge =
      coalesceKey !== undefined &&
      top !== undefined &&
      top.coalesceKey === coalesceKey &&
      top.source === source &&
      this.redoStack.length === 0 &&
      top.id !== this.savedEntryId &&
      top.id !== this.sealedEntryId;
    if (canMerge) {
      this.undoStack[this.undoStack.length - 1] = {
        ...top,
        patches: [...top.patches, ...patches],
        inversePatches: [...inversePatches, ...top.inversePatches],
      };
    } else {
      this.undoStack.push({ id: this.nextEntryId++, label, source, coalesceKey, patches, inversePatches });
      if (this.undoStack.length > this.historyLimit) this.undoStack.shift();
    }
    this.redoStack.length = 0;
  }

  private emit(change: DocumentChange): void {
    for (const listener of this.listeners) listener(change);
  }
}
