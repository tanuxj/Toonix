# Toonix architecture

Toonix is a local-first desktop 2D animation studio: Tauri 2 (Rust) for the native shell, React +
TypeScript for the UI, and our own document model, command system, scene graph and animation engine.
AI (Claude, ElevenLabs) is an optional layer on top of the same editing system the user drives by hand.

This document records the decisions made in Phase 0 and the boundaries later phases must respect.

## 1. Guiding decisions

| Decision        | Choice                                                                                   | Why                                                                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Shell           | Tauri 2, Windows first                                                                   | Small installer, native WebView2, Rust for OS work. macOS/Linux stay possible: no Windows-only APIs outside `cfg(windows)` modules.            |
| Engine language | TypeScript, in `packages/core` (+ `packages/engine` from Phase 3)                        | Editor, renderer, timeline and AI bridge all need the document in the same memory space; crossing IPC on every pointer move would be too slow. |
| Source of truth | One immutable `ProjectDocument` per open project                                         | Manual edits, AI edits, undo, autosave and export all read the same object.                                                                    |
| Mutation        | Only through commands (`docs/COMMAND_SYSTEM.md`)                                         | One place for validation, undo, permissions and change notification.                                                                           |
| Undo            | Immer patches recorded per transaction                                                   | Commands never hand-write inverses, so undo cannot drift out of sync with the forward operation.                                               |
| Rendering       | PixiJS v8 (WebGL) as a drawing backend only, driven by our scene graph (Phase 3)         | GPU speed for the canvas and for deterministic export frames. Pixi owns no application state and no animation logic.                           |
| Storage         | Project folder with `project.json` + `assets/`; a small JSON file for the recent list    | Projects stay portable, diffable and user-owned.                                                                                               |
| Secrets         | OS credential store (Windows Credential Manager via the `keyring` crate), Rust side only | Keys never enter project files, logs or the WebView.                                                                                           |
| Export          | Offscreen deterministic render -> raw frames -> FFmpeg sidecar (Phase 13)                | Matches the editor preview frame for frame; no screen recording.                                                                               |

## 2. Repository layout

```
Toonix/
  apps/desktop/            Tauri app
    src/                   React UI (workspaces, panels, tools)
      platform/            Typed bridge to Rust (backend.ts, appWindow.ts). UI never calls invoke() directly.
      app/                 App-level logic: project actions, shortcuts, dialogs, recent list
      stores/              Zustand stores: session (open project), studio (selection, frame), layout, preferences
      shell/               Title bar, window controls, status bar, app menu
      ui/                  Component kit: Button, Dialog, Menu, Toast, Tooltip, Splitter, fields
      features/            One folder per feature/workspace (home, studio, story, canvas, timeline, rig, …)
      styles/              tokens.css (design tokens), base.css, ui.css, shell.css
    e2e/                   Headless Chromium end-to-end check (pnpm e2e)
    src-tauri/             Rust backend
      src/commands.rs      app_info
      src/project.rs       project_create / open / save / import (validated, atomic)
      src/recent.rs        recent_list / touch / remove (recent-projects.json in app data)
      src/dialogs.rs       pick_folder (native dialog opened from Rust)
      src/fsutil.rs        atomic_write, safe folder names, unique names, folder copy
      src/error.rs         AppError -> { code, message } over IPC
      capabilities/        Per-window permissions (core:default + window controls; no fs/shell/http/dialog)
  packages/core/           Document model + command system. Pure TS: no DOM, React or Tauri.
  packages/engine/         Scene evaluation, hit testing, camera, snapping, transform maths (pure TS)
    src/pixi/              PixiSceneView: the only code that touches PixiJS (entry "@toonix/engine/pixi")
  docs/                    This documentation
```

Dependency direction is strictly one way:

```
apps/desktop (React UI) ──> packages/engine ──> packages/core
          │                                        ▲
          └──────────── platform/backend.ts ──> Rust (OS, files, keys, FFmpeg, network)
```

