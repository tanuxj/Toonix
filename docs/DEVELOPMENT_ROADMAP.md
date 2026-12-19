# Development roadmap

Toonix is built one phase at a time. Each phase starts with an inspection and a short plan, ends with
`pnpm check`, a run of the real app, an update to `DEVELOPMENT_STATUS.md`, and waits for approval
before the next phase. The full brief is `toonix-build.md`.

| Phase  | Goal                          | Key deliverables                                                                                                                                                                                                          | Depends on |
| ------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| **0**  | Architecture and foundation   | Docs, Tauri app, core document model, command system, tests                                                                                                                                                               | —          |
| **1**  | Production desktop shell      | Custom title bar, Home/project library, workspace navigation, resizable/collapsible panels and timeline, status bar, shortcut registry, context menus, dialogs, toasts, theme plumbing                                    | 0          |
| **2**  | Project engine and storage    | Create/open/save, atomic writes, autosave + recovery, backups, asset import (SVG/PNG/JPEG/WAV/MP3) with hashing and dedupe, asset browser, backups, migrations prompt on open (create/open/save basics landed in Phase 1) | 1          |
| **3**  | Scene graph and renderer      | `packages/engine`: evaluate(), Pixi adapter, viewport (zoom/pan), selection, multi-select, transform handles, snapping, guides, grid, layers panel; rect/ellipse/line/polygon/text/SVG/image                              | 2          |
| **4**  | Vector drawing and characters | Pen, freehand, path editing, fill/stroke, colour picker, grouping, duplicate, copy/paste, align, text tool, character assembly and library, character instances in scenes                                                 | 3          |
| **5**  | Timeline and keyframes        | Ruler, playhead, transport, tracks per layer, keyframe create/select/move/duplicate/delete, interpolation modes, playback at project fps, zoom/scroll, onion skin if practical, frame-rate change command                 | 3          |
| **6**  | Rigging                       | Bones, hierarchy, binding parts, rotation, constraints, IK (2-bone first), rig reuse, animation clips, idle/walk/talk presets                                                                                             | 4, 5       |
| **7**  | Story Studio                  | Scene manager (create, duplicate, delete, reorder, duration), backgrounds, transitions, script editor with structured parsing, dialogue ↔ scene/clip navigation                                                           | 5          |
| **8**  | Audio Studio                  | Import, waveforms, audio tracks/clips, move/trim/split/duplicate, volume, fades, mute/solo, synced playback                                                                                                               | 5, 2       |
| **9**  | ElevenLabs voices             | Key in OS keychain, connection test, voice browser + preview, voice per character/narrator, generate and regenerate lines, generated audio saved locally and placed on the timeline                                       | 7, 8       |
| **10** | Claude assistant              | Rust API client, context builder, command-derived tools, transactions per turn, confirmation for destructive tools, activity log, undo of AI changes                                                                      | 4–8        |
| **11** | Story-to-animation            | Structured plan preview, editable plan, generation into real scenes/objects/animations/dialogue, per-scene regeneration that preserves user work                                                                          | 10         |
| **12** | Camera and transitions        | Camera object and keyframes, pan/zoom moves, cut/fade/dissolve, composition guides, preview quality                                                                                                                       | 5, 7       |
| **13** | Preview and export            | Full/scene/frame preview, deterministic offscreen render, FFmpeg sidecar (MP4, GIF, PNG sequence, WAV), audio mix, progress, cancel, errors                                                                               | 3, 8, 12   |
| **14** | Hardening and release         | Crash recovery, memory and performance on a 16 GB laptop, logging, error reporting, accessibility pass, installer, update architecture, user docs                                                                         | all        |

## Ordering notes

- Phases 4 and 5 both need only Phase 3; 5 can go first if animation is more urgent than drawing.
- Phase 10 can start with the subset of commands that exist; every new command later becomes an AI
  tool automatically.
- FFmpeg licensing: bundle an LGPL build as a Tauri sidecar (Phase 13); no GPL-only encoders.
- Lip-sync (visemes from speech alignment) is listed as future work after Phase 9 and will not be
  presented as working until it is.

## Known decisions still open

| Topic                                    | Options                                             | Decide in            |
| ---------------------------------------- | --------------------------------------------------- | -------------------- |
| Story-wide music track                   | project-level audio tracks vs per scene             | Phase 7/8            |
| SVG rendering                            | rasterise per zoom level vs convert to native paths | Phase 3 (spike both) |
| Frame-rate change                        | rescale and merge colliding keyframes vs refuse     | Phase 5              |
| Multi-window (pop-out timeline, preview) | single window first                                 | Phase 14             |
| macOS / Linux builds                     | CI matrix                                           | Phase 14             |
