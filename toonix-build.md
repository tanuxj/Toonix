# PROJECT: BUILD A PROFESSIONAL AI-NATIVE 2D ANIMATION DESKTOP STUDIO

You are acting as a principal desktop application architect, senior graphics engineer, animation-engine developer, product designer and full-stack engineer.

Your responsibility is to design and build a production-quality desktop application for 2D animation, character creation, storytelling, audio editing and AI-assisted animation.

This is a serious software product. Do not build a simple demo, landing page, static mockup, AI chatbot wrapper or basic video editor.

We are building our OWN animation software and OUR OWN animation engine.

Do not embed, wrap, clone through an API, or depend on Rive or another existing animation editor as the core engine. Study established animation applications for inspiration, but implement our own architecture and functionality.

The application must support both:

1. Complete manual workflows where users create everything themselves.
2. AI-assisted workflows where Claude can understand and modify the user's actual animation project.

AI is an assistant, not a requirement. The application must remain useful without Claude, ElevenLabs or an internet connection.

---

# 1. PRODUCT VISION

Build a desktop application that makes professional-quality 2D animation and storytelling accessible to creators.

A user should be able to:

- Draw characters from scratch.
- Import SVG, PNG and other supported assets.
- Create characters using separate body parts.
- Create reusable characters and character libraries.
- Add bones and joints.
- Rig characters.
- Animate characters manually.
- Create keyframes and animation sequences.
- Animate facial expressions, eyes, mouths, hands and body movements.
- Create backgrounds and environments.
- Create multiple scenes.
- Write scripts and dialogues.
- Add characters to scenes.
- Import their own voice recordings.
- Import music and sound effects.
- Generate voiceovers using ElevenLabs.
- Assign different voices to different characters.
- Synchronize audio and animation.
- Create camera movements and scene transitions.
- Preview the entire story.
- Export finished animations and videos.

They should also be able to ask Claude:

"Create a cartoon boy sitting in his bedroom. He receives a notification on his phone, looks at it and becomes surprised."

Claude should create editable objects, characters, scene elements and animation sequences inside the actual project.

The user must be able to manually modify everything Claude creates.

The final application should feel like a combination of a professional 2D animation studio, character creator, timeline editor, storyboard tool and AI creative assistant.

---

# 2. NON-NEGOTIABLE PRODUCT PRINCIPLES

Follow these principles throughout development.

1. Manual editing must always work without AI.
2. Projects must be saved locally.
3. Core animation functionality must not require a backend.
4. The user must own their projects and assets.
5. AI-generated elements must remain editable.
6. All manual and AI modifications must use the same project editing system.
7. Every important editing operation must support undo and redo.
8. Autosave must protect against data loss.
9. The UI must be intuitive for nontechnical creators.
10. The software must be responsive and performant on ordinary Windows laptops.
11. Avoid unnecessary panels, buttons, dialogs and complicated workflows.
12. Never display fake functionality or buttons that do nothing.
13. Do not claim a feature is implemented until it works and has been tested.
14. Design the software to support future functionality without rewriting its foundations.

---

# 3. TECHNOLOGY STACK

Use the following stack unless an architectural investigation identifies a compelling reason to change something.

## Desktop application

- Tauri 2
- Rust for desktop-native functionality.
- React.
- TypeScript with strict mode.
- Vite.
- Windows-first development.
- Keep the architecture compatible with macOS and Linux.

## Rendering and graphics

Evaluate PixiJS/WebGL for the main high-performance scene renderer.

Use SVG where appropriate for vector drawing and vector asset representation.

Implement our own editing, scene graph, animation and project systems.

Do not make the rendering library responsible for application-level animation logic.

## State management

Use a predictable state management architecture.

Separate:

- Application UI state.
- Project document state.
- Timeline state.
- Selection state.
- Playback state.
- AI interaction state.

Do not store the entire project inside React component state.

## Local storage

Use:

- SQLite for application metadata and project indexing where useful.
- Local filesystem storage for project documents and assets.
- A versioned JSON-based project document format.
- Secure operating-system credential storage for API keys.

Projects must be portable.

## Audio

Use Web Audio API for playback and mixing where appropriate.

Implement audio asset management, waveform rendering, playback synchronization and timeline placement.

## Video export

Use FFmpeg for rendering and encoding finished animations.

