# Toonix UI design system

Toonix should feel like a refined creative tool: a quiet, warm, light interface where the canvas is the
brightest, most important thing on screen. Tokens live in `apps/desktop/src/styles/tokens.css`;
components use only those variables.

## Principles

1. **Canvas first.** Chrome is low-contrast warm grey; the stage is white. Panels collapse; nothing
   permanent competes with the artwork.
2. **Compact, not cramped.** 13 px UI text, 28 px controls, 4 px grid. Dense where pros work
   (timeline, properties), roomy only on Home.
3. **Contextual controls.** Show properties for what is selected; use right-click menus and popovers
   rather than permanent button rows.
4. **One accent.** Violet (from the mascot) marks selection, focus, the playhead and the single primary
   action in a view. Never used for decoration or large fills.
5. **No fake affordances.** A control that does nothing yet is not shown.
6. **Keyboard everywhere.** Every tool has a shortcut and a tooltip that shows it.

## Colour

| Token                              | Value                             | Use                                             |
| ---------------------------------- | --------------------------------- | ----------------------------------------------- |
| `--bg-app`                         | `#f6f4f0`                         | Window chrome, panels                           |
| `--bg-panel`                       | `#fbfaf7`                         | Raised panels, popovers                         |
| `--bg-surface`                     | `#ffffff`                         | Inputs, cards, the canvas page                  |
| `--bg-sunken`                      | `#efece6`                         | Canvas surround, timeline lanes                 |
| `--text-1/2/3`                     | `#1a1917` / `#57534d` / `#8a857c` | Primary / secondary / tertiary text             |
| `--line` / `--line-strong`         | `#e5e1d9` / `#d4cfc5`             | Separators / input borders                      |
| `--accent`                         | `#6d32f0`                         | Selection, focus ring, playhead, primary button |
| `--success` `--warning` `--danger` | green / amber / red               | Status only, with soft tints for backgrounds    |

Brand colours (`--brand-cream #fdf3ea`, `--brand-ink #141210`, `--brand-violet #7438f8`) are for the
logo and marketing surfaces. The UI accent is a slightly deeper violet for text contrast on white.

Dark theme: a `[data-theme="dark"]` token set will be added later by overriding the same variables;
components must not hard-code colours so that this stays a token-only change.

## Typography

- UI: Segoe UI Variable Text (Windows), system UI elsewhere. Display: Segoe UI Variable Display.
  Mono (paths, timecode): Cascadia Code.
- Scale: 11 (ruler, badges) · 12 (dense lists, labels) · **13 (default)** · 15 (panel titles,
  lede) · 20 (dialog titles) · 28 (Home title).
- Weights: 400 body, 500 labels and buttons, 600 titles. No bold body text.
- Timecode and frame numbers use tabular numbers (`font-variant-numeric: tabular-nums`).

## Spacing, radius, size

- Spacing: 2 · 4 · 6 · 8 · 12 · 16 · 20 · 24 · 32 · 40 px.
- Radius: 4 px controls · 6 px menus, panels · 10 px dialogs, thumbnails. No pills except toggles.
- Controls: 24 (dense: timeline, property rows) · **28 (default)** · 32 (dialogs, Home).
- Icons: Lucide, stroke 1.75; 14 px in dense rows, **16 px default**, 18 px in the tool rail.

## Elevation and motion

- `--shadow-1` resting cards, `--shadow-2` popovers and menus, `--shadow-3` dialogs.
- Motion: 90 ms hover/press, 160 ms panels and popovers, 240 ms dialogs; `--ease-out` curve.
  `prefers-reduced-motion` sets all durations to 0.

## Interaction states

Every interactive element defines: rest, hover (`--bg-hover`), pressed (`--bg-active`), focus-visible
(`--focus-ring`, keyboard only), disabled (`--text-disabled`, no hover), loading (spinner replaces icon,
label stays), error (danger text + message, never colour alone). Selected items use `--accent-soft`
background with `--accent` text or outline.