`packages/core` must never import from the engine, the UI or Tauri. This keeps it testable in plain
Node and reusable by the export renderer and the AI bridge.

## 3. Runtime picture

```
┌──────────────────────────── WebView (TypeScript) ─────────────────────────────┐
│  React UI ── selectors ──► stores (UI, selection, playback, AI session)          │
│     │ user gestures                                                             │
│     ▼                                                                           │
│  ProjectEditor ── commands ──► ProjectDocument (immutable) ──► change events    │
│     ▲                                   │                     (immer patches)   │
│     │ tool calls (validated)            ▼                         │             │
│  AI bridge                    Engine: evaluate(doc, frame) ──► Pixi renderer   │
│                                         │                                       │
│                               Playback clock / audio (Web Audio)                │
└──────────────────────────────────────┬──────────────────────────────────────────┘
                     Tauri IPC (typed) │
┌──────────────────────────────── Rust ─▼───────────────────────────────────────┐
│  project I/O (atomic writes, autosave, backups) · asset import/hash/index        │
│  SQLite app index · keyring · HTTP to Anthropic/ElevenLabs · FFmpeg export     │
└────────────────────────────────────────────────────────────────────────────────┘
```

### State separation

| State            | Lives in                         | Notes                                                                                                                               |
| ---------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Project document | `ProjectEditor` (core)           | Immutable, versioned, saved to disk. Never in React component state.                                                                |
| Undo history     | `ProjectEditor`                  | Per open project, in memory.                                                                                                        |
| Selection        | Zustand store (Phase 1)          | IDs only; cleared of IDs that a change deleted.                                                                                     |
| Playback         | Playback store + clock (Phase 5) | Current frame, playing flag. Updated per animation frame outside React; UI reads it via subscriptions throttled to what is visible. |
| Timeline view    | Timeline store                   | Zoom, scroll, track heights. Not saved in the document (saved in workspace layout).                                                 |
| UI / workspace   | UI store                         | Panel sizes, collapsed panels, active workspace. Persisted per user in app data.                                                    |
| AI session       | AI store                         | Conversation, pending tool calls, progress. Never written into project.json.                                                        |

React reads the document through `useSyncExternalStore` with narrow selectors, so editing one object
re-renders only the components that show it. The canvas does not re-render through React at all: the
engine subscribes to editor change events and updates Pixi display objects by node ID.

## 4. Rendering architecture (implemented in Phase 3)

As built: `evaluateScene(scene, {overrides})` in `packages/engine` resolves each node to a world
matrix, opacity, visibility, lock and local bounds; `overrides` lets a gesture preview a transform
without touching the document, which is committed as one transaction when the pointer is released.
`CanvasController` (apps/desktop/features/canvas) owns gestures, the camera and the overlay, and
re-evaluates on every editor change. `PixiSceneView` keeps one container per node ID, draws the
overlay (grid, safe areas, outlines, guides, handles) in screen space, and renders on demand. The UI
tests replace it with `test/fakeSceneView.ts`, because jsdom has no WebGL. The CSP forbids eval, so
`pixi.js/unsafe-eval` is imported, and Pixi workers are off, since the CSP blocks blob workers.

Phase 4: a node **space** is a scene or a library character (`core/space.ts`); the editor's
`spaceIdOf(state)` is the character being edited, otherwise the active scene. `evaluateScene` expands
`character` instances: each part resolves with `key = "<instanceId>/<partId>"` and `owner = instanceId`,
and `partsOf` lists them, so the renderer keys display objects by `key` and hit testing maps a part hit
to its placed character. Paths, SVG import (`svgImport.ts`), SVG export for thumbnails
(`svgExport.ts`) and point editing helpers (`pointEdit.ts`) are pure engine code. Overlay controls laid
over the canvas carry `data-canvas-ui`, and the canvas controller ignores pointer input from them.