Design export as a separate subsystem.

## AI

Claude integration through the Anthropic API.

ElevenLabs integration through its official API.

API keys must be user-provided and securely stored.

Important: A Claude subscription is not automatically an Anthropic API subscription. Clearly distinguish API-key access from any optional local Claude Code integration.

Do not assume the user has access to API credits.

---

# 4. PRODUCT UI AND DESIGN DIRECTION

This is extremely important.

The application must look like a polished, modern desktop creative tool.

Do not create a generic SaaS dashboard.

Do not create a dark blue/purple AI dashboard.

Do not fill the interface with cards, borders, gradients, unnecessary icons or oversized empty spaces.

The UI should feel like a combination of a refined creative application and a modern professional desktop tool.

## Visual direction

- Clean, premium interface.
- Light theme as the initial default.
- Neutral backgrounds.
- White or slightly warm canvas surfaces.
- Subtle separators.
- Carefully selected accent color.
- Sharp or mildly rounded controls.
- Consistent iconography.
- Excellent typography.
- Compact but comfortable spacing.
- Clear visual hierarchy.
- Smooth animations.
- Proper keyboard shortcuts.
- Tooltips for unfamiliar tools.
- Contextual menus instead of excessive permanent buttons.

Support dark mode later, but do not sacrifice the light-theme experience.

## Main application layout

The primary workspace should have four functional regions.

### A. Top application bar

Include:

- Application logo.
- Current project name.
- Save status.
- Undo.
- Redo.
- Workspace navigation.
- Preview/playback.
- Export.
- Settings.
- Window controls.

Keep the toolbar compact.

Do not place every available action in the top bar.

### B. Left toolbar and asset panel

A compact vertical toolbar should provide:

- Selection.
- Move.
- Draw.
- Pen.
- Shape.
- Text.
- Hand/pan.
- Zoom.

A contextual asset panel should allow access to:

- Project assets.
- Characters.
- Backgrounds.
- Images.
- Audio.
- Reusable animations.
- Imported files.

Allow the panel to collapse to give the canvas more space.

### C. Central canvas

This is the most important part of the application.

It should provide:

- An interactive animation stage.
- Zoom and pan.
- Object selection.
- Transform handles.
- Bounding boxes.
- Rotation controls.
- Alignment guides.
- Snapping.
- Grid options.
- Canvas boundaries.
- Safe-area guides.
- Contextual editing controls.

The canvas must feel smooth and responsive.

### D. Bottom timeline

The timeline should be a serious editing surface.

Support:

- Multiple tracks.
- Layers.
- Keyframes.
- Playback controls.
- Playhead.
- Frame numbers.
- Time ruler.
- Zoom.
- Track visibility.
- Track locking.
- Track muting where appropriate.
- Clip selection.
- Drag-and-drop positioning.
- Track resizing.
- Context menus.

Allow the timeline to be resized or collapsed.

### E. AI assistant

Claude should be accessible without dominating the workspace.

Provide a collapsible assistant panel.

The assistant should understand:

- Current project.
- Selected character.
- Selected object.
- Current scene.
- Timeline.
- Existing animations.
- Audio assets.
- Character voice assignments.

It must be able to modify actual project objects through approved application tools.

Do not let the AI assistant become an isolated chat window with no connection to the editor.

---

# 5. APPLICATION NAVIGATION

Build the application around these workspaces.

1. Home / Project Library.
2. Character Studio.
3. Animation Studio.
4. Story Studio.
5. Audio Studio.
6. Export / Render.

These should be cohesive workspaces within one application, not separate disconnected products.

The Animation Studio should be the primary workspace.

Avoid building six unrelated dashboard pages.

---

# 6. PROJECT DOCUMENT ARCHITECTURE

Before implementing the editor, design a proper project data model.

A project should contain:

- Project metadata.
- Project dimensions.
- Frame rate.
- Scenes.
- Characters.
- Objects.
- Layers.
- Asset references.
- Animation clips.
- Keyframes.
- Rig definitions.
- Bone hierarchies.
- Audio tracks.
- Voice assignments.
- Dialogue.
- Camera information.
- Scene transitions.
- Export settings.

Use stable IDs for all entities.

Avoid relying on array indexes as permanent object identities.

Every project must have a version number.