## Layout (Animation Studio)

Target layout (regions are added by the phase that makes them real):

```
┌─ Title bar 40px: menu · project name · save status · workspaces · undo/redo · settings · window controls ─┐
├─ Tool rail 44px (Ph 3) ─┬─ Story panel 248px ─┬─ Canvas (flex) ─┬─ Inspector 288px ─┬─ Assistant (Ph 10) ─┤
│ select move draw pen    │ scenes, layers      │  stage, rulers, │ properties of the selection     │
│ shape text hand zoom    │ (assets Ph 2)       │  safe area      │                                 │
├─────────────────────────┴─────────────────────┴─────────────────┴─────────────────────────────────┤
│ Timeline (120–640 px, resizable, collapsible): ruler · playhead · tracks (keyframes Ph 5, audio Ph 8) │
├─ Status bar 26px: scene · timecode/frame · format · zoom · panel toggles ──────────────────────────────┤
```

Built in Phase 1: title bar, Story panel (scenes + layers), canvas page, Inspector (scene, project,
object), Timeline (ruler, scrub, rows), status bar. Phase 2 added the Assets tab. Phase 3 added the
tool rail (44 px, icon buttons with tooltip + single-letter shortcut, separators between groups), the
WebGL canvas with the page label above the page, and the View menu opened from the status-bar zoom
(checkbox items for grid, grid size, snapping and safe areas). Not shown until real: play, export,
other workspaces.

Phase 4 added Pen (P) and Pencil (N) as their own group in the tool rail before the shapes (Polygon
moved to Y), a Characters tab in the left panel (card grid with drawn thumbnails), the
character-editing bar centred at the top of the canvas (accent Done button), a point-editing hint at the
bottom of the canvas, and the colour picker popover (`ui/ColorPicker.tsx`) used by every colour field.

Phase 5 timeline: the header is the toolbar (transport, accent timecode, frame field, loop, auto-key
in red when on, onion skin, add keyframes, then frame rate, zoom, options and hide). One scroller holds
a sticky names column (resizable, 160–420 px) and a sticky ruler; rows are 22/28/36 px. Keyframes are
10 px diamonds: outlined, filled accent when selected, square for hold, grey summary diamonds on object
rows. Easing segments are a faint accent line, dashed grey for hold. The playhead is a 1 px accent line
with a knob in the ruler. Auto-key puts a 2 px red inset frame round the canvas. Onion skin tints
earlier frames warm red and later frames green.

Phase 6 rigging: the character-editing bar gains a pill segmented switch Parts | Bones | Animate
(icons Shapes, Bone, Clapperboard); in Animate it also shows the clip select, a New clip menu (Blank,
then the motions) and a Follow-through (IK) toggle. Bones mode adds the Bone tool (B) to its own group at
the end of the tool rail. Bones draw as accent tapered diamonds with white joint circles; the selected
bone is filled stronger, its parts get accent outlines, and an accent ring marks the IK tip. Inspector:
Skeleton (template buttons, or an indented bone list with attached-part counts and Auto-attach), Bone
(name, job, attached to, rest position, bend limits, a "Moves these parts" checklist, Delete), Pose
(fields with keyframe diamonds), Clip (name, length, loop, duplicate, delete), and on placed characters
Animation (Pose bones toggle, placement cards: clip, start, length, speed, blend). In the timeline a
placed character has a Clips row with accent bars (loop icon, a faded blend-in at the start, a 6 px
resize edge); bone rows carry a Bone icon and accent summary keys.

