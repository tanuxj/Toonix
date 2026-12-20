# Toonix

A local-first desktop studio for 2D animation and storytelling: draw characters, animate them on a
timeline, write the script, add voices and music, and export finished videos. AI assistance (Claude,
ElevenLabs) is optional; everything works offline without it.

**Status:** Phases 0–11 complete (foundation through the AI story-to-animation workflow); Phase 12 next. See [docs/DEVELOPMENT_STATUS.md](docs/DEVELOPMENT_STATUS.md).

## Requirements

Windows 10/11 with WebView2, Node 22+, pnpm 8+, Rust stable (MSVC toolchain).

## Commands

| Command               | What it does                                            |
| --------------------- | ------------------------------------------------------- |
| `pnpm install`        | Install dependencies                                    |
| `pnpm dev`            | Run the desktop app                                     |
| `pnpm dev:web`        | Run the UI in a browser (no backend)                    |
| `pnpm e2e`            | Headless Chromium end-to-end check of the shell         |
| `pnpm e2e:real <exe>` | Drives a built desktop app (real files, crash recovery) |
| `pnpm check`          | Typecheck, lint, format check, all tests, clippy        |
| `pnpm build`          | Build the Windows installer                             |

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Project format](docs/PROJECT_FORMAT.md)
- [Command system](docs/COMMAND_SYSTEM.md)
- [UI design system](docs/UI_DESIGN_SYSTEM.md)
- [Roadmap](docs/DEVELOPMENT_ROADMAP.md)
- [Status](docs/DEVELOPMENT_STATUS.md)
- Product brief: [toonix-build.md](toonix-build.md)