Build migration support so future versions of the software can open older projects.

Use a project directory structure similar to:

MyProject/
  project.json
  assets/
    characters/
    backgrounds/
    audio/
    images/
    generated/
  previews/
  exports/
  autosaves/

You may refine this structure after the architecture investigation.

Important:

The project format must be designed so that manual edits and AI-generated edits operate on exactly the same underlying document.

---

# 7. COMMAND-BASED EDITING ARCHITECTURE

Implement a central editing command system.

Examples:

- CreateCharacter.
- DeleteCharacter.
- CreateScene.
- AddObject.
- RemoveObject.
- MoveObject.
- ResizeObject.
- RotateObject.
- CreateLayer.
- CreateKeyframe.
- UpdateKeyframe.
- CreateAnimationClip.
- AddBone.
- ConnectBone.
- ImportAudio.
- AddAudioClip.
- UpdateDialogue.
- AssignVoice.

Every command should:

1. Validate its inputs.
2. Verify that the operation is allowed.
3. Modify the project document.
4. Produce a result.
5. Support undo and redo where applicable.
6. Trigger the required UI updates.
7. Preserve document integrity.

Manual UI interactions should use this same command system.

Claude should also use this same command system.

This is one of the most important architectural decisions in the entire product.

Do not let AI modify arbitrary application state or bypass validation.

Implement transactions for operations that involve multiple related changes.

---

# 8. DEVELOPMENT ROADMAP

Build this application in phases.

Do not attempt to complete all phases in one implementation pass.

At the beginning of each phase:

- Inspect the existing codebase.
- Understand previous architectural decisions.
- Identify missing functionality.
- Write a short implementation plan.
- Identify affected modules.
- Identify potential regressions.

After implementation:

- Run type checks.
- Run linting.
- Run relevant tests.
- Run the application.
- Test the actual functionality.
- Fix errors before proceeding.

Keep a DEVELOPMENT_STATUS.md file with completed functionality, known limitations and the next phase.

Do not silently skip requirements.

---

# PHASE 0 — RESEARCH, ARCHITECTURE AND FOUNDATION

Objective:

Establish the architecture before building the actual editor.

Tasks:

1. Inspect the repository.
2. Identify existing dependencies and code.
3. Propose the complete application architecture.
4. Decide the rendering architecture.
5. Design the project document schema.
6. Design the command system.
7. Design the undo/redo architecture.
8. Design the local asset management system.
9. Design the audio subsystem boundaries.
10. Design the future AI tool interface.
11. Define the workspace layout.
12. Establish testing conventions.
13. Establish code quality rules.

Create:

- ARCHITECTURE.md
- PROJECT_FORMAT.md
- COMMAND_SYSTEM.md
- UI_DESIGN_SYSTEM.md
- DEVELOPMENT_ROADMAP.md
- DEVELOPMENT_STATUS.md

Create the initial Tauri application.

Acceptance criteria:

- Desktop application launches.
- React frontend communicates with the Rust backend.
- Project architecture is documented.
- TypeScript strict mode is enabled.
- Basic test infrastructure works.
- Application can run in development mode.

Do not start implementing advanced animation features in this phase.

---

# PHASE 1 — PRODUCTION-QUALITY DESKTOP SHELL

Objective:

Build the actual desktop application foundation and its visual design system.

Implement:

1. Main application window.
2. Home / project library.
3. Create project.
4. Open project.
5. Recent projects.
6. Project settings.
7. Workspace navigation.
8. Top toolbar.
9. Collapsible side panels.
10. Resizable timeline region.
11. Status bar.
12. Keyboard shortcut infrastructure.
13. Context menu system.
14. Modal and notification system.
15. Theme infrastructure.

Home screen:

Keep it simple.

Include:

- Create new project.
- Open existing project.
- Recent projects.
- Project thumbnails.
- Project name.
- Last modified information.
- Import project.

Do not create a generic SaaS dashboard.

Animation workspace:

Build the layout with real resizing behavior.

The canvas must receive the largest amount of screen space.

The timeline must be resizable.

The asset panel must collapse.

The AI panel must collapse.

The user must be able to customize the workspace without losing their work.

Acceptance criteria:

- Desktop window behaves correctly.
- Project creation works.
- Project opening works.
- Navigation works.
- Layout adapts to different window sizes.
- Panels resize and collapse properly.
- UI does not contain placeholder buttons pretending to work.