Phase 7 Story workspace (title-bar tabs Story | Animation; a project opens in Animation): three columns
over a bottom band. Left (240–300 px): scene cards (grip, background swatch with the scene number, name,
length, transition, cast and line counts, a duplicate button on hover; drag the grip or Alt+↑/↓ to
reorder, F2 renames, Enter or double-click opens the scene in Animation) above the selected scene's
settings (Scene basics, Transition in, Camera with "Frame the whole page", Notes, Characters in this
scene). Centre: the script as a monospace text page (max 720 px measure) with "Make N scenes" and a
help toggle. Right (260–340 px): Cast (speaker → character select, a New character button for an
unassigned speaker) and Lines (kind icon, text, chips for direction, timing, "no character" and the
heading's scene in amber when missing); the selected line expands into a line editor. Bottom (188 px):
the preview in the project's aspect ratio on a near-black frame, and the story strip: scenes as wide as
they are long, transition gradients at a scene's start (black for fade, accent for dissolve), the
active scene outlined, an accent playhead; it is a slider (←/→, Shift for a second, Home/End).
Shift+Space plays the story. A non-default scene camera shows on the Animation canvas as a dashed amber
frame (`#d98a1c`). The Animation workspace's left tab "Story" is renamed "Scenes".

Phase 8 audio: in a scene's timeline an "Audio" section row (AudioLines icon, + Add audio track menu)
sits under the animation rows, then one 48 px row per track. Track heads: kind icon (dialogue
MessageSquare, voiceover Mic, music Music, sound effects Zap, ambience Wind), name (double-click
renames), 20 px M and S toggles (mute: orange `#9a3412` on `#fde8dc`; solo: amber `#8a5a10` on
`#fdf1d8`), and an options menu (rename, kind, move, delete). A muted lane is hatched. Clips are tinted
by kind (dialogue violet, voiceover purple, music teal `#0f8a7a`, sound effects rust `#c05621`,
ambience blue `#3b6fb6`) with the waveform drawn in the tint, the file name top-left, 6 px trim edges,
round fade handles at the top corners (shown on hover or selection) and the fades drawn as pale
triangles. Selected clips get an inset outline; missing files are hatched red. The inspector shows
Audio clip (start, trim, volume, length, fades, split/duplicate/delete) and Track (kind, volume, mute,
solo). The asset preview dialog shows the waveform above the player.

Phase 9 voices: Settings has a Voices tab (the key as a password field with Save key; when saved,
"Saved key ending in 1234" with Test connection and Remove, which confirms; Test shows the plan and a
6 px accent usage meter). In Story's Cast each cast character, and a Narrator row when the script has
narration, has a voice chip (AudioLines icon, voice name; dashed and grey when none) that opens the
voice dialog (640 px): search, a list of the account's voices (play sample, name, labels such as
gender · age · accent, Use this voice; the voice in use is tinted with a check) and "How <voice>
speaks" (model select, stability / similarity / style / speed number fields, speaker boost, Defaults),
with Remove voice and Done in the footer. A spoken line's editor has a Voice card: the voice name,
Generate voice (primary) or Regenerate, a reason when it cannot be voiced (no character, no voice, no
scene, no key with an Add key button), and its takes (play, "Take n", voice · length · time; the one in
use tinted with "On timeline", others with Use). Above the lines, a sunken bar offers "Voice all lines"
for the lines ready to voice and becomes progress ("Voicing line 2 of 5", meter, Stop).

Canvas overlay colours: selection and handles use the accent (white-filled square handles, 8 px),
snap guides are red `#f0503c`, safe areas are a thin teal, and the grid is a faint dot/line over the page
only. Inspector object sections are, in order: Character (placed characters), Transform, Appearance,
Shape/Drawing (edit points, convert), Text (text only), Arrange, Reuse (Make character). With nothing
selected and the pen or pencil active, the tool's stroke and fill settings show instead. While a
character is open the Inspector shows its name, description, tags and Done editing. The character's
origin is drawn as a small cross.

Panel sizes (Story 200–420, Inspector 240–440, Timeline 120–640) and open state persist per user
(`toonix.layout.v1`, never in the project). Double-click a splitter to reset it; arrow keys resize a
focused splitter. When the window is too small for the stored sizes, side panels shrink toward their
minimum in proportion and the timeline gives up height, so the canvas keeps at least 360 × 200 px
(`fitPanels`). Below that the user hides panels (Ctrl+Shift+L / P / T, Ctrl+\ for all). Minimum window
size is 1024 × 640.

