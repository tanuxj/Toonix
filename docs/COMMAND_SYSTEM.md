# Command system

Every change to a project goes through a command. Mouse tools, keyboard shortcuts, panels, the AI
assistant, importers and tests all use the same path. Code: `packages/core/src/commands/` and
`packages/core/src/editor.ts`.

## Anatomy of a command

```ts
export const renameScene = defineCommand({
  name: "scene.rename", // permanent dotted name (AI tool: scene_rename)
  title: "Rename scene", // undo menu + AI activity log
  description: "Changes a scene's name.", // docs + AI tool description
  destructive: false, // true => AI must ask the user first
  payload: z.object({ sceneId: SceneId, name: EntityName }).strict(),
  run({ doc }, { sceneId, name }) {
    requireScene(doc, sceneId).name = name; // throws CommandError("not_found") if missing
  },
});
```

The seven duties of a command map onto the system like this:

| Duty                   | How                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------- |
| 1. Validate inputs     | `payload` zod schema, `.strict()` so unknown fields are rejected. Done by the editor before `run`. |
| 2. Check it is allowed | `run` throws `CommandError("not_allowed" \| "not_found" \| "conflict", message)`.                  |
| 3. Modify the document | `run` mutates the immer draft `ctx.doc`.                                                           |
| 4. Produce a result    | `run`'s return value (e.g. `{ sceneId }`), typed per command.                                      |
| 5. Undo / redo         | Automatic: immer records forward and inverse patches.                                              |
| 6. Trigger UI updates  | The editor emits a `DocumentChange` with the patches.                                              |
| 7. Preserve integrity  | After each transaction (in dev/tests) `checkIntegrity` runs; a violation rejects the change.       |

## Running commands

```ts
const editor = new ProjectEditor(doc);

// One command = one undo step
const r = editor.execute("scene.create", { name: "Bedroom" });
if (!r.ok) showError(r.error.message); // { code, message, issues? }

// Several commands = one atomic undo step
editor.transaction(
  "Add boy",
  (tx) => {
    const { nodeId } = tx.execute("node.create", { sceneId, shape: { type: "group" }, name: "Boy" });
    tx.execute("node.update", { sceneId, nodeId, transform: { x: 400 } });
  },
  { source: "ai" },
);
```

- **Atomic:** if any command in a transaction throws, nothing is applied (the immer draft is discarded).
- **No-ops** (no patches) are not recorded in history.
- **Busy guard:** transactions cannot nest; a re-entrant call returns `{ code: "busy" }`.
- **Unexpected exceptions** become `{ code: "internal" }` results, never a half-applied document.
- `tx.executeUnknown(name, payload)` is the untyped entry for the AI bridge: unknown names return
  `unknown_command`, bad input returns `invalid_payload` with field paths.

## Undo and redo

- Each history entry stores `label`, `source` (`user | ai | system`), patches and inverse patches.
- `undo()` / `redo()` apply them; `undoLabel` / `redoLabel` feed the Edit menu ("Undo Move scene").
- **Gestures coalesce:** pass the same `coalesceKey` for every update in one drag
  (`drag:<pointerId>:<start>`) and the whole drag is one undo step. Entries only merge when the source
  matches, there is nothing to redo and the entry is not the saved state.
- History is capped (default 300 steps) per open project.
- **Dirty state** is tracked against the history position at the last save, so undoing back to the
  saved state makes the project clean again.

## Change notifications

`editor.subscribe(listener)` receives `{ kind: "execute" | "undo" | "redo" | "replace", label, source,
patches, document }`. Consumers:

- React: `useSyncExternalStore(editor.subscribe, () => editor.document)` + selectors.
- Renderer: patch paths such as `["scenes", id, "nodes", nodeId, "transform", "x"]` say exactly which
  display objects to refresh.
- Autosave: any change marks the project dirty and schedules a save.
- Selection store: drops IDs of deleted nodes.

## Rules for writing commands

1. Commands are pure functions of `(document, payload, ids, clock)`. No I/O, no `Date.now()` (use
   `ctx.now()`), no random IDs except `ctx.ids.next(kind)`.
2. File work (importing an asset, generating audio) happens _before_ the command, in Rust; the command
   only records the result (e.g. `asset.add` with the stored path and hash).
3. Respect locks: commands refuse to move, restyle or delete locked objects (`not_allowed`) except to
   unlock, show/hide or rename them. The AI is bound by the same rule.
4. Deleting cleans up references (tracks pointing at deleted nodes, script lines pointing at deleted
   scenes) inside the same command.
5. Messages are user-facing sentences ("Bedroom is locked."), because they are shown in the UI and
   sent back to the AI.
6. Names are permanent once shipped. Changing a payload incompatibly means a new command name.
7. Every command gets tests: success, each refusal path, undo restores the previous document.

## Phase 0 command set