---

# PHASE 2 — PROJECT ENGINE AND LOCAL STORAGE

Objective:

Make project creation, saving and asset management reliable.

Implement:

1. Project creation.
2. Project loading.
3. Project saving.
4. Autosave.
5. Save status.
6. Project versioning.
7. Asset importing.
8. Asset indexing.
9. Asset references.
10. Project recovery.
11. Backup handling.
12. Project migration framework.

Support importing:

- SVG.
- PNG.
- JPEG.
- WAV.
- MP3.
- Other supported media formats where practical.

Create a proper asset browser.

Allow users to:

- Import files.
- Preview assets.
- Rename assets.
- Organize assets.
- Remove unused assets safely.
- Drag assets into scenes.

Do not duplicate large assets unnecessarily.

Create proper error handling for missing or corrupted files.

Acceptance criteria:

- Projects survive application restarts.
- Imported assets remain available.
- Autosave works.
- Interrupted sessions can be recovered.
- Project references remain valid after reopening.
- Older project versions can be migrated safely.

---

# PHASE 3 — CUSTOM SCENE GRAPH AND RENDERING ENGINE

Objective:

Build the actual scene rendering system.

This is the foundation of the animation software.

Implement:

1. Scene graph.
2. Scene objects.
3. Parent-child relationships.
4. Object transforms.
5. Position.
6. Rotation.
7. Scale.
8. Opacity.
9. Visibility.
10. Z-order.
11. Layer hierarchy.
12. Object selection.
13. Multiple selection.
14. Object dragging.
15. Transform handles.
16. Zoom.
17. Pan.
18. Grid.
19. Snapping.
20. Alignment guides.

Supported objects should initially include:

- Rectangle.
- Circle.
- Ellipse.
- Line.
- Polygon.
- Text.
- SVG asset.
- Image asset.

Implement coordinate transformations correctly.

Separate world coordinates from screen coordinates.

Do not implement the scene graph as a collection of unrelated React components.

The rendering engine must be independent from the React UI.

Performance matters.

Avoid unnecessary full-scene re-renders during every pointer movement.

Acceptance criteria:

- Users can create and select objects.
- Objects can be moved and transformed.
- Multiple objects can exist.
- Layers and hierarchy work.
- Zoom and pan work smoothly.
- The scene can be saved and reopened.
- Rendering is stable at different zoom levels.

---

# PHASE 4 — VECTOR DRAWING AND CHARACTER CREATION

Objective:

Allow users to create their own characters and artwork.

Build a usable drawing system.

Implement:

1. Pen tool.
2. Freehand drawing.
3. Basic vector paths.
4. Stroke settings.
5. Fill settings.
6. Color picker.
7. Shape editing.
8. Path selection.
9. Point manipulation.
10. Layer grouping.
11. Duplicate.
12. Copy and paste.
13. Alignment.
14. Import SVG.
15. Import PNG.
16. Basic text tool.

Character creation:

Allow users to create a character using separate objects and layers.

For example:

Character: Boy

- Head.
- Hair.
- Left eye.
- Right eye.
- Mouth.
- Body.
- Left arm.
- Right arm.
- Left leg.
- Right leg.

Users should be able to group these parts into a reusable character.

Implement character metadata.

Allow users to save characters in a reusable project library.

A character should be insertable into multiple scenes without recreating it.

Provide an approachable character organization experience.

Do not attempt advanced mesh deformation yet.

Acceptance criteria:

- User can draw basic vector artwork.
- User can import and edit supported assets.
- User can assemble a character.
- Character parts remain independently selectable.
- Character can be reused in multiple scenes.
- Projects save correctly.

---

# PHASE 5 — TIMELINE AND MANUAL KEYFRAME ANIMATION

Objective:

Build a functional animation timeline.

This is a core product feature.

Implement:

1. Timeline ruler.
2. Playhead.
3. Frame numbering.
4. Time display.
5. Playback controls.
6. Frame rate settings.
7. Track management.
8. Layer-to-track relationships.
9. Keyframe creation.
10. Keyframe selection.
11. Keyframe deletion.
12. Keyframe movement.
13. Keyframe duplication.
14. Keyframe interpolation.
15. Animation playback.
16. Timeline zoom.
17. Timeline scrolling.
18. Track resizing.