## Component kit (Phase 1)

Built: Button (default, primary, ghost, danger; loading), IconButton with tooltip and shortcut hint,
Tooltip, Dialog (focus trap, Esc, backdrop), ask() confirmation dialogs, Menu/ContextMenu (keyboard
navigation), Toast, Splitter, Field, CommitTextField (commits on Enter/blur, Esc reverts), NumberField
(drag the label to scrub, Shift = ×10), ColorField, EmptyState.

Phase 3 added: checkbox menu items, a segmented radiogroup (text alignment), inspector checkbox rows
and icon rows. Still to build when first needed: Popover, Select styling.

## Don'ts

No gradients, no glassmorphism, no card grids on working screens, no emoji as icons, no dark
blue/purple "AI dashboard" look, no more than one primary button per view, no modal for anything that
can be done inline.

Phase 10 assistant: a Sparkles button in the title bar (after undo/redo, Ctrl+J, works while typing)
opens the Assistant drawer on the right of the workspace (`clamp(300px, 30vw, 400px)`, panel
background, left border; the workspace keeps its own panels and shrinks). Header: Sparkles in brand
violet, "Assistant", New chat and Close. Without a key it shows "Connect Claude" with Add API key
(opens Settings → Assistant); with a key and no messages, "What should we make?" and four starter
requests as outlined cards that fill the composer. Messages: the user's on the right in accent-soft,
Claude's on the left in a bordered surface bubble (plain text, wrapped). Every tool call is a compact
activity row (12 px text): spinning loader while it runs, then a green check, a red alert with the
error under it (three lines at most) or a grey "declined" icon, labelled with the command's title
("Create scene"). Notices (errors in danger-soft, info on sunken) say what happened: refused, cut off,
paused after 25 steps, stopped. While a request runs: "Claude is thinking…" / "Applying changes…" and
Stop replaces Send. The footer holds "Undo AI changes" (ghost, only while the request's changes are
the newest undo step), the composer (3-row textarea, Enter sends, Shift+Enter for a new line) and a
one-line note that sending shares the message and a project summary with Anthropic. Confirmations use
the standard ask dialog titled with the command ("Delete scene"), naming what it acts on; destructive
ones use the danger button "Allow". Settings → Assistant mirrors the Voices tab (key, Test connection
showing "Connected · Claude Opus 5.5", Remove) plus a Thinking select (Quick / Balanced / Thorough)
and a line about refusal fallbacks.

Claude apps (Phase 10): Settings → Assistant starts with "Chat in Toonix through", two radios: "An
Anthropic API key (pay per use)" and "My Claude Code (my Claude plan, no API key)"; picking Claude Code
turns the Claude apps switch on and shows one status line (the Claude Code version found, or how to
install it). Below the key section, "Claude apps" has the checkbox "Let Claude apps on this computer use
Toonix", a status line ("Ready for Claude apps" with a green dot, or the error) and, while on, two copy
blocks in mono on sunken: the Claude Desktop configuration (JSON) and the Claude Code command, each with
a Copy button. In the panel: with the Claude Code route, the composer and messages work as with a key
(the privacy note says messages go through the user's Claude Code); if Claude Code is not installed the
empty state says so and links to Settings. With no key but the switch on, the empty state is "Connected
to your Claude apps" and the footer replaces the composer with Undo plus a note to chat in Claude Code or
Claude Desktop. Edits from an outside Claude app add a notice "Your Claude app is making changes." (also
a toast) and the usual activity rows; Toonix comes to the front when one needs a confirmation.

Story plan (Phase 11): a ClipboardList button in the Story panel header opens "Story plan" (980 px dialog).
Cast cards and scene cards show badges (New, Will be rebuilt, Already built, Edited by hand). Footer: a
summary line, Discard plan, Keep for later, Apply plan. A banner in the assistant panel reopens a pending
draft. The assistant's first starter is "Plan a 30-second cartoon: …".