| Command                                                                                  | Destructive | Result        |
| ---------------------------------------------------------------------------------------- | ----------- | ------------- |
| `project.rename`                                                                         | no          | —             |
| `project.updateSettings` (width, height, backgroundColor)                                | no          | —             |
| `scene.create` (name?, durationFrames?, afterSceneId?)                                   | no          | `{ sceneId }` |
| `scene.rename`                                                                           | no          | —             |
| `scene.reorder` (toIndex)                                                                | no          | —             |
| `scene.delete` (not the last scene)                                                      | yes         | —             |
| `node.create` (group, rect, ellipse, polygon, text; optional parent group and transform) | no          | `{ nodeId }`  |
| `node.update` (transform, opacity, visible, locked, name)                                | no          | —             |
| `node.delete` (subtrees + their tracks)                                                  | yes         | `{ deleted }` |

Phase 3 added `node.setProps`, `node.reorder`, `node.move`, `node.group`, `node.ungroup` and
`node.duplicate`. Phase 2 added the asset commands.

## Phase 4 additions

Every node command's `sceneId` now accepts a **scene ID or a character ID** (`SpaceId`), so the same
commands edit a character's parts. `node.create` also makes `path` and `character` shapes (a
character instance is refused inside a character).

| Command                                                                                    | Destructive | Result                        |
| ------------------------------------------------------------------------------------------ | ----------- | ----------------------------- |
| `node.paste` (nodes + rootIds from the clipboard, parent, offset; fresh IDs, validated)    | no          | `{ nodeIds }`                 |
| `node.toPath` (rect, ellipse or polygon → path, same ID)                                   | no          | `{ nodeId }`                  |
| `character.create` (name?, description?, tags?)                                            | no          | `{ characterId }`             |
| `character.update` (name, description, tags)                                               | no          | —                             |
| `character.delete` (removes its instances in every scene, clears script speakers)          | yes         | `{ removedInstances }`        |
| `character.duplicate` (all IDs remapped)                                                   | no          | `{ characterId }`             |
| `character.fromNodes` (scene nodes with one parent → new character + instance at `origin`) | no          | `{ characterId, instanceId }` |
| `character.detach` (placed character → group of copies, tracks retargeted)                 | no          | `{ groupId }`                 |

## Phase 5 additions

All take a `sceneId` (keyframes live on scenes) and refuse locked objects.

| Command                                                | Destructive | Result                    |
| ------------------------------------------------------ | ----------- | ------------------------- |
| `keyframe.set` (node, property, frame, value, easing?) | no          | `{ trackId, keyframeId }` |
| `animation.setValues` (node, frame, values, autoKey?)  | no          | `{ keyed }`               |
| `keyframe.delete` (keys)                               | no          | `{ deleted }`             |
| `keyframe.move` (keys, delta)                          | no          | —                         |
| `keyframe.duplicate` (keys, delta ≠ 0)                 | no          | `{ keys }`                |
| `keyframe.setEasing` (keys, easing)                    | no          | —                         |
| `keyframe.setValue` (key, value)                       | no          | —                         |
| `track.delete` (trackIds, atFrame?)                    | no          | —                         |

`project.updateSettings` also takes `fps` (and `retime`, default true).

## Phase 6 additions

Keyframe commands now take a **host** and a **target**. The host is `sceneId` (a scene, or a
character's ID) plus an optional `clipId` (a clip of that character). The target is `nodeId` (an
object or part), `boneId` (a bone of the open character's clip), or both (a bone of a placed character,
stored as an `instanceBone` track in the scene). In clips and on placed characters' bones a new track
always keys: it gets a frame-0 keyframe holding the rest value when the first key is later.

| Command                                                          | Destructive | Result                |
| ---------------------------------------------------------------- | ----------- | --------------------- |
| `bone.create` (characterId, start, end, parentId?, name?, role?) | no          | `{ boneId }`          |
| `bone.update` (name, role, x, y, rotation, length, limits)       | no          | —                     |
| `bone.setParent` (boneId, parentId \| null)                      | no          | —                     |
| `bone.delete` (boneIds)                                          | yes         | `{ deleted }`         |
| `bone.bind` (boneId, nodeIds) / `bone.unbind` (nodeIds)          | no          | —                     |
| `rig.autoBind` (nodeIds?)                                        | no          | `{ bound }`           |
| `rig.addSkeleton` (template, box?, bind?)                        | no          | `{ boneIds, bound }`  |
| `clip.create` (name?, durationFrames?, loop?, preset?)           | no          | `{ clipId, missing }` |
| `clip.update` / `clip.duplicate`                                 | no          | — / `{ clipId }`      |
| `clip.delete` (removes its placements)                           | yes         | —                     |
| `clip.place` (sceneId, nodeId, clipId, startFrame, …)            | no          | `{ placementId }`     |
| `clip.updatePlacement` / `clip.removePlacement`                  | no          | —                     |

Deleting nodes or bones also forgets their tracks, bindings and clip tracks (`forgetNodes`,
`forgetBones` in `commands/helpers.ts`), so the integrity check never sees a dangling reference.

## Phase 8 additions