Initially support keyframes for:

- Position X.
- Position Y.
- Rotation.
- Scale X.
- Scale Y.
- Opacity.

Implement interpolation modes:

- Linear.
- Ease in.
- Ease out.
- Ease in and out.
- Step.
- Custom easing where practical.

Users should be able to:

1. Select an object.
2. Move the playhead.
3. Change the object's position.
4. Create a keyframe.
5. Move to another frame.
6. Change the object's position again.
7. Preview the animation.

The system should interpolate between keyframes.

Implement onion-skinning later in this phase if practical.

The timeline must feel like a real animation editor, not a static table.

Acceptance criteria:

- Manual keyframing works.
- Animations play correctly.
- Timeline scrubbing updates the canvas.
- Keyframes can be edited.
- Undo and redo work.
- Playback timing is consistent with the selected frame rate.

---

# PHASE 6 — CHARACTER RIGGING AND ADVANCED ANIMATION

Objective:

Make characters genuinely animatable.

Implement a custom skeletal animation system.

Features:

1. Bone creation.
2. Bone hierarchy.
3. Joint creation.
4. Bone connections.
5. Bone selection.
6. Bone rotation.
7. Bone constraints.
8. Parent-child transforms.
9. Inverse kinematics.
10. Character rig saving.
11. Reusable rigs.
12. Animation clips.
13. Animation clip blending where feasible.

Allow users to create:

- Walk cycles.
- Run cycles.
- Jump animations.
- Sitting animations.
- Talking animations.
- Hand gestures.
- Facial expressions.
- Idle animations.

Support animation of individual body parts.

Design an intuitive rigging workflow.

A beginner should be able to understand how to connect a character's arm, body and leg without studying complex animation software documentation.

Do not build an unnecessarily complicated rigging UI.

Advanced features to investigate after basic skeletal animation works:

- Mesh deformation.
- Skinning weights.
- IK chains.
- Facial controls.
- Animation state machines.
- Reusable motion presets.

Acceptance criteria:

- Characters can be rigged.
- Bones influence their intended body parts.
- Character movement looks coherent.
- Reusable animation clips work.
- Rigs survive saving and reopening.

---

# PHASE 7 — STORY STUDIO AND MULTI-SCENE MANAGEMENT

Objective:

Turn the editor into a storytelling application.

Users should be able to create an entire story rather than a single animation.

Implement:

1. Scene manager.
2. Scene creation.
3. Scene duplication.
4. Scene deletion.
5. Scene ordering.
6. Scene duration.
7. Scene backgrounds.
8. Character placement.
9. Scene transitions.
10. Camera settings.
11. Script editor.
12. Dialogue editor.
13. Character assignment.

Script editor:

Allow users to write scripts in a structured format.

Example:

Scene 1 — Bedroom

Action:
A boy sits on his bed looking at his phone.

Dialogue:
Boy: "I wonder if anyone replied."

Action:
His phone receives a notification.

Dialogue:
Boy: "Wait, what?"

The application should understand:

- Scene headings.
- Action descriptions.
- Character names.
- Dialogue.
- Narration.
- Timing.
- Emotional direction.

Keep scripts editable.

Allow users to select a line of dialogue and jump to the associated scene or audio clip.

Do not force users into a screenplay format if they prefer writing freely.

Acceptance criteria:

- Multiple scenes work.
- Scenes can be reordered.
- Characters can appear in multiple scenes.
- Script content is saved.
- Scene and timeline navigation are synchronized.

---

# PHASE 8 — AUDIO STUDIO AND MANUAL AUDIO EDITING

Objective:

Build a genuine audio editing workflow inside the application.

Manual audio functionality is mandatory.

Users must never need ElevenLabs to add audio.

Implement:

1. Audio file import.
2. Audio preview.
3. Audio waveform generation.
4. Audio waveform display.
5. Audio tracks.
6. Audio clips.
7. Clip positioning.
8. Clip trimming.
9. Clip splitting.
10. Clip duplication.
11. Clip deletion.
12. Volume adjustment.
13. Fade in.
14. Fade out.
15. Audio synchronization.
16. Playback synchronization.
17. Audio track mute.
18. Audio track solo.
19. Multiple audio tracks.