Phase 5: `core/animation.ts` interpolates tracks, and `evaluateScene(space, { frame })` applies them
before gesture overrides. The desktop never writes a transform with `node.update` in a scene: edits
go through `features/timeline/animate.ts` (`writeNodeChange`), which issues `animation.setValues` for
the playhead frame, so animated properties are keyed and static ones change in place. Playback
(`features/timeline/playback.ts`) only moves `studio.frame`; the canvas re-evaluates on every frame
change. Onion-skin ghosts (`engine/onion.ts`) are extra drawn items keyed `onion:<frame>:<key>`,
passed only to the renderer, never to hit testing.

Phase 6: `core/rig.ts` holds the rig maths (bone worlds, rigid skinning, clip playback with looping,
placements and blending, CCD IK, skeleton templates, motion presets); it is pure and shared by the
engine and the desktop. `evaluateScene` poses a placed character from its `clips` placements and the
scene's `instanceBone` tracks, and a character being edited from `{ clipId }` (null = rest pose, where
`boneOverrides` re-place bones). It returns `bones` (world matrix, start and end per bone, keyed
`boneId` or `<instanceId>/<boneId>`) for the overlay and hit testing. On the desktop,
`features/timeline/context.ts` abstracts what the timeline animates (the scene, or the clip open in a
character's Animate mode): the timeline, inspector, keyframe shortcuts, playback and canvas all read
the same host, tracks, length and playhead from it. `features/rig/rigInteraction.ts` is the canvas's
bone layer (draw, re-place, pose, IK) and previews through bone overrides before committing one
command or transaction. Rig UI state (`features/rig/rigState.ts`: mode, open clip per character, clip
playhead, selected bone, posing) is not saved in the project.

Phase 7 adds the story: `core/story.ts` lays the scenes end to end (`storyTimeline`) and answers
"what is on screen at story frame f" (`storyMomentAt`: the scene, its frame, and any transition in
progress with the previous scene's last frame). `engine/story.ts` `storyPicture` turns a moment into
resolved items in output-frame coordinates, through each scene's camera (`cameraViewMatrix`), mixing
the outgoing scene for fades and dissolves; the Story workspace preview and, later, export use it.
`core/script.ts` reads the script text into blocks (`parseScript`) and keeps block identity across
edits (`mergeBlocks`); script commands are in `commands/script.ts`. On the desktop the story playhead
is not stored separately: it is the active scene's start plus the scene playhead
(`features/story/storyState.ts`), so the story strip, preview, Animation timeline and status bar
cannot disagree. Only story playback runs its own clock, and pausing moves the active scene and
playhead to where it stopped.

1. **Evaluate**: `evaluate(document, sceneId, frame)` produces a flat, frame-specific list of resolved
   nodes (world matrix, opacity, visibility) by applying keyframe tracks and bone rigs to the static
   scene graph. Pure function, unit tested, shared by the editor, playback and export.
2. **Render**: a Pixi adapter keeps one display object per node ID and updates only the ones whose
   inputs changed (known from patch paths and the playhead). Vector shapes become Pixi `Graphics`;
   SVG assets are rasterised at the needed scale and cached; text uses Pixi text with our font stack.
3. **Overlay**: selection boxes, handles, guides and bones are drawn in a separate screen-space layer,
   so zoom never changes their on-screen size.
4. World vs screen: the viewport holds a single `screenFromWorld` matrix (zoom + pan). Hit testing
   inverts it; nothing else knows about screen pixels.

Export uses the same evaluate + render path on an offscreen canvas at the export resolution and frame
rate, so preview and export cannot diverge.

## 5. Local storage and assets (Phase 2)

- A project is a folder (see `docs/PROJECT_FORMAT.md`). Rust performs all file I/O, restricted to the
  project folder and the app data folder; paths from the frontend are validated (no `..`, no absolute
  paths outside those roots).
- Saves are atomic: write a temp file, flush, rename over `project.json`. Before each save the previous
  file is copied to `backups/project-<unix ms>.json` (at most one per 5 minutes, last 10 kept). A failed
  backup never blocks the save.
- Autosave (`app/autosave.ts`): while there are unsaved changes, the document is written to
  `autosaves/autosave-<unix ms>.json` 2 s after editing pauses (at least every 30 s during long edits;
  last 3 kept). Autosaves only exist while there is unsaved work: saving, "Don't save" and discarding
  a recovery delete them, and undoing back to the saved state drops them. So an autosave found on open
  means the last session ended without saving, and the user is asked to recover it (Esc keeps the work).
  A recovered document opens as unsaved.
- Versions: the user can save named versions (`versions/version-<unix ms>.json`, a wrapper holding the
  name and the document text). Version history lists versions and backups; restoring first keeps the
  current state as "Before restoring …", then replaces the document (history cleared, unsaved).
  Opening a project in an older format keeps the original as a version before anything is saved.
- File names carry the time, so listing and pruning never depend on filesystem timestamps. History ids
  passed from the window must match `version-<digits>.json` / `project-<digits>.json` exactly.
- Assets (`assets.rs`): the type comes from the file's first bytes (PNG, JPEG, GIF, WebP, SVG, WAV, MP3,
  OGG, FLAC, TTF/OTF/WOFF/WOFF2), never the extension; sizes are capped per kind (images 100 MB, SVG
  16 MB, audio 1 GB, fonts 32 MB); SVGs with scripts are refused. Files are hashed while streaming and
  stored as `assets/<kind>/<sha256 prefix>.<ext>`, so the same content is stored once; the `asset.add`
  command also reuses an existing asset with the same hash. Image sizes come from the file header
  (`imagesize`), SVG sizes from `width`/`height`/`viewBox`, audio length is measured in the window.
- Removing an asset from the library never deletes its file (so undo always works). "Clean up project
  folder" deletes files in the asset folders that no document refers to: not the open document,
  `project.json`, any autosave, backup or version.
- The window reads project files through the `toonix:` URI scheme (`http://toonix.localhost/…` on
  Windows). It serves only `assets/` and `previews/` of the project that is open (set by
  `project_open`/`project_create`, cleared by `project_close`), checks the canonical path stays inside
  the project (no `..`, symlinks or junctions out), supports byte ranges for audio seeking, and marks
  hash-named assets immutable for caching. CSP allows it for images, media and fonts only.
- Missing asset files (moved or deleted by hand) are detected on open and after imports
  (`assets_missing`); they show as "Missing" in the library and as a placeholder on the canvas, and
  can be relinked to a new file.
- `recent-projects.json` (app data folder) keeps the recent-projects list (max 30) with a small preview
  summary per project. Losing it never loses work. A corrupt file is moved aside to `.corrupt` and the
  list starts empty. A thumbnail cache arrives with the renderer (Phase 3); if the index outgrows JSON
  it moves to SQLite.

## 6. Audio subsystem boundaries (Phase 8)

Implemented in Phase 8:

- Timing is pure and shared: `core/audio.ts` turns a scene (or the whole story) and a start frame into
  `AudioCue`s (file, when, offset into the file, duration, gain = clip gain × track volume, fades),
  applying mute/solo and cutting clips at their scene's end. The player, tests and (later) export all
  use the same cues, so what is heard is what will be mixed.
- Decoding, waveforms and playback use Web Audio in the WebView (`features/audio/audioEngine.ts`): a
  file is fetched through the `toonix:` protocol and decoded once per session; its waveform summary
  (the loudest sample per 1/200 s) is built from the decoded data and drawn per clip on a canvas.
  Waveforms are not written to disk yet, so a long file is decoded again after reopening.
- Each cue is an `AudioBufferSourceNode` → clip `GainNode` (fade ramps scheduled on the audio clock)
  → master gain. `features/audio/audioSync.ts` starts the scene's cues when the timeline plays and the
  story's cues when the story plays, restarts them on a loop, a story seek or an audio edit while
  playing, and stops them on pause. The picture keeps its own `performance.now` clock; both start
  together, so they stay within the output latency of each other over a scene. Scrubbing is silent.
- Audio clips reference audio assets; they never embed audio data in the document. In jsdom tests the
  decoder is injectable and playback only records cues.

## 7. AI integration boundary (Phases 9–11)

- **Network and keys live in Rust.** The WebView asks Rust to call Anthropic/ElevenLabs; Rust adds the
  key from the OS credential store. Keys are never returned to the WebView or logged.
- **Tools are commands.** `describeCommandsAsTools()` turns command definitions into tool schemas.
  When Claude calls a tool, the bridge runs it with `editor.transaction(..., { source: "ai" })` and
  `tx.executeUnknown(name, input)`: the same payload validation, integrity checks and undo as a click.
  Every change of one request shares a `coalesceKey`, so the request is one undo step
  ("Assistant: Add a bedroom…").
- Destructive commands (`destructive: true`) require explicit user confirmation before running.
- The AI gets no filesystem or shell tools. `asset.add` and `asset.relink` (which take file paths) are
  not offered; Claude can use assets already in the library but cannot import files.
- **Assistant (Phase 10, built).** `src-tauri/src/assistant.rs` is the only code that talks to
  Anthropic, through the official Rust SDK (`anthropic` crate, rustls). The key is saved under account
  `anthropic` by the shared `secrets.rs` (same credential store and rules as the ElevenLabs key).
  `assistant_send` is stateless: the window sends `{system, tools, messages, effort}` in the API's JSON
  shapes; Rust validates them (instructions ≤ 60k characters, ≤ 200 tools with names
  `[a-zA-Z0-9_-]{1,64}` and object schemas, messages starting with the user and only user/assistant
  roles, ≤ 6 MiB, effort low/medium/high), reads the key, and calls the beta Messages API with model
  `claude-opus-5-5`, `max_tokens` 16000, top-level prompt caching, `output_config.effort`, and
  server-side refusal fallbacks (`server-side-fallback-2026-07-01`, `fallbacks: "default"`). The reply
  goes back as the API's message object, with thinking/tool calls made before a `fallback` block and
  empty text blocks removed. `assistant_test` looks up the model (free). SDK errors map to `auth`,
  `rate_limited`, `network`, `provider` or `not_found` with the API's message cut to 300 characters;
  the key is never in a request body, error or log. Debug builds only: `TOONIX_ANTHROPIC_URL` (must be
  `http://127.0.0.1:…`) for the e2e mock server.
- **The window side** (`features/assistant/`) holds the conversation, builds the tools (commands plus
  read-only `get_scene_details`, `get_character_details`, `list_voices`, the view-only `show_scene`,
  and `generate_voiceover`, which reuses the Voice button's code), and runs the loop: send, run each
  tool call, return results (errors as `is_error` results Claude can correct), up to 25 rounds. Thinking
  blocks are passed back unchanged. The context builder (`projectContext.ts`) puts a summary in each
  user message (settings, view and selection, scenes, characters with clips and voices, assets, script
  blocks, and the active scene in full when it fits), capped at 40k characters and skipped when the
  document has not changed since the last one.
- **Voices (Phase 9, built).** `src-tauri/src/voice.rs` is the only code that talks to ElevenLabs.
  Commands take a provider name and dispatch through the `Provider` enum (key name, account, voices,
  speech), so another voice service is a new variant; the project stores `provider` on every voice.
  The user's key is saved with `voice_key_set` into the OS credential store (keyring crate: Windows
  Credential Manager, macOS Keychain, Secret Service), service `app.toonix.studio`, account
  `elevenlabs`; `voice_key_status` returns only whether one is saved and its last four characters.
  `voice_account` (plan usage), `voice_list` and `voice_generate` read the key in Rust and send it only
  in the `xi-api-key` header over HTTPS (reqwest + rustls); errors become `auth`, `rate_limited`,
  `network`, `provider`, `not_found` or `invalid_input` with the provider's message (cut to 300
  characters) and never contain the key. Arguments are validated before any request: voice ID
  alphanumeric ≤ 64, text 1–5000 characters, settings in range, model ID `[a-z0-9_]`. Generated audio
  is stored like an import (`store_audio_bytes`: sniffed as MP3, size-limited, content-hashed into
  `assets/audio/`). `voice_preview` downloads a voice's public sample (no key) only from
  `storage.googleapis.com` or `*.elevenlabs.io` over HTTPS, and returns raw bytes the window plays from
  a `blob:` URL. Debug builds only: `TOONIX_ELEVENLABS_URL` (must be `http://127.0.0.1:…`) and
  `TOONIX_CREDENTIAL_SERVICE` point the e2e test at a mock server and a throwaway credential entry; a
  release build cannot be redirected. The window side (`features/voice/`) turns a generated file into
  an asset plus a timeline clip in one transaction. Lip-sync from the audio is not implemented yet
  (Phase 10+ in the roadmap).