| Command                                                                                                   | Destructive | Result                |
| --------------------------------------------------------------------------------------------------------- | ----------- | --------------------- |
| `audio.addTrack` (sceneId, role, name?, afterTrackId?)                                                    | no          | `{ trackId }`         |
| `audio.updateTrack` (name, role, volume, muted, solo)                                                     | no          | —                     |
| `audio.deleteTrack` (removes its clips)                                                                   | yes         | —                     |
| `audio.reorderTrack` (trackId, toIndex)                                                                   | no          | —                     |
| `audio.addClip` (sceneId, assetId, startFrame, trackId? or role?, inSec?, outSec?, gain?, scriptBlockId?) | no          | `{ clipId, trackId }` |
| `audio.updateClip` (startFrame, trackId, inSec, outSec, gain, fadeInSec, fadeOutSec)                      | no          | —                     |
| `audio.splitClip` (clipId, frame strictly inside)                                                         | no          | `{ clipId }` (right)  |
| `audio.duplicateClip` (clipId, startFrame?, trackId?)                                                     | no          | `{ clipId }`          |
| `audio.deleteClips` (clipIds)                                                                             | no          | `{ deleted }`         |

Without a track, `audio.addClip` uses the first track of that kind with room for the clip, or makes
one ("Sound effects", "Sound effects 2", …). Trims are checked against the file's length and a 0.02 s
minimum; fades shrink to fit after a trim. A split keeps the script link on the left half.

## Phase 7 additions

| Command                                                                                                      | Destructive | Result         |
| ------------------------------------------------------------------------------------------------------------ | ----------- | -------------- |
| `scene.update` now also takes `notes`, `transitionIn` {kind, durationFrames} and `camera` (partial)          | no          | —              |
| `scene.duplicate` (sceneId, name?) — inserted after the original, every ID new                               | no          | `{ sceneId }`  |
| `script.setText` (text) — re-reads the script, keeping line IDs, characters and scenes                       | no          | `{ blocks }`   |
| `script.updateLine` (blockId, kind?, text?, speaker?, direction?, seconds?) — rewrites that line of the text | no          | —              |
| `script.assignCharacter` (characterId \| null, speaker? or blockIds?)                                        | no          | `{ assigned }` |
| `script.linkScene` (blockId, sceneId \| null) — a heading links every line under it                          | no          | —              |
| `script.createScenes` — one scene per unlinked heading, named from it, as long as its lines                  | no          | `{ sceneIds }` |

A duplicated scene's audio clips lose their script links (a line belongs to one scene). Typing in the
script editor commits after a short pause and on leaving the editor, so one undo step is a burst of
typing, not a keystroke.

## Phase 9 additions

| Command                                                                                                       | Destructive | Result                         |
| ------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------ |
| `voice.assign` (target: `"narrator"` \| CharacterId, voice {provider, voiceId, voiceName, settings?} \| null) | no          | —                              |
| `voice.updateSettings` (target, settings partial: modelId, stability, similarity, style, speakerBoost, speed) | no          | —                              |
| `voice.placeLine` (blockId, assetId) — puts a take on the line's scene timeline                               | no          | `{ sceneId, trackId, clipId }` |
| `asset.add` now also takes `generated` (what made a generated take)                                           | no          | (unchanged)                    |

`voice.assign` keeps the previous speech settings when only the voice changes. `voice.placeLine` only
takes dialogue and narration lines that are in a scene, and audio assets of known length; it replaces
the line's take where it is, or starts after the earlier lines (6-frame gap). Generating speech is not
a command: the window asks the backend for the audio (the backend holds the key), then adds the take
with `asset.add` and `voice.placeLine` in one transaction, so one undo removes it.

## AI tools

`describeCommandsAsTools(builtinCommands)` produces Anthropic-style tool definitions
(`name`, `description`, `input_schema` as JSON Schema) from the same zod payloads. Destructive tools
are flagged so the bridge asks for confirmation. Higher-level AI tools (e.g. "create a character from
a description") are written as functions that issue several commands inside one transaction; they never
touch the document directly.

The assistant (Phase 10, `apps/desktop/src/features/assistant/assistantTools.ts`) offers every
command except `asset.add` and `asset.relink` (they take file paths). Each call runs as
`editor.transaction(label, tx => tx.executeUnknown(command, input), { source: "ai", coalesceKey: runId })`,
so all changes of one request merge into one undo step; "Undo AI changes" undoes it while it is still the
newest step. A failed call (invalid payload, missing ID, integrity) changes nothing and goes back to
Claude as an error result with the zod issues. The user confirms before: any destructive command,
`script.setText` when a script exists, `voice.assign` when it replaces a voice, and
`generate_voiceover` (it spends ElevenLabs credits). A declined call goes back as "The user declined".
Claude Desktop and Claude Code reach the same `runTool` through the local MCP bridge (see
ARCHITECTURE §7), so their calls get the same validation, confirmations and undo grouping: one step
per chat message, or per burst of outside calls less than two minutes apart.

**Story plans (Phase 11).** `story.setPlan` (stores and links a plan) and `story.resetScene` (empties a
scene before a rebuild; destructive) are hidden from the assistant. The assistant calls `propose_story_plan`
or `propose_scene_rewrite`, which only open the review window; the user's Apply runs `applyStoryPlan`
(`packages/core/src/storyPlan.ts`) as two merged transactions, so one Ctrl+Z undoes the whole build.