Support:

- Voiceovers.
- Character dialogue.
- Background music.
- Sound effects.
- Ambient sounds.

Users should be able to drag an audio file onto the timeline.

Audio clips must be movable independently of animation keyframes.

The timeline playhead should synchronize audio and animation.

Implement proper audio preview and playback controls.

Plan for mixing multiple audio tracks.

Acceptance criteria:

- Users can import their own audio.
- Audio can be positioned on the timeline.
- Audio can be trimmed and split.
- Waveforms display correctly.
- Playback is synchronized with the animation.
- Projects preserve audio references.

---

# PHASE 9 — ELEVENLABS VOICE INTEGRATION

Objective:

Allow users to generate voiceovers and dialogue using ElevenLabs.

Users should supply their own ElevenLabs API key.

Implement a dedicated voice settings area.

Features:

1. API key configuration.
2. Secure credential storage.
3. Connection testing.
4. Available voice browsing.
5. Voice preview.
6. Voice assignment to characters.
7. Narrator voice assignment.
8. Text-to-speech generation.
9. Speech settings.
10. Audio preview.
11. Regenerate individual dialogue lines.
12. Generated audio management.
13. Add generated audio to the timeline.

Example:

Character: Boy

Voice: Selected ElevenLabs voice.

Dialogue:
"Wait, what happened?"

The application should generate the audio and add it to the relevant dialogue track.

Users should be able to regenerate one line without regenerating the entire scene.

Generated audio must be saved locally and associated with the relevant dialogue.

Provide clear API errors, usage feedback and generation progress.

Never expose API keys in logs or project files.

Design a provider abstraction so other voice services can be added in the future.

Future capability:

- Speech alignment.
- Lip-sync generation.
- Phoneme/viseme timing.
- Automatic mouth animation.

Do not pretend lip-sync is implemented until it actually works.

Acceptance criteria:

- User can configure an API key.
- Voice list can be retrieved.
- Audio can be generated.
- Generated audio can be previewed.
- Generated audio can be added to the timeline.
- Individual lines can be regenerated.

---

# PHASE 10 — CLAUDE AI CREATIVE ASSISTANT

Objective:

Make Claude understand and modify actual animation projects.

This is a major differentiator.

The AI assistant must not merely provide advice.

It should have access to a controlled set of application tools.

Examples:

create_scene
create_character
create_shape
create_text
move_object
resize_object
rotate_object
create_animation
create_keyframe
create_bone
create_dialogue
assign_voice
generate_voiceover
import_asset
add_audio_clip
create_transition
update_scene_duration

Use typed, validated tool definitions.

Every tool should operate through the same project command system used by manual editing.

The AI must not receive unrestricted filesystem access or arbitrary system-command execution through this interface.

## Project awareness

Claude should understand:

- Current scene.
- Selected character.
- Existing characters.
- Object hierarchy.
- Timeline.
- Animation clips.
- Audio tracks.
- Dialogue.
- Project frame rate.
- Scene duration.

Avoid sending huge project documents unnecessarily.

Create a project-context builder that provides relevant information.

## Example AI workflow

User:

"Create a small cartoon boy sitting in a bedroom."

Claude:

1. Creates a scene.
2. Creates the bedroom background.
3. Creates or assembles the boy character.
4. Adds the character to the scene.
5. Creates editable objects.
6. Organizes the character layers.

User:

"Make him receive a notification and look surprised."

Claude:

1. Adds a phone or notification element.
2. Creates an animation for the notification.
3. Adds appropriate character movement.
4. Changes facial expression.
5. Creates keyframes.
6. Updates the timeline.

User:

"Give him a deeper voice."

Claude:

1. Identifies the character.
2. Checks the assigned voice.
3. Offers an appropriate voice choice.
4. Updates the assignment when approved.
5. Regenerates dialogue when requested.

## AI interaction requirements

- Show which changes Claude is making.
- Show progress.
- Show errors clearly.
- Allow users to undo AI changes.
- Support confirmation for destructive operations.
- Keep AI changes editable.
- Provide previews before major changes where useful.
- Do not silently overwrite user work.

Support multi-step operations through transactions.

Claude should be able to explain what it changed.

Acceptance criteria:

