# Development status

_Last updated: 2026-12-20. Current phase: **11 complete — Phase 12 next** (phases run back to back at the user's request)._

## Phase 11 — AI story-to-animation workflow ✅

The assistant (or the user, from a blank plan) writes a **story plan**: title, cast, scenes with setting,
camera, props, actions, dialogue and sound needs. The plan opens in a review window. Nothing is built until
the user presses Apply, and then it is built with ordinary commands, so manual editing and undo work as
everywhere else.

### Done and verified

| Item                | Evidence                                                                                                                                                                                                                                                                                                                            |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan format         | `StoryPlan` zod schema (`packages/core/src/schema.ts`): keys unique, every reference (cast, props, actions, dialogue) resolves, action times inside the scene. Stored in the project as `storyPlan` (schema v5, migration 4 → 5)                                                                                                    |
| Review window       | Editable title, logline, beats, cast cards ("In your library" / "Will be drawn"), scene cards with camera, placements, props, actions, dialogue and sound needs; reorder, remove; badges New / Will be rebuilt / Already built / Edited by hand; "Redo with the assistant" per scene. Apply is disabled while the plan has problems |
| AI tools            | `propose_story_plan`, `propose_scene_rewrite`, `get_story_plan`. They only fill the review window. The commands `story.setPlan` and `story.resetScene` are hidden from the assistant, so a plan always goes through review. Tool schemas are object-only, with no `$ref`, under 20k characters (tested)                             |
| Building            | `applyStoryPlan` builds new scenes: backdrop preset, characters drawn from shapes with a skeleton, motion clips on demand, props, actions as keyframes, dialogue as script lines with timings, camera framing, empty audio tracks for sound needs, transitions. Two merged transactions = one undo step                             |
| Re-applying         | Only new scenes and scenes whose plan changed are rebuilt in place; other scenes are untouched. Scenes edited by hand (fingerprint mismatch) ask for confirmation first. A scene dropped from the plan stays in the project. Existing characters are reused by id or name                                                           |
| User work preserved | The script gets one `// toonix-plan: <key>` section per scene; the user's own script text is kept. Voicing lines does not count as a hand edit                                                                                                                                                                                      |
| Project format      | Schema v5 with `storyPlan`; `scene.delete` unlinks plan scenes                                                                                                                                                                                                                                                                      |

### Checks at close

- `pnpm check`: clean (core 135, engine 39, desktop 107 tests; Rust tests and clippy).
- `pnpm e2e`: 44/44 (needs a warm Vite cache or `E2E_TIMEOUT_S=240`; the first run after clearing the cache is slow).
- `pnpm e2e:real`: see the note at the end of this section.

### Known limitations

- **Lip-sync is not implemented.** A generic "talk" motion plays while a line is spoken; it is not synced to the audio.
- The camera is a fixed framing per scene; camera keyframes are not editable in this version, so plans cannot move the camera.
- Characters and backdrops are simple shapes (person, animal; five backdrop presets). Plans are a fast first draft to edit, not finished art.
- The draft plan lives in memory until applied; "Keep for later" does not survive closing the project. The applied plan is saved in the project.
- Not tried against a live AI model: the flow is tested with scripted tool calls (unit, UI and real-app tests).

## Phase 10 — Claude AI creative assistant ✅

An assistant panel (Ctrl+J) whose tools are generated from the project's commands: typed, validated, one
undo step per request, with confirmation for destructive actions. Chat routes: the user's own Anthropic key
(OS credential store), another OpenAI-compatible service (`llm.rs`), or the user's installed Claude Code.
Claude Desktop and Claude Code can also drive the open project through the local MCP bridge
(`toonix --mcp-stdio`). The assistant has no filesystem or shell access. See ARCHITECTURE §7 and COMMAND_SYSTEM.

Known limitations: Claude Desktop was not tried; the Claude Code route is for the user's own use; no live
model was used in the automated tests.

## Phase 9 — ElevenLabs voice integration ✅

### Done and verified

| Item                       | Evidence                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API key and secure storage | Settings → Voices takes the user's own ElevenLabs key (password field). Rust stores it in the OS credential store (Windows Credential Manager via `keyring`); the window only ever gets "saved, ending in 1234". Remove asks first. Verified in the real app with a throwaway credential entry, which the test then deletes                                    |
| Connection test and usage  | Test connection (and saving a key) calls the subscription endpoint and shows the plan, characters used / limit / left and the reset date. A refused key shows the provider's message                                                                                                                                                                           |
| Voice browsing and preview | The voice dialog lists the account's voices (sorted, labels such as gender · age · accent), with search and a reload. Samples are downloaded by Rust from ElevenLabs' sample hosts only (no key sent) and played from a `blob:` URL                                                                                                                            |
| Assignment                 | A voice chip per cast character and for the narrator (shown when the script has narration) opens the dialog; Use this voice / Remove voice (`voice.assign`)                                                                                                                                                                                                    |
| Speech settings            | Model (Multilingual v2, Turbo v2.5, Flash v2.5), stability, similarity, style, speed, speaker boost, Defaults (`voice.updateSettings`); kept when the voice changes                                                                                                                                                                                            |
| Generation                 | A spoken line's Voice card: Generate voice → Rust validates the request, calls text-to-speech (MP3 44.1 kHz 128 kb/s), stores the file in `assets/audio/` (sniffed, size-limited, content-hashed). The window measures it, adds the asset (folder "Voices", with what made it in `generated`) and puts it on the timeline (`voice.placeLine`) in one undo step |
| Timeline placement         | Dialogue goes on a dialogue track named after the character, narration on a "Narrator" voiceover track, in script order with a 6-frame gap; the scene grows to fit. Verified in the real app: WebView2 decodes the generated MP3, the clip is saved with its line link                                                                                         |
| Regenerate and takes       | Regenerate makes a new take that replaces the line's clip in place; every take stays, playable, with the one in use marked "On timeline" and any other one usable again (Use)                                                                                                                                                                                  |
| Voice all lines            | Voices every line that can be voiced and has no take yet, in order, with progress and Stop; stops at once on a refused key, used-up quota or no connection, and reports failed lines                                                                                                                                                                           |
| Errors and feedback        | Each line explains what it still needs (a character, a voice, a scene, the key — with an Add key button). Provider errors map to auth / rate_limited / network / provider / not found / invalid input with the provider's own message                                                                                                                          |
| Provider abstraction       | `voice.rs` dispatches through a `Provider` enum (`parse`, key name, account, voices, speech); the project and commands store `provider`                                                                                                                                                                                                                        |
| Security                   | Key only in the `xi-api-key` header over HTTPS (rustls), never returned to the window, never in errors, logs or project files (real e2e scans every project file). Release builds cannot be pointed at another host; the debug-only overrides accept only `http://127.0.0.1:`                                                                                  |
| Project format             | Schema v4: speech settings on voice assignments, `generated` on assets; migration 3 → 4                                                                                                                                                                                                                                                                        |

### Checks at close

- `pnpm check`: clean.
- `pnpm test`: core 125, engine 39, desktop 88. `pnpm test:rust`: 48 (including a local mock HTTP server for text-to-speech, voices and account, and error mapping).
- `pnpm e2e`: 42/42. New: the voice dialog lists voices and fits the window; a narration line with a narrator voice can be voiced.
- `pnpm e2e:real`: 33/33 against a local mock ElevenLabs server (debug-only URL and credential-store overrides): key saved and tested, sample fetched, two takes generated and decoded, saved and surviving a crash and reopening, key in no project file; the test key is removed from Credential Manager afterwards (checked with `cmdkey /list`).
- The earlier rectangle-step flake is explained: the canvas re-fit its zoom in the middle of the drag (the layout was still settling after the audio drop), so the rectangle was drawn elsewhere. The test now waits until the page stops moving before drawing; passed every run since (6).

### Known limitations

- **Lip-sync is not implemented.** No speech alignment, phonemes/visemes or mouth animation yet; generated speech is audio only.
- Not tried against the live ElevenLabs service (no key here); requests follow ElevenLabs' documented API and are tested against a mock server.
- The line's direction ("whispering") is not sent to the provider; only the text and speech settings are.
- Only the account's own voice list (`/v1/voices`); no Voice Library search, cloning or voice design.
- Generated takes are kept even when unused; Remove unused assets in the library cleans them up.

## Phase 8 — Audio studio and manual audio editing ✅

### Done and verified

| Item               | Evidence                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Import and preview | Audio files import as before (WAV, MP3, OGG and the other formats WebView2 decodes; length measured from the file). The preview dialog shows the waveform above a player                                                                                                                                                                                                                                      |
| Waveforms          | Each file is decoded once with Web Audio through the `toonix:` protocol and summarised (loudest sample per 1/200 s); clips draw the trimmed part, scaled by gain. Verified in the real app (WebView2 decodes the imported WAV)                                                                                                                                                                                |
| Tracks             | Several audio tracks per scene: dialogue, voiceover, music, sound effects, ambience. Add (menu), rename (double-click), change kind, reorder, delete (confirmed when it has clips), mute and solo toggles, volume                                                                                                                                                                                             |
| Clips              | Drag from Assets (or drop files from the computer) onto the timeline: onto a track, or a new track of the kind the file name suggests. "Add to timeline at playhead" in the asset menu. Move by dragging (onto another track too), with snapping to the playhead and clip edges; trim either end; split at the playhead (S); duplicate (Ctrl+D); delete; nudge with arrow keys. Each gesture is one undo step |
| Volume and fades   | Clip volume and fade in/out in the inspector, or by dragging the fade handles at the clip's top corners; fades are drawn on the clip and shrink to fit a trim                                                                                                                                                                                                                                                 |
| Sync               | `core/audio.ts` turns a scene or the whole story and a frame into cues (mute/solo applied, clips cut at the scene's end). Scene playback plays the scene's audio from the playhead; story playback plays every scene's audio back to back; a loop, a story seek or an audio edit while playing restarts the sound in place; pause stops it                                                                    |
| Commands           | `audio.addTrack`, `updateTrack`, `deleteTrack`, `reorderTrack`, `addClip`, `updateClip`, `splitClip`, `duplicateClip`, `deleteClips`, with trims checked against the file's length                                                                                                                                                                                                                            |
| Project format     | No schema change: audio tracks and clips (Phase 0 schema) now get filled in. Clips keep references to audio assets; deleting a used asset is refused                                                                                                                                                                                                                                                          |

### Checks at close

- `pnpm check`: clean.
- `pnpm test`: core 120, engine 39, desktop 83. `pnpm test:rust`: 42.
- `pnpm e2e`: 40/40 (unchanged; the headless harness has no audio files to decode).
- `pnpm e2e:real`: 27/27. New: a sound dragged onto the timeline becomes a clip and WebView2 decodes its waveform; the clip and its file reference are saved in `project.json` and survive reopening.
- Flakiness: during this phase the real e2e's rectangle step (right after the new audio drop) failed in 2 of about 9 runs, drawing nothing visible. The cause was not pinned down; the step now presses Escape, waits for the layout to settle and polls for the pixel, and passed 6 runs in a row after that. It saves a screenshot (`r0b-rect-failed`) if it fails again.

### Known limitations

- Waveforms are kept in memory only: a long file is decoded again after reopening the project, and decoded audio stays in memory while the project is open.
- Scrubbing the playhead is silent; sound plays only during playback.
- The picture runs on its own clock and the sound on the audio clock, started together; over a long scene they can drift by the audio output latency (tens of milliseconds).
- Audio belongs to scenes. Music spanning several scenes needs a clip per scene until project-level tracks arrive.
- No mixer view, meters, pan, or clip speed. Export mixing comes with the export phase.

## Phase 7 — Story studio and multi-scene management ✅

### Done and verified

| Item            | Evidence                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Story workspace | Title-bar tabs Story and Animation. Scene cards, the selected scene's settings, the script editor, the script breakdown, the story preview and the story strip on one screen                                                                                                                                                                                                                                   |
| Scene manager   | Create, duplicate (`scene.duplicate`: nodes, tracks, clip placements and audio with new IDs), delete (confirmed), reorder (drag the grip, Alt+↑/↓, context menu), rename (F2), length and background, open in Animation. Header shows the scene count and story length                                                                                                                                         |
| Transitions     | Cut, fade through black, dissolve, with a length, played over the start of the incoming scene (`scene.update` `transitionIn`). Shown on cards and on the story strip                                                                                                                                                                                                                                           |
| Camera          | Per-scene centre, zoom and rotation (`scene.update` `camera`), shown as a dashed amber frame on the Animation canvas and used by the story preview. "Frame the whole page" resets it                                                                                                                                                                                                                           |
| Script          | Free text is primary (`script.source`); it is read into headings, action, dialogue, narration and notes with speaker, direction and timing (`parseScript`). Screenplay format is optional: prose is action, `Name: line` is dialogue, `# Park` or `INT. …` start scenes, `Action:` / `Dialogue:` set the mode. Lines keep their IDs, characters and scenes while rewritten (`mergeBlocks`)                     |
| Script tools    | "Make N scenes" (`script.createScenes`: one scene per unlinked heading, named from it, as long as its lines), cast list with character assignment and New character, line editor (kind, timing, speaker, direction, text, heading's scene) that rewrites the script line (`script.updateLine`), "Open its scene" jumps to the scene in Animation at its dialogue audio if any. The breakdown follows the caret |
| Story playback  | `storyTimeline` / `storyMomentAt` (core), `storyPicture` (engine). The preview draws the story frame through the camera with transitions; the strip scrubs and plays (Shift+Space); status bar shows "scene N of M" and the story time                                                                                                                                                                         |
| Navigation sync | The story playhead is derived from the active scene and its playhead, so the strip, preview, timeline and status bar always agree                                                                                                                                                                                                                                                                              |
| Project format  | Schema version 3 with a migration from version 2 (script source written from the blocks; `speaker`, `seconds`). Integrity checks unique block IDs and that linked characters and scenes exist                                                                                                                                                                                                                  |

### Checks at close

- `pnpm check`: clean.
- `pnpm test`: core 110, engine 39, desktop 77. `pnpm test:rust`: 42.
- `pnpm e2e`: 40/40. New: the script is read into lines while typed; Make scenes adds a scene per heading, named from it; the story preview draws the page; the story strip moves the playhead into the last scene.
- `pnpm e2e:real`: 24/24. New: the script, its scenes and its cast are saved in `project.json` and survive reopening.

### Known limitations

- Transitions are cut, fade and dissolve only (no wipes or slides), and the camera is static per scene; animating the camera over time comes with the camera track work in a later phase.
- The script editor is a plain text area (no syntax colouring inline); the breakdown beside it shows how each line was read.
- Story-wide music spanning scenes still has no home; audio stays per scene until Phase 8 decides.
- Character placement in a scene is done in the Animation workspace (the Story workspace lists who is placed).

## Phase 6 — Character rigging and advanced animation ✅

### Done and verified

| Item            | Evidence                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bones           | `Bone {name, parentId, x, y, length, rotation, minRotation, maxRotation, role, boundNodeIds}`, placed relative to the parent bone (a root bone relative to the character's anchor). `core/rig.ts`: bone world matrices with cycle-safe ordering, rest and posed. Integrity check refuses cycles, inverted limits, a job used twice and a part bound to two bones                                     |
| Rig commands    | `bone.create` (snaps onto the parent's tip), `bone.update`, `bone.setParent` (keeps the bone where it is, refuses cycles), `bone.delete` (children move up to the surviving parent; their parts go too), `bone.bind`, `bone.unbind`, `rig.autoBind` (each unbound part to the nearest bone), `rig.addSkeleton` (Person with 16 bones and limits, or Four-legged, fitted to the drawing and attached) |
| Skinning        | Rigid: each part follows the bone it (or its nearest bound group) is attached to; a child bound to another bone overrides its group's bone. Re-placing the skeleton at rest does not move the drawing                                                                                                                                                                                                |
| Clips           | `AnimationClip` per character with its own bone and part tracks, length and loop. `clip.create` (blank or from a motion), `clip.update`, `clip.duplicate`, `clip.delete` (removes its uses, confirmed). Looping clips wrap and close smoothly                                                                                                                                                        |
| Motion presets  | Idle, walk, run, jump, sit, wave, point, talk (moves parts named mouth/lips/jaw), blink (parts named eye), surprised. Bones are found by job (hips, upper arm…), scaled to the skeleton's size and to the project frame rate; missing jobs are listed in a toast                                                                                                                                     |
| Clips in scenes | `clip.place`, `clip.updatePlacement`, `clip.removePlacement`: a placed character plays clips from a scene frame with length, speed (10–1000%) and blend-in. Later clips win for the properties they animate and ease in from what plays underneath. Bars in the timeline: drag to move, drag the end to resize, right-click for blend/speed/remove or to add a clip on an empty lane                 |
| Posing          | Drag a bone to rotate it (Shift snaps to 15°), drag a root's joint to move it, or turn on Follow-through and drag a tip: CCD inverse kinematics bends the bone above, within the bend limits. In a clip every change keys the frame; in a scene, _Pose bones_ on the selected placed character keys `instanceBone` tracks that override its clips                                                    |
| Character modes | Bar over the canvas: Parts (draw), Bones (Bone tool B, skeleton panel, bone inspector: name, job, attached-to, rest length/angle/position, bend limits, a checklist of the parts it moves, delete), Animate (clip picker, New clip menu, Follow-through, pose inspector with keyframe diamonds, clip panel). The timeline switches to the open clip with bone rows before part rows                  |
| Project format  | Schema version 2 with a migration from version 1 (`clips: []` on placed characters; null limits and job on bones). Retiming the frame rate covers placements                                                                                                                                                                                                                                         |
| Rendering       | `evaluateScene` poses placed characters from their clips and scene bone tracks, and a character being edited from its open clip (rest in Parts and Bones). Bones draw as tapered shapes with joints, the selected bone's parts outlined, and an IK ring on the dragged tip                                                                                                                           |

### Checks at close

- `pnpm check`: clean.
- `pnpm test`: core 100, engine 36, desktop 73. `pnpm test:rust`: 42.
- `pnpm e2e`: 36/36. New: Add skeleton builds a 16-bone person; the Jump clip changes the drawn character between clip frames (screenshot comparison); the clip plays on the placed character and shows as a timeline bar.
- `pnpm e2e:real`: 22/22. New: the rig, its clip and its use in the scene are saved in `project.json`; after reopening and saving again they are intact.

### Known limitations

- Skinning is rigid (each part follows one bone). Mesh deformation and weighted skinning were investigated and left out: they need a triangulated mesh per part, which vector parts do not have yet.
- Facial controls are part tracks (mouth and eye scale) driven by presets; there is no dedicated face rig or state machine. Clip blending is a cross-fade per property, not a full blend tree.
- Motion presets are side-view and assume the character faces right; flip the character to face left.
- IK solves two-bone chains from the dragged tip; there are no pinned IK targets that persist over time.

## Phase 5 — Timeline and manual keyframe animation ✅

### Done and verified

| Item                    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Interpolation           | `core/animation.ts`: cubic-bezier solver (Newton + bisection), linear, ease in, ease out, ease in and out, step (hold), custom curve. `valueAt` holds the first value before the first keyframe and the last after the last one. Fractional frames allowed                                                                                                                                                                                                                      |
| Keyframe commands       | `keyframe.set`, `animation.setValues` (keys animated properties at a frame and sets static values for the rest; auto-key starts a track and keeps the old value at frame 0), `keyframe.delete` (an emptied track leaves the last value), `keyframe.move` and `keyframe.duplicate` (replace whatever is at the target frame), `keyframe.setEasing`, `keyframe.setValue`, `track.delete` (keeps the value at a frame). Locked objects, bad values and frames before 0 are refused |
| Frame rate              | `project.updateSettings` accepts `fps`. Scene lengths, keyframes, transitions, audio clip starts and clip tracks are retimed so they keep their timing in seconds (`retime: false` keeps the frame numbers). Timeline header has a frame rate picker                                                                                                                                                                                                                            |
| Evaluation              | `evaluateScene(space, { frame })` applies tracks before gesture overrides, so the canvas, hit testing, snapping and the transform box all see the scene at the playhead                                                                                                                                                                                                                                                                                                         |
| Editing at the playhead | Moving, resizing, rotating, nudging and aligning on the canvas, and Inspector edits, all go through `animation.setValues`: animated properties get a keyframe at the current frame, the rest change statically. Auto-key (red frame round the canvas) keys every changed property                                                                                                                                                                                               |
| Timeline                | Transport (first/previous key/play/next key/last), timecode, frame field, loop, auto-key, onion skin, add keyframes (K). Ruler in seconds that switches to frame numbers when zoomed in; scrub by dragging it. One track per object in layer order with a summary of its keyframes; expand to Position X/Y, Rotation, Scale X/Y and Opacity rows with live values and keyframe toggles. Easing segments between keyframes (dashed for hold)                                     |
| Keyframe editing        | Click, Shift/Ctrl-click and marquee selection; drag to move by whole frames; Alt-drag copies; double-click jumps to the keyframe; Delete removes; right-click for easing, custom curve…, duplicate at playhead, delete. Custom curve dialog with draggable (and keyboard-movable) handles, presets and number fields                                                                                                                                                            |
| Zoom, scroll, sizing    | Ctrl+wheel zooms around the cursor, zoom buttons and fit; native horizontal and vertical scrolling with sticky names and ruler; resizable names column (drag or arrow keys); compact/normal/tall rows. Saved per user (`toonix.timeline.v1`)                                                                                                                                                                                                                                    |
| Playback                | Clock-driven (elapsed time × fps), so it keeps the frame rate on any display and drops frames rather than slowing down. Loops or stops at the end; follows the playhead; stops when the scene changes, a character opens or the project closes. Shift+Space anywhere, Space in the tracks                                                                                                                                                                                       |
| Inspector               | Transform fields show values at the playhead, each with a keyframe diamond (grey = not animated, outline = animated, filled = keyframe here)                                                                                                                                                                                                                                                                                                                                    |
| Onion skin              | The animated selection (or the whole scene) two steps before (warm tint) and after (cool tint) the playhead, every 1, 2 or 4 frames. Hidden during playback                                                                                                                                                                                                                                                                                                                     |

### Checks at close

- `pnpm check`: clean.
- `pnpm test`: core 85, engine 32, desktop 71. `pnpm test:rust`: 42.
- `pnpm e2e`: 33/33. New: K plus a drag at frame 48 makes two keyframes; scrubbing to frame 24 draws the object halfway (pixel check); playback runs at 23 fps against a 24 fps target, measured in the page.
- `pnpm e2e:real`: 20/20. New: keyframes are saved as property tracks in `project.json`.

### Known limitations

- Keyframes animate objects in scenes only. A character's parts are animated through bones and clips in Phase 6.
- Grouping, ungrouping or reparenting an animated object keeps its keyframe values, which are in the old parent's space.
- Each keyframe has one easing curve (for the segment after it). There are no separate in/out handles and no graph editor.
- No audio scrubbing yet (Phase 8).

## Phase 4 — Vector drawing and character creation ✅

### Done and verified

| Item               | Evidence                                                                                                                                                                                                                                                                                                                                                                |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Path model         | `core/paths.ts`: anchors with in/out handles ↔ M/L/C/Q/Z segments, exact bounds, flattening, de Casteljau point insertion, nearest point on a path, RDP simplification and Catmull-Rom smoothing for freehand. Paths are capped at 20 000 segments and must start with M                                                                                                |
| Pen + pencil       | Pen (P): click for corners, drag for smooth points, click the first point to close, Enter/Esc/double-click to finish, Backspace removes the last point. Pencil (N): freehand, smoothed on release. Both stay active for the next stroke. Stroke colour/width and fill for closed shapes come from the tool's Inspector section (persisted per user). Polygon moved to Y |
| Point editing      | Double-click (or Enter) a path or polygon: drag anchors (Shift adds to the selection) and handles; double-click a point to toggle corner/smooth, or the path to insert a point; Delete removes points. One undo step per drag. Rect/ellipse/polygon → path keeps the object's ID                                                                                        |
| Stroke + fill      | Fill/stroke colours with alpha, stroke width, corners (join), line ends (cap), overlaps (non-zero / even-odd holes). Holes render with Pixi `cut()`                                                                                                                                                                                                                     |
| Colour picker      | Saturation/brightness square, hue and opacity sliders (keyboard-operable), hex entry, 16 swatches and recent colours (`toonix.recentColors.v1`). Commits once on release                                                                                                                                                                                                |
| Copy / cut / paste | Ctrl+C/X/V and context-menu Paste here. In-app clipboard of node subtrees with fresh IDs on paste; repeated pastes step 20 px; works between scenes and into or out of characters. `node.paste` validates assets, characters and nesting                                                                                                                                |
| Import             | PNG/JPG/SVG import from Phase 2. New: "Convert to editable shapes" turns an SVG into a group of paths (`engine/svgImport.ts`: all path commands incl. arcs, transforms, viewBox, inherited style, named/hex/rgb colours); gradients, text and embedded images are reported as skipped                                                                                   |
| Node spaces        | Every node command takes a scene ID **or a character ID**, so all drawing, grouping, arranging, layers, paste and undo work the same inside a character                                                                                                                                                                                                                 |
| Characters         | `character.create/update/delete/duplicate/fromNodes/detach`. Make character (Inspector, context menu) moves the selected parts into a new library character with its anchor at their bottom centre and places it where they were. Parts keep their IDs and stay separately selectable. Characters cannot contain characters                                             |
| Character editing  | Double-click a placed character (the part under the cursor is selected) or open it from the library. The canvas shows only the character around its anchor cross, with an "Editing …" bar and Done. Layers lists its parts. Changes show in every scene that uses it                                                                                                    |
| Library            | Characters tab: thumbnails drawn from the parts (`engine/svgExport.ts`), search by name/tag, place in the scene (+ button or drag onto the canvas), rename (F2), duplicate, delete with confirmation and usage count. Name, description and tags in the Inspector                                                                                                       |
| Break apart        | Turns a placed character back into a plain group of copies, keeping its transform and animation                                                                                                                                                                                                                                                                         |

### Checks at close

- `pnpm check` (typecheck, lint, format, Rust lint and tests): clean.
- `pnpm test`: core 77, engine 30, desktop 64. `pnpm test:rust`: 42.
- `pnpm e2e` (headless Chromium, WebGL via SwiftShader): 30/30. New pixel checks: a filled pen shape, the same shape after Make character, character editing, and Done back to the scene.
- `pnpm e2e:real` (real Tauri exe in WebView2): 19/19. New: a character made from a drawn rectangle renders, and `project.json` saves the character library and the placed instance.

### Known limitations

- The clipboard is inside Toonix only. It does not use the system clipboard, so it cannot paste between Toonix windows or into other apps.
- SVG conversion flattens gradients to nothing and skips text, embedded images, masks and filters (it says what was skipped). Strokes scale with the drawing.
- Characters cannot contain other characters. Bones and rigs are Phase 6.
- Several selected objects still have no resize or rotate handles.
- The pivot is shown but cannot be dragged yet.

## Phase 3 — Custom scene graph and rendering engine ✅

### Done and verified

| Item                          | Evidence                                                                                                                                                                                                                                                        |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Engine package                | `packages/engine`: `evaluateScene()` resolves every node to a world matrix, opacity, visibility, lock state and local bounds. PixiJS v8 is only the drawing backend (`@toonix/engine/pixi`, `PixiSceneView`): one display object per node ID, redrawn on demand |
| Geometry + structure commands | `core/geometry.ts` (matrices, bounds). New undoable commands: `node.setProps`, `node.reorder`, `node.move` (reparent keeping world position), `node.group`, `node.ungroup`, `node.duplicate` (copies animation tracks with fresh IDs). Locked nodes are refused |
| Camera                        | Zoom 2%–6400% around the cursor (Ctrl+wheel, Ctrl+=/−), wheel/middle-drag/Space/Hand-tool pan, fit (Shift+1), 100% (Shift+0), zoom to selection (Shift+2). Zoom shown in the status bar, which opens the View menu                                              |
| Selection                     | Click, Shift-click, marquee, Ctrl+A, Escape. Clicking selects the top-level object; double-click/Enter enters a group, Escape leaves it. Shape-precise hit testing; hidden and locked objects are skipped                                                       |
| Transform                     | Move (Shift locks the axis), 8 resize handles (Shift keeps the aspect, Alt resizes from the centre), rotate outside a corner (Shift snaps to 15°). Live preview, one undo step per gesture. Arrow keys nudge (Shift ×10), merged into one undo step             |
| Snapping + guides             | Snaps to page edges/centre and other objects' edges/centres with red guides; optional grid snap. Ctrl turns it off during a drag. Grid (10–100 px) and safe areas from the View menu                                                                            |
| Creation tools                | Tool rail + V/H/Z/R/O/L/P/T: rectangle, ellipse, line, polygon (click points, Enter or click the first point), text typed on the canvas. A single click makes a default-sized shape                                                                             |
| Images + SVG                  | Rendered from the project folder through the `toonix:` protocol (SVG rasterised at 2×), with a placeholder while loading or missing. Drag-and-drop lands where it is dropped                                                                                    |
| Z-order + grouping            | Ctrl+G / Ctrl+Shift+G, bring forward/backward/front/back (Ctrl+[ ] combos), duplicate Ctrl+D. Align left/centre/right/top/middle/bottom (to the page for one object)                                                                                            |
| Layers panel                  | Tree with disclosure, drag to reorder or drop into a group, inline rename (double-click/F2), context menu (rename, duplicate, group, ungroup, order, hide, lock, delete)                                                                                        |
| Inspector                     | Transform (X, Y, W, H, rotation, opacity, scale), appearance (fill/stroke toggles and colours, stroke width, corner radius, closed polygon), text (size, weight, line height, wrap width, alignment, colour), arrange buttons                                   |

### Checks at close

- `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm lint:rust`: clean.
- `pnpm test`: core 59, engine 19, desktop 53. `pnpm test:rust`: 42.
- `pnpm e2e` (headless Chromium with real WebGL via SwiftShader): 26/26, including pixel checks that the dropped SVG, a drawn rectangle and a polygon are rendered.
- `pnpm e2e:real` (the real Tauri exe in WebView2): 18/18, including a pixel check that the placed PNG is drawn from the project folder and a drawn rectangle renders.

### Known limitations

- Several selected objects can be moved, aligned and arranged, but resize/rotate handles appear for a single object only.
- Group opacity multiplies down to the children instead of compositing the group as one layer.
- SVGs are rasterised at 2× and get soft at very high zoom.
- Characters are not drawn until Phase 4. Copy/paste arrives in Phase 4.
- The colour field ignores alpha. The pivot is shown but cannot be dragged yet.
- Text uses the system font stack (Inter is not bundled), so line widths can differ slightly between machines.

## Phase 2 — Project engine and local storage ✅

### Done and verified

| Item                       | Evidence                                                                                                                                                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Autosave + save status     | `app/autosave.ts`: writes `autosaves/autosave-<ms>.json` 2 s after edits pause (at least every 30 s), keeps 3. Title bar shows "Unsaved changes · autosaved" with the time in the tooltip. Undoing back to the saved state drops the autosaves         |
| Recovery                   | On open, a newer readable autosave offers "Recover unsaved changes?" (Recover / Discard changes). Recovered work opens marked unsaved. Damaged autosaves are skipped. Verified by killing the real app and relaunching it                              |
| Backups                    | Before each save the previous `project.json` goes to `backups/project-<ms>.json` (one per 5 min, last 10). A failed backup never blocks the save                                                                                                       |
| Versioning                 | Version history dialog (Ctrl+Shift+H, app menu): save a named version, restore (asks first, and saves "Before restoring …" so restore is undoable), delete. Backups are listed too. Migrated projects get "Before upgrade from format N" automatically |
| Asset import               | Import… (Ctrl+I), OS file drop anywhere on the window, or drop onto the page to import and place. PNG, JPEG, GIF, WebP, SVG, WAV, MP3, OGG, FLAC, TTF/OTF/WOFF/WOFF2. Type comes from the file's bytes, not its name; size limits per kind             |
| Safe, deduplicated storage | Files are streamed through SHA-256 and copied to `assets/<kind>/<hash>.<ext>`; the same content is stored once and reused in the document. SVGs with scripts are refused. Image size from the file header, audio length measured                       |
| Asset browser              | Assets tab: search, kind filter, folders, thumbnails, preview dialog (image / audio player / font sample), rename (F2), move to folder, remove (refused with the places listed when in use), remove unused, clean up unreferenced files on disk        |
| Drag into scenes           | Pointer drag from the library onto the page places the asset where it is dropped (centred), selected, one undo step                                                                                                                                    |
| Asset references           | `assetUsage` tracks scenes, audio clips and characters. Deleting an asset in use is refused atomically. Missing files are detected on open and after restores: banner, placeholder on canvas, "Find missing file…" relinks (same kind only)            |
| Project file access        | `toonix:` protocol serves only `assets/` and `previews/` of the open project (canonicalised, no symlink escape, Range support, CORS only for the app's own origin). `project.json` and everything else answer 403                                      |
| Migration framework        | Unchanged from Phase 0, now with an automatic pre-upgrade version on open                                                                                                                                                                              |

### Checks at close

- `pnpm check`: all pass. Tests: core **49**, desktop **39** (11 new asset/storage flows: import + dedupe + undo, import errors, drag onto canvas, context menu, rename, remove unused, missing-file banner, autosave timing, recovery Recover / Discard, "Don't save" drops autosaves, version save/restore), Rust **42** (sniffing, size limits, unsafe SVG, hashing/dedupe, protocol path safety + Range + CORS, backups, autosave pruning, recovery, versions, cleanup).
- `pnpm e2e` (headless Chromium): **18/18**, adds Ctrl+I import, thumbnail, drag ghost, drop centred on the page (0.0 px off), version save.
- `pnpm e2e:real <toonix.exe>` drives the **built desktop app** through WebView2 DevTools: **17/17**. Real OS-drop event with a PNG, SVG, WAV and a scripted SVG (refused); files copied by hash and byte-identical; thumbnails and audio length via `toonix:`; `project.json` refused by the protocol; drag onto the canvas; save writes assets + nodes + backup; named version on disk; autosave; kill → relaunch → recovery (3 scenes, marked unsaved); save clears autosaves; deleted asset file flagged on reopen.

### Known limitations

- The canvas preview of image/SVG objects is an interim DOM layer; the real renderer replaces it in Phase 3. There are no width/height fields in the inspector yet (Phase 3).
- Audio assets are importable and previewable but are not on the timeline until Phase 8. Fonts are importable but text cannot use them until text styling (Phase 3/4).
- Library → canvas drag uses pointer events, because Tauri's OS file drop disables HTML5 drag and drop in the webview on Windows.
- The recent-projects list is shared app data, so `e2e:real` removes its test project from it when it finishes.
- Undo history is still per session.

## Phase 1 — Production desktop shell ✅

### Done and verified

| Item                                   | Evidence                                                                                                                                                                                                                                                                                  |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frameless window with custom title bar | Drag region, minimize / maximize-restore / close (close goes through the unsaved-changes guard); min size 1024 × 640. Seen rendering in the real window on Windows 11, maximized with the restore icon                                                                                    |
| Home / project library                 | Welcome empty state; recent projects grid with page-shaped thumbnails, "Folder not found" state, context menu (Open, Remove from recent)                                                                                                                                                  |
| Project creation (real)                | New project dialog (name, format preset, frame rate, location) → Rust `project_create` writes `project.json` + `assets/{images,svg,audio,fonts,generated}`, `previews`, `autosaves`, `backups`, `exports`. Verified on disk: `Documents\Toonix\Untitled project\`                         |
| Project opening (real)                 | Open… (native folder picker from Rust), Import… (copies a project folder), recent list. Opening validates through `parseProject`; corrupted files get an explained dialog                                                                                                                 |
| Saving                                 | Ctrl+S, atomic write, only into existing project folders. Edits made while a save is in flight stay unsaved (`captureSavePoint`)                                                                                                                                                          |
| Unsaved-changes guard                  | Save / Don't save / Cancel before closing the project, opening another, or closing the window                                                                                                                                                                                             |
| Navigation                             | Home ↔ Animation workspace; workspace tabs list only built workspaces; app menu; Settings (projects folder, shortcut list, About + diagnostics)                                                                                                                                           |
| Animation workspace                    | Story panel (scenes: add, rename inline, reorder with Alt+↑/↓, delete with confirm; layers: visibility, lock, multi-select), fitted canvas page, Inspector (scene name/length/background, project info, object properties), Timeline (ruler, scrubbable playhead, layer rows), status bar |
| Resizable / collapsible panels         | Splitters (drag, arrow keys, double-click reset), hide/show per panel and all at once, sizes persisted per user. Panels give way on small windows so the canvas keeps 360 × 200 px                                                                                                        |
| Every edit goes through commands       | Scene rename/length/background, reorder, delete, project settings: all commands with undo/redo (title bar buttons, Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y). New `scene.update` command                                                                                                            |
| Shortcut registry                      | One catalogue (`app/shortcuts.ts`) drives handlers, tooltips, menus and the shortcut list; shortcuts stand down in text fields and behind modals                                                                                                                                          |
| Overlay systems                        | Dialogs (focus trap), confirmation `ask()`, menus/context menus with keyboard navigation, toasts                                                                                                                                                                                          |
| No fake controls                       | No tool rail, play, export, AI or other workspaces are shown until the phase that makes them work                                                                                                                                                                                         |

### Checks at close

- `pnpm check`: typecheck, ESLint (strictTypeChecked), Prettier, tests, `cargo test`, clippy `-D warnings` — all pass.
- Tests: core **42**, desktop **28** (incl. 9 full-app flows on an in-memory backend: create, edit/save/undo, inspector edits, unsaved-changes guard, reopen, corrupted file, missing folder, panels, failed save), Rust **22** (create/open/save/import, refusal of non-project folders and bad documents, atomic write, safe folder names, recent list incl. corrupt-file recovery).
- `pnpm e2e`: **14/14** in headless Chromium — welcome, create, window title, splitter drag + clamp + keyboard, collapse/restore, Ctrl+S, no overflow and no title bar overlap at 1024 × 640, canvas keeps 360 px, Recent after close, no console errors.
- Real app: the Tauri window was used on Windows 11 to create a project (folder and `recent-projects.json` checked on disk), add a scene, change a background, and show the unsaved state.

### Known limitations (intentional for Phase 1)

- Only the Animation workspace exists. Character, Story, Audio and Export appear in their phases.
- The canvas shows the scene page only. There are no drawing tools yet, so objects cannot be added
  from the UI (Phase 3); the Layers panel, object inspector and timeline rows work for documents that
  contain objects.
- No autosave, recovery or backups yet (Phase 2). Closing with unsaved work always asks.
- Frame rate is fixed after creation until keyframe rescaling exists (Phase 5).
- Light theme only; the theme setting is plumbed, a dark palette is not designed yet.
- Recent projects are a JSON file in app data, not SQLite (enough for 30 entries).
- Undo history is per session and is not saved with the project.
- Installer build not yet run (Phase 14). Not a git repository yet.

### How to run

```
pnpm install
pnpm dev          # desktop app (first Rust build takes several minutes)
pnpm dev:web      # UI in a browser tab; backend calls explain that they need the desktop window
pnpm check        # typecheck, lint, format check, TS tests, Rust tests, clippy
pnpm e2e          # headless Chromium end-to-end check (needs Chrome or Edge; CHROME_PATH to override)
pnpm e2e:real <path to toonix.exe>   # drives a built desktop app (pnpm tauri build --debug --no-bundle)
```

## Phase 0 — Architecture and foundation ✅

### Done and verified

| Item                                                                                | Evidence                                                                                                                                                                       |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Architecture documented                                                             | `docs/ARCHITECTURE.md`, `PROJECT_FORMAT.md`, `COMMAND_SYSTEM.md`, `UI_DESIGN_SYSTEM.md`, `DEVELOPMENT_ROADMAP.md`                                                              |
| pnpm workspace: `apps/desktop` (Tauri 2.13 + React 19 + Vite 8) and `packages/core` | `pnpm install`                                                                                                                                                                 |
| Desktop app launches in dev mode                                                    | `pnpm dev` opened the Toonix window on Windows 11 (screenshot taken 2026-12-18)                                                                                                |
| React ↔ Rust communication                                                          | `app_info` command; the window shows "Rust · Tauri 2.13.1 · windows x86_64" and the real app data / projects paths                                                             |
| TypeScript strict mode                                                              | `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`; `pnpm typecheck` clean                                                                     |
| Linting                                                                             | ESLint `strictTypeChecked` + react-hooks: clean. Clippy `-D warnings`: clean. Prettier + rustfmt applied                                                                       |
| Test infrastructure                                                                 | Vitest (core, node), Vitest + jsdom + Testing Library + Tauri `mockIPC` (desktop), `cargo test` with `tauri::test` (Rust)                                                      |
| Project document schema v1                                                          | `packages/core/src/schema.ts` (zod), covers scenes, nodes, animation tracks, characters, bones, assets, audio, script, voices, export settings                                 |
| Integrity checker                                                                   | Tree, reference and ordering invariants (`integrity.ts`)                                                                                                                       |
| Migration framework                                                                 | `migrations.ts` + tests with synthetic v1→v3 migrations; newer files refused                                                                                                   |
| Safe loading                                                                        | `parseProject`: invalid JSON, foreign files, too-new files, schema and integrity errors all return typed, explained errors                                                     |
| Command system                                                                      | 9 commands, zod-validated strict payloads, atomic transactions, immer-patch undo/redo, gesture coalescing, dirty tracking, change events, integrity guard, AI source labelling |
| AI tool interface (design + generator)                                              | `describeCommandsAsTools()` turns every command into a JSON-Schema tool definition                                                                                             |
| Design tokens                                                                       | `apps/desktop/src/styles/tokens.css` (warm light theme, violet accent from the mascot)                                                                                         |
| App icon                                                                            | Generated from the mascot (`apps/desktop/app-icon.png` → `src-tauri/icons`)                                                                                                    |

Test counts at close: core 39, desktop 7, Rust 4 — all passing.

### What the app shows today

A foundation screen that runs real checks on the user's machine: backend handshake, project format
round trip, a 4-command transaction with undo/redo, rejection of invalid input and unknown commands,
refusal of too-new files, and AI tool schema generation. "Run again" repeats them. There are no other
controls; it is replaced by the Home screen in Phase 1.

### Limitations at the end of Phase 0 (most resolved in Phase 1)

- No project can be created, opened or saved yet (Phase 2). The Rust side has no file commands.
- No canvas, timeline or editing UI (Phases 1, 3, 5).
- The window uses native Windows decorations; the custom title bar comes with the Phase 1 shell.
- Frame-rate changes are not supported by `project.updateSettings` until keyframe rescaling exists.
- No E2E harness yet; it will be added with the Phase 1 shell, when there is UI flow to drive.
- Installer build (`pnpm build`) has not been run; release packaging is verified in Phase 14.
- Not a git repository yet.

## Next: Phase 12

See `toonix-build.md`.
