# Toonix project format (schema version 4)

The authoritative definition is `packages/core/src/schema.ts` (zod schemas; TypeScript types are
inferred from them). This document explains the shape and the rules behind it.

## Folder layout

```
My Story.toonix/            A project is a folder. The suffix is a convention, not a requirement.
  project.json              The document (this format). Small, human-readable, diffable.
  assets/
    images/   svg/   audio/   fonts/   generated/      Imported or generated files, content-hash named
  previews/                 Thumbnails, waveform peaks (rebuildable caches)
  autosaves/                autosave-<unix ms>.json: unsaved work only (deleted on save/discard)
  backups/                  project-<unix ms>.json: the file as it was before a save (last 10)
  versions/                 version-<unix ms>.json: named versions the user saved
  exports/                  Default export destination
```

A version file is `{"format":"toonix-version","name":"…","createdAt":<unix ms>,"document":"<project.json text>"}`.
Asset files are named by the first 24 hex digits of their SHA-256 (`assets/images/3fa1….png`).

Only `project.json` and `assets/` are required to open a project. Everything else can be regenerated,
so copying or zipping the folder moves the whole project. Asset paths in the document are relative POSIX
paths (`assets/images/3fa1….png`); absolute paths and `..` are rejected by the schema.

## Top-level document

```jsonc
{
  "format": "toonix-project",       // identifies the file
  "schemaVersion": 5,               // bumped on every incompatible change; see Migrations
  "id": "prj_…",
  "meta": { "name", "createdAt", "modifiedAt", "createdWith" },
  "settings": { "width": 1920, "height": 1080, "fps": 24, "backgroundColor": "#ffffff" },
  "assets":     { "<AssetId>": Asset },
  "characters": { "<CharacterId>": Character },
  "scenes":     { "<SceneId>": Scene },
  "sceneOrder": ["<SceneId>", …],    // story order, at least one scene
  "script": { "source": "…", "blocks": [ScriptBlock, …] },
  "narratorVoice": VoiceAssignment | null,
  "exportSettings": { "format", "scale", "quality", "includeAudio" }
}
```

## Rules

1. **Stable IDs.** Every entity has a prefixed random ID (`scn_`, `nod_`, `chr_`, `ast_`, `trk_`,
   `kfm_`, `clp_`, `bon_`, `aut_`, `auc_`, `scb_`, `prj_`) that never changes. A wrong-kind ID fails
   validation.
2. **Records plus order arrays.** Entities live in objects keyed by ID; order is stored separately
   (`sceneOrder`, `rootIds`, `children`, `audioTrackOrder`). Array positions are never identities.
3. **Units.** Lengths in project pixels, angles in degrees (clockwise, y down), colours `#rrggbb[aa]`,
   opacity 0–1. Animation time is in **integer frames** at `settings.fps`. Audio trim offsets are in
   seconds. Changing the frame rate will be a command that rescales every frame value (Phase 5).
4. **No secrets.** API keys and tokens are never stored in the project; voice assignments store only
   the provider's voice ID, display name and speech settings. The ElevenLabs key lives in the OS
   credential store (see ARCHITECTURE.md, Voices).
5. **Every load is validated**: JSON parse → migrations → schema → integrity checks
   (`parseProject`). A file that fails any step is not opened, and the error says why.

## Scenes and nodes

A `Scene` has `nodes` (record), `rootIds` (bottom-to-top drawing order), `camera`, animation `tracks`,
`audioTracks` + `audioTrackOrder`, `transitionIn`, `durationFrames`, `background` and `notes`.

Scenes play one after another in `sceneOrder`; a scene starts where the one before it ends.
`transitionIn` (`cut | fade | dissolve`, `durationFrames`) plays over the **first** frames of the
scene, mixing in the previous scene's last frame: a fade goes through black, a dissolve cross-fades.
The first scene's transition is ignored, a cut has length 0, and a transition never runs longer than
its scene. `camera` (`x, y, zoom, rotation`) is the centre of the view in page units; the default
(page centre, zoom 1, rotation 0) frames the whole page, and the story preview and export show the
scene through it (`cameraViewMatrix` in `core/story.ts`).