- Claude can read project context.
- Claude can create editable objects.
- Claude can create keyframes.
- Claude can modify existing objects.
- Claude can interact with audio and dialogue tools.
- AI changes can be undone.
- Invalid AI commands are rejected safely.

---

# PHASE 11 — AI STORY-TO-ANIMATION WORKFLOW

Objective:

Create a complete natural-language storytelling workflow.

A user should be able to describe an entire animation.

Example:

"Create a short 30-second cartoon about a boy who wakes up, checks his phone, receives a surprising message and runs out of his room."

The system should break this down into:

1. Story structure.
2. Scenes.
3. Characters.
4. Backgrounds.
5. Character actions.
6. Dialogue.
7. Animation timing.
8. Audio requirements.
9. Camera directions.
10. Scene transitions.

Show users a structured preview before generating the complete scene.

Allow them to modify the story before applying it.

Do not create one flat video output.

Generate an editable project containing scenes, objects, animations and dialogue.

Allow users to regenerate individual scenes or actions.

AI should preserve existing user-created content unless instructed otherwise.

Acceptance criteria:

- User can describe a story.
- AI generates a structured scene plan.
- User can review the plan.
- AI creates actual editable scene elements.
- User can manually modify generated elements.
- Regenerating one scene does not destroy unrelated scenes.

---

# PHASE 12 — CAMERA, TRANSITIONS AND CINEMATIC TOOLS

Objective:

Add professional storytelling controls.

Implement:

- Camera object.
- Camera position.
- Camera zoom.
- Camera rotation.
- Camera keyframes.
- Pan movements.
- Zoom movements.
- Scene transitions.
- Fade in.
- Fade out.
- Cut.
- Basic dissolve.
- Scene timing.
- Composition guides.
- Preview quality settings.

Allow users to create cinematic camera movement manually.

Claude should also be able to create camera movement using the same command architecture.

Do not turn the software into a full nonlinear video editor.

The primary focus remains 2D animation and storytelling.

Acceptance criteria:

- Camera can be animated.
- Camera movement is synchronized with the timeline.
- Scene transitions work.
- Final playback respects scene timing.

---

# PHASE 13 — PREVIEW AND VIDEO EXPORT

Objective:

Make projects exportable into finished videos.

Implement:

- Full project preview.
- Scene preview.
- Frame preview.
- Export settings.
- Resolution settings.
- Frame rate settings.
- Audio mixing.
- Export progress.
- Export cancellation.
- Export error handling.

Support formats where practical:

- MP4.
- GIF.
- PNG image sequence.
- WAV audio export.

Use FFmpeg as the encoding layer.

Design a deterministic rendering pipeline.

The exported video must match the editor preview as closely as possible.

Do not rely on screen recording for export.

Acceptance criteria:

- Full animation can be exported.
- Audio is included.
- Scene transitions render correctly.
- Frame rate is respected.
- Export errors are handled.
- Exported files play correctly in external players.

---

# PHASE 14 — PRODUCTION HARDENING AND RELEASE

Objective:

Prepare the application for real users.

Implement and verify:

1. Crash recovery.
2. Reliable autosave.
3. Project backups.
4. Undo/redo reliability.
5. Memory management.
6. Asset cleanup.
7. Rendering performance.
8. Error reporting.
9. Logging.
10. Secure API key storage.
11. Application settings.
12. Keyboard shortcuts.
13. Accessibility.
14. Installer generation.
15. Application updates architecture.
16. Documentation.

Test on Windows first.

Test with a realistic project containing:

- Multiple scenes.
- Multiple characters.
- Many scene objects.
- Multiple animation tracks.
- Several audio tracks.
- Generated dialogue.
- Camera animation.
- Scene transitions.

Test on an ordinary laptop with 16 GB RAM.

Do not optimize only for high-end development machines.

Do not claim the application is production-ready based only on successful compilation.

---

# 9. UI/UX QUALITY REQUIREMENTS

The UI is as important as the animation engine.

Follow these rules:

- Every workspace must have a clear purpose.
- Canvas must remain the visual priority.
- Avoid excessive empty space.
- Avoid oversized toolbars.
- Avoid unnecessary permanent sidebars.
- Keep controls contextual.
- Use familiar editing interactions.
- Support drag and drop.
- Support keyboard shortcuts.
- Use tooltips.
- Provide clear empty states.
- Make first-time usage understandable.
- Keep advanced controls accessible without overwhelming beginners.