- **Other AI providers (Phase 10, built).** `src-tauri/src/llm.rs` lets the in-app chat use any service
  with an OpenAI-style chat API: OpenAI, xAI Grok, DeepSeek, Google Gemini (its OpenAI-compatible
  endpoint), Mistral, Groq, OpenRouter, or a local/custom server (Ollama, LM Studio). The window still
  speaks one format (Anthropic-style messages and tools); Rust translates a request into
  `chat/completions` (system prompt, `tool_calls`, `tool` results; thinking blocks dropped) and the
  answer back into the same message shape (`tool_use` blocks, `stop_reason`), so the tool loop,
  confirmations and undo are unchanged. Keys are kept per provider (account `llm-<id>`) in the same
  credential store and go only in the `Authorization` header to that provider's fixed address;
  redirects are not followed. A custom address must be https, or http to this computer, with no login,
  query or fragment. `llm_test` lists the provider's models (free) and checks the chosen one. The model
  is the user's choice (a suggestion per provider); it must support tool calling. Claude stays the
  tuned default; other models vary in quality. Not tried against the live services (no keys here):
  tested against a local mock HTTP server.
- **Claude apps over MCP (Phase 10, built).** Toonix is also a local MCP server, so Claude Desktop and
  Claude Code (on the user's own Claude plan, no API key) can use the same tools. `toonix --mcp-stdio`
  (checked first in `main.rs`, before any window is created) is a small stdio JSON-RPC bridge
  (`src-tauri/src/mcp.rs`): it answers `initialize` (protocol 2025-06-18, 2025-03-26 or 2024-11-05),
  `ping`, `tools/list` and `tools/call`, and sends `notifications/tools/list_changed` when the tool list
  changes. It holds no project data. When the user turns on "Let Claude apps on this computer use
  Toonix" (Settings → Assistant), the running app listens on `127.0.0.1` on a random port, accepts only
  loopback peers, and writes `mcp.json` to its data folder: port, a random 32-byte token, pid, the
  instructions and the tool list (the same tools the in-app chat gets, plus `get_project_summary`).
  The bridge reads that file and forwards each call with the token (constant-time compare; a wrong token
  closes the connection; lines capped at 4 MiB). The app emits the call to the window as `mcp-call`
  and waits up to 15 minutes for `mcp_respond`; the window runs it through `runTool`, so validation,
  confirmations for destructive edits, the activity rows in the panel and one undo step per run are
  exactly as for the in-app chat. Calls less than two minutes apart share one undo step, and a new run
  shows a notice ("Your Claude app is making changes."). If Toonix is closed or the switch is off, the
  bridge answers each call with an error telling Claude to ask the user to open Toonix. Turning the
  switch off removes `mcp.json` and stops listening. Debug builds only: `TOONIX_MCP_CONFIG` overrides
  the file path (the e2e test uses its own).
- **Chat through the user's Claude Code (Phase 10, built).** Settings → Assistant offers two chat
  routes: an Anthropic API key, or "My Claude Code". With the second, `src-tauri/src/claude_code.rs`
  finds the installed `claude` (PATH, the exe behind the npm `claude.cmd` shim, `~/.local/bin`; debug
  override `TOONIX_CLAUDE_CODE`) and runs one headless turn per message: `claude -p --output-format
stream-json --verbose --restricted --tools "" --strict-mcp-config --mcp-config <file>
--allowedTools mcp__toonix --permission-mode dontAsk --system-prompt <text> [--resume <session>]`,
  with the message on stdin and an empty working folder. The MCP config names only the Toonix bridge, so
  Claude gets Toonix's tools and nothing else: no files, shell or web. The app checks the `init` event
  (every tool must start with `mcp__toonix__` and the toonix server must be connected) before
  streaming any text to the window (`claude-code-text`), and stops the run otherwise. The session ID is
  kept so follow-ups continue the conversation; Stop kills the process; a turn times out after 20
  minutes. Tool calls arrive through the MCP path above, so they look and undo the same. This uses the
  user's own Claude plan and is meant for personal use: shipping it to other people needs Anthropic's
  approval.
- Without a key or a Claude app every manual feature still works.

## 8. Security

- CSP: `script-src 'self'`, no remote scripts, `connect-src` limited to IPC (and the dev server in dev).
  The WebView never calls a provider: provider requests are Rust commands, so the CSP stays closed.
- Capabilities: `core:default` plus the window calls the custom title bar needs (start dragging,
  minimize, toggle maximize, close, destroy, set title). No fs, shell, http or dialog plugins are exposed
  to the WebView: the dialog plugin is used from Rust only, and each native capability is a
  purpose-built Rust command that validates its input (e.g. `project_save` refuses folders that are not
  Toonix projects, and documents that do not parse as one).
- Project files are untrusted input: parsed, migrated, schema-validated and integrity-checked before use
  (`parseProject`). Imported assets will be type-sniffed and size-limited (Phase 2).

## 9. Testing conventions

| Layer                     | Tool                                                                                                                                | Location                            | Runs with        |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ---------------- |
| Core + engine logic       | Vitest (node)                                                                                                                       | `packages/{core,engine}/test/`      | `pnpm test`      |
| UI components / bridge    | Vitest + jsdom + Testing Library, Tauri `mockIPC`                                                                                   | `apps/desktop/test/*.test.tsx`      | `pnpm test`      |
| Rust backend              | `cargo test` (with `tauri::test::mock_app`)                                                                                         | `#[cfg(test)]` modules in each file | `pnpm test:rust` |
| End-to-end (from Phase 1) | Headless Chrome (puppeteer-core) against an in-process Vite server with an in-memory IPC bridge, plus runs of the real Tauri window | `apps/desktop/e2e/`                 | `pnpm e2e`       |

Rules: deterministic tests (inject `sequentialIds()` and a fixed clock), no network, test behaviour
through public APIs, and every bug fix gets a regression test. Each old schema version gets a fixture.

## 10. Code quality rules

- TypeScript `strict` + `noUncheckedIndexedAccess` + `verbatimModuleSyntax`; ESLint `strictTypeChecked`.
- Rust: `cargo clippy --all-targets -D warnings`, `cargo fmt`.
- Prettier for TS/CSS/JSON. `pnpm check` runs everything and must pass before a phase is closed.
- No `any`, no silent `catch`; errors become typed results (`CommandErrorInfo`, `LoadError`,
  `BackendError`) that the UI can explain.
- Small modules; no component over ~300 lines; no business logic in React components.
- New dependencies need a reason in the PR/phase notes. Current runtime deps: react, react-dom,
  @tauri-apps/api, lucide-react, zod (schemas + AI tool JSON Schema), immer (immutable updates + patches).
- **Story plans (Phase 11, built).** Pure TypeScript in `packages/core`: `schema.ts` (plan schema),
  `storyPlan.ts` (review, fingerprints, `applyStoryPlan`), `storyCast.ts`, `storyBackdrops.ts`,
  `storyScript.ts`. The desktop side (`features/storyplan`) holds the draft in a store and renders the
  review window; the assistant only proposes. Nothing here touches Rust, the network or the filesystem.