All nodes share: `id, name, parentId, transform, opacity, visible, locked`.
`transform` = `{ x, y, rotation, scaleX, scaleY, pivotX, pivotY }`, applied as
`translate(x,y) · rotate · scale · translate(−pivot)`; the pivot is in local units.

| `type`          | Extra fields                                                                    |
| --------------- | ------------------------------------------------------------------------------- |
| `group`         | `children: NodeId[]` (bottom to top)                                            |
| `rect`          | `width, height, cornerRadius, fill, stroke`                                     |
| `ellipse`       | `radiusX, radiusY, fill, stroke` (a circle is an ellipse with equal radii)      |
| `polygon`       | `points: [x0,y0,x1,y1,…], closed, fill, stroke` (open with two points = a line) |
| `path`          | `segments: (M/L/C/Q/Z)[]` (2–20 000, starts with M), `fillRule, fill, stroke`   |
| `text`          | `text, fontFamily, fontSize, fontWeight, align, lineHeight, maxWidth, fill`     |
| `image` / `svg` | `assetId, width, height`                                                        |
| `character`     | `characterId` — an instance of a library character                              |

Tree invariants (checked by `checkIntegrity`): a node with `parentId: null` is listed in `rootIds`;
otherwise its parent is a group that lists it in `children`; every node appears exactly once; no cycles.

## Animation

A `PropertyTrack` animates one property (`x, y, rotation, scaleX, scaleY, opacity`) of one target
(`node`, `camera`, `bone` or `instanceBone`). It holds `keyframes`, sorted by frame, at most one per
frame. Each keyframe's `easing` (`linear, step, easeIn, easeOut, easeInOut, cubicBezier`) shapes the
segment that starts at it. There is at most one track per target and property in a scene or clip.

- `node` targets an object (in a scene) or a part (in a clip).
- `bone` (`boneId`) targets a bone of the clip's character; its properties are a pose relative to the
  rest pose: `rotation` (added to the rest angle), `x`, `y` (offsets), `scaleX` (stretch) and `scaleY`.
- `instanceBone` (`nodeId`, `boneId`) poses a bone of a placed character in a scene; it overrides the
  character's clips for that property.

`AnimationClip {id, name, durationFrames, loop, tracks}`s are reusable track sets stored on a
character. A placed `character` node lists the clips it plays in `clips`: `ClipPlacement {id, clipId,
startFrame, durationFrames, speed (0.1–10), blendFrames}`. Placements are applied in start order; a
later one wins for the properties it animates and fades in over `blendFrames` from what is underneath.

## Characters

A `Character` is a reusable asset: its parts are nodes, structured exactly like a scene's
(`nodes`, `rootIds`), plus `bones`, `clips`, `tags`, `description` and an optional `voice`. A scene
shows it through a `character` node, so one character can appear in many scenes without copies. The
instance's transform places the character's origin (its anchor, by default the bottom centre of the
parts it was made from). A character's nodes may not include `character` nodes.

A `Bone` is `{id, name, parentId, x, y, length, rotation, minRotation, maxRotation, role,
boundNodeIds}`. `x`, `y` and `rotation` are relative to the parent bone (its base is the origin, its
direction the x axis); a root bone is relative to the character's anchor. `minRotation`/`maxRotation`
(degrees, or null) limit the posed angle. `role` (`hips, spine, chest, neck, head, upperArmL/R,
forearmL/R, handL/R, thighL/R, shinL/R, footL/R, tail`, or null) is the bone's job, used by motion
presets; each job is used at most once per character. `boundNodeIds` are the parts the bone moves
(rigid skinning); a part may be bound to one bone only, and a bound part inside a group overrides the
group's bone.

## Audio and script

`AudioTrack` (`role: dialogue | voiceover | music | sfx | ambient`, `volume`, `muted`, `solo`) holds
`AudioClip`s: `assetId, startFrame, inSec, outSec, gain, fadeInSec, fadeOutSec, scriptBlockId`.
The script is plain text (`script.source`, up to 500 000 characters) as the writer typed it, and
`script.blocks` is what Toonix read from it, one block per meaningful line in order:
`{id, kind: heading | action | dialogue | narration | note, text, speaker, characterId, sceneId,
direction, seconds}`. The text is the source of truth; the blocks are re-read from it on every edit
(`parseScript` in `core/script.ts`) and matched to the previous ones (`mergeBlocks`), so a line keeps
its ID, character and scene while it is being rewritten. `speaker` is the name as written;
`characterId` is the library character who plays it. `sceneId` on a heading is the scene it was made
into or linked to, and every line below it inherits it. A dialogue audio clip links back to its line
through `scriptBlockId`; deleting the line clears the link.

How lines are read (no screenplay format is required; plain prose is all action):

| Line                                                                | Reads as                                  |
| ------------------------------------------------------------------- | ----------------------------------------- |
| `Scene 2 — Park`, `INT. KITCHEN - NIGHT`, `# Park`                  | heading (scene "Park", "Kitchen - Night") |
| `Boy: Hello!`, `Boy (whispering): Hello` (name of up to four words) | dialogue with direction                   |
| `Narrator: …` / `Narration: …`                                      | narration                                 |
| `Action:`, `Dialogue:`, `Narration:` alone on a line                | sets how the next lines are read          |
| `(softly)` alone on a line                                          | direction for the next spoken line        |
| `// …`                                                              | note                                      |
| `[3s]`, `[0:04]`, `(3 seconds)` in a line                           | the line's timing in seconds              |

A clip covers `round((outSec − inSec) × fps)` frames from `startFrame` and plays only while its scene
does (it is cut at the scene's end). A track is heard when it is not muted and, if any track in the
scene is soloed, when it is soloed itself. Fades are linear and kept inside the clip
(`fadeInSec + fadeOutSec ≤ outSec − inSec`). Gain and volume are linear (1 = as recorded, up to 4).

### Voices

A `VoiceAssignment` (on a character as `voice`, and the project's `narratorVoice`) is `{provider:
"elevenlabs", voiceId, voiceName, settings}`, where `SpeechSettings` is `{modelId, stability,
similarity, style, speakerBoost, speed}`: model ID `^[a-z0-9_]{1,64}$`, stability / similarity /
style 0–1, speed 0.7–1.2. Defaults: `eleven_multilingual_v2`, 0.5, 0.75, 0, true, 1.

Generated speech is an ordinary audio `Asset` (in folder "Voices") whose `generated` field records
what made it: `{provider, voiceId, voiceName, text, scriptBlockId, settings, createdAt}`; imported
files have `generated: null`. Every take is kept, so a line can be compared with or switched back to
an earlier one. The take in use is the audio clip whose `scriptBlockId` is the line: dialogue goes on
a `dialogue` track named after the speaking character, narration on a `voiceover` track named
"Narrator". A line's first take starts 6 frames after the end of the earlier lines' clips in that
scene; a new take replaces the clip in place. The scene grows to fit.

Story-wide music that spans scenes still needs a project-level track list; it will come with a
migration rather than be forced into scenes. Until then, music is placed per scene.

## Migrations

`packages/core/src/migrations.ts` holds `MIGRATIONS[n]: (docV_n) => docV_n+1`, operating on raw JSON.
Loading applies every step from the file's version to the current one, then validates. Files from a
newer Toonix are refused with a clear message (never "best-effort" opened). Each schema bump must add
a fixture of the old version and a test that loads it.

| Step  | Change                                                                                          |
| ----- | ----------------------------------------------------------------------------------------------- |
| 1 → 2 | Placed `character` nodes get `clips: []`; bones get `minRotation`, `maxRotation`, `role` = null |
| 2 → 3 | Script blocks get `speaker` and `seconds: null`; `script.source` is written from the blocks     |
| 3 → 4 | Voice assignments get default `settings`; assets get `generated: null`                          |
| 4 → 5 | `storyPlan` is added (null)                                                                     |

## Story plan (schema v5)

`storyPlan` is `null` or a `StoryPlan`: title, logline, beats, `cast` (name, kind, colours, `characterId` once
built) and `scenes` (key, title, duration, setting, camera, placements, props, actions, dialogue, sound
needs, `sceneId` and `fingerprint` once built). The fingerprint hashes a scene's nodes, tracks, camera and
background (not audio) so Toonix can tell when a built scene was edited by hand. Script sections made from a
plan start with a `// toonix-plan: <key>` note under a heading.