Use a consistent design system.

Define:

- Spacing tokens.
- Typography.
- Colors.
- Borders.
- Shadows.
- Icon sizes.
- Button sizes.
- Panel behavior.
- Modal behavior.
- Interaction states.

Do not randomly style individual components.

Do not use emoji as primary application icons.

Use a consistent Lucide icon system or another coherent icon library.

All important interactions must have hover, active, disabled, loading and error states where appropriate.

---

# 10. PERFORMANCE REQUIREMENTS

The target is a smooth desktop editing experience.

Prioritize:

- Efficient rendering.
- Avoiding unnecessary React renders.
- Efficient scene graph updates.
- Efficient timeline rendering.
- Asset caching.
- Audio resource management.
- Playback stability.
- Memory management.

Use virtualization for large timelines where needed.

Do not re-render thousands of keyframes on every pointer movement.

Separate playback calculations from UI rendering.

Keep the editor responsive while Claude is generating content or ElevenLabs is generating audio.

The AI assistant must never block manual editing.

---

# 11. SECURITY AND DATA OWNERSHIP

The application should be local-first.

Requirements:

- API keys stored securely using OS credential storage.
- No credentials in project JSON.
- No credentials in logs.
- No unrestricted AI filesystem access.
- Validate AI tool arguments.
- Validate imported assets.
- Handle malformed project files safely.
- Confirm destructive actions.
- Never upload user projects without explicit permission.

Cloud sync, accounts and subscriptions can be considered in a future release.

Do not introduce a mandatory server just to make the desktop application work.

---

# 12. ENGINEERING STANDARDS

Follow these rules throughout development:

- TypeScript strict mode.
- Small, focused modules.
- Clear separation of concerns.
- Reusable components.
- Explicit types.
- Predictable state management.
- Unit tests for core engine logic.
- Integration tests for project operations.
- End-to-end tests for critical workflows.
- No massive components containing the entire application.
- No duplicated business logic.
- No fake placeholder functionality.
- No unnecessary dependencies.
- No hardcoded API secrets.
- No silent exception handling.
- No unnecessary abstractions.

Maintain documentation as the architecture evolves.

---

# 13. REQUIRED WORKING METHOD

VERY IMPORTANT: BUILD ONE PHASE AT A TIME.

Do not implement all fourteen phases in one go.

At the start:

1. Inspect the repository.
2. Read existing documentation.
3. Understand the current state.
4. Produce the Phase 0 architecture and implementation plan.
5. Identify any missing decisions.
6. Implement Phase 0 only.

After completing Phase 0:

- Run all checks.
- Test the desktop application.
- Document what works.
- Document what remains incomplete.
- Update DEVELOPMENT_STATUS.md.
- Present the implementation summary.

Then STOP and wait for my approval before starting Phase 1.

Follow this exact process for every subsequent phase.

If I approve a phase, implement only that phase.

If a phase is too large, divide it into smaller milestones without compromising the architecture.

Do not skip acceptance criteria.

Do not mark a feature as completed unless it has actually been implemented and verified.

If something is technically infeasible in the current architecture, explain why and propose an alternative before making a major architectural change.

Do not replace complex requirements with superficial mockups.

---

# 14. FINAL PRODUCT EXPECTATION

The final application should allow a creator to open the desktop application and:

1. Create a new project.
2. Create or import characters.
3. Draw and modify artwork.
4. Build scenes.
5. Rig characters.
6. Animate characters manually.
7. Create keyframes.
8. Write scripts.
9. Add dialogue.
10. Import their own audio.
11. Generate voices using ElevenLabs.
12. Ask Claude to modify their animation.
13. Manually refine AI-generated results.
14. Add music and sound effects.
15. Create camera movements.
16. Preview the complete story.
17. Export a finished video.

The application should be useful even if the user never connects an AI service.

The software must feel like a real desktop creative application that someone would enjoy using every day.

Our priority is not to implement the largest number of features as quickly as possible.

Our priority is to build a reliable animation engine, a genuinely intuitive editing experience and a powerful AI assistant on top of it.

START WITH PHASE 0 ONLY.

Inspect the codebase and begin the architecture and foundation work. Do not proceed to Phase 1 until I explicitly approve it.