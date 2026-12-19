import {
  distanceToSegment,
  type BoneId,
  type CharacterId,
  type NodeId,
  type Point,
  type PropertyTrack,
  type Scene,
} from "@toonix/core";
import { toScreen, type ResolvedBone } from "@toonix/engine";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useTool } from "../src/features/canvas/canvasState";
import { useRig } from "../src/features/rig/rigState";
import { useTimelineSession, useTimelineView } from "../src/features/timeline/timelineState";
import { useStudio } from "../src/stores/studio";
import { FakeSceneView } from "./fakeSceneView";
import { createProject, editorDoc, press, useAppHarness } from "./harness";

useAppHarness();

function view() {
  const v = FakeSceneView.current;
  if (!v) throw new Error("No scene view");
  return v;
}

function scene(): Scene {
  const doc = editorDoc();
  return doc.scenes[doc.sceneOrder[0]!]!;
}

function screenOf(p: Point): Point {
  return toScreen(view().camera!, p);
}

function pointer(el: Element, type: string, world: Point, init: MouseEventInit = {}) {
  const s = screenOf(world);
  act(() => {
    el.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: s.x,
        clientY: s.y,
        ...init,
      }),
    );
  });
}

function drag(el: Element, from: Point, to: Point) {
  pointer(el, "pointerdown", from);
  pointer(el, "pointermove", { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
  pointer(el, "pointermove", to);
  pointer(el, "pointerup", to);
}

function drawRect(canvas: Element, x: number, y: number, w: number, h: number): NodeId {
  act(() => {
    useTool.getState().setTool("rect");
  });
  drag(canvas, { x, y }, { x: x + w, y: y + h });
  act(() => {
    useTool.getState().setTool("select");
  });
  return useStudio.getState().selectedNodeIds[0]!;
}

async function makeCharacter() {
  await createProject("Rig");
  const canvas = screen.getByTestId("canvas");
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 500);
  await waitFor(() => {
    expect(FakeSceneView.current?.overlay).toBeTruthy();
  });
  act(() => {
    useTimelineView.setState({ pxPerFrame: 10, autoKey: false, onion: false, loop: true });
    useTimelineSession.setState({ selectedKeys: new Set(), expanded: new Set(), playing: false });
  });
  const head = drawRect(canvas, 400, 400, 200, 200);
  const body = drawRect(canvas, 420, 600, 160, 300);
  act(() => {
    useStudio.getState().select([head, body]);
  });
  fireEvent.click(screen.getByRole("button", { name: "Make character" }));
  const characterId = Object.keys(editorDoc().characters)[0] as CharacterId;
  const instanceId = useStudio.getState().selectedNodeIds[0]!;
  // The new character's name field takes the keyboard; leave it.
  act(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
  return { canvas, head, body, characterId, instanceId };
}

function character(id: CharacterId) {
  return editorDoc().characters[id]!;
}

/** The drawn bone easiest to grab: its middle is farthest from every other bone. */
function grabbable(bones: readonly ResolvedBone[]): { bone: ResolvedBone; mid: Point } {
  let best: { bone: ResolvedBone; mid: Point; d: number } | null = null;
  for (const bone of bones) {
    const mid = { x: (bone.start.x + bone.end.x) / 2, y: (bone.start.y + bone.end.y) / 2 };
    const sm = screenOf(mid);
    const len = Math.hypot(
      screenOf(bone.end).x - screenOf(bone.start).x,
      screenOf(bone.end).y - screenOf(bone.start).y,
    );
    if (len < 30) continue;
    let d = Infinity;
    for (const other of bones) {
      if (other === bone) continue;
      d = Math.min(d, distanceToSegment(sm, screenOf(other.start), screenOf(other.end)));
    }
    if (!best || d > best.d) best = { bone, mid, d };
  }
  if (!best) throw new Error("No bone to grab");
  return best;
}

/** `p` turned by `degrees` around `origin`. */
function turned(p: Point, origin: Point, degrees: number): Point {
  const a = (degrees * Math.PI) / 180;
  const dx = p.x - origin.x;
  const dy = p.y - origin.y;
  return {
    x: origin.x + dx * Math.cos(a) - dy * Math.sin(a),
    y: origin.y + dx * Math.sin(a) + dy * Math.cos(a),
  };
}

function boneTrack(tracks: Readonly<Record<string, PropertyTrack>>, boneId: BoneId) {
  return Object.values(tracks).find(
    (t) => t.target.kind === "bone" && t.target.boneId === boneId && t.property === "rotation",
  );
}

describe("rigging", () => {
  it("adds a skeleton, draws and deletes a bone, and attaches parts", async () => {
    const { canvas, characterId, head } = await makeCharacter();
    act(() => {
      useStudio.getState().editCharacter(characterId, []);
    });
    const bar = screen.getByRole("region", { name: "Character editing" });
    // The Bone tool only appears in Bones mode.
    expect(screen.queryByRole("button", { name: /^Bone \(/ })).toBeNull();
    fireEvent.click(within(bar).getByRole("radio", { name: /Bones/ }));
    expect(screen.getByRole("button", { name: /^Bone \(/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Person (two legs)" }));
    const rigged = character(characterId);
    expect(Object.keys(rigged.bones)).toHaveLength(16);
    // Both parts follow a bone, and the bones are drawn.
    const bound = Object.values(rigged.bones).flatMap((b) => b.boundNodeIds);
    expect(bound).toContain(head);
    expect(bound).toHaveLength(2);
    expect(view().overlay?.bones?.items).toHaveLength(16);

    // Draw a free bone with the Bone tool, away from the skeleton.
    press("b");
    expect(useTool.getState().tool).toBe("bone");
    drag(canvas, { x: 400, y: -200 }, { x: 500, y: -200 });
    const after = character(characterId);
    expect(Object.keys(after.bones)).toHaveLength(17);
    const drawn = useRig.getState().selectedBone as BoneId;
    expect(after.bones[drawn]).toMatchObject({ parentId: null, length: expect.closeTo(100, 0) as number });
    // Its inspector names it and lists the parts it can move.
    const parts = screen.getByRole("list", { name: "Parts this bone moves" });
    fireEvent.click(within(parts).getAllByRole("checkbox")[0]!);
    expect(character(characterId).bones[drawn]!.boundNodeIds).toHaveLength(1);
    // Delete removes the selected bone (and frees its part).
    act(() => {
      document.body.focus();
    });
    fireEvent.keyDown(document.body, { key: "Delete" });
    expect(Object.keys(character(characterId).bones)).toHaveLength(16);
    expect(useRig.getState().selectedBone).toBeNull();
    // Undo brings it back.
    press("z", { ctrl: true });
    expect(Object.keys(character(characterId).bones)).toHaveLength(17);
    // Leaving Bones mode puts the select tool back.
    fireEvent.click(within(bar).getByRole("radio", { name: /Parts/ }));
    expect(useTool.getState().tool).toBe("select");
  });

  it("poses bones in a clip, plays the clip in a scene and poses the placed character", async () => {
    const { canvas, characterId, instanceId } = await makeCharacter();
    act(() => {
      useStudio.getState().editCharacter(characterId, []);
    });
    const bar = screen.getByRole("region", { name: "Character editing" });
    fireEvent.click(within(bar).getByRole("radio", { name: /Bones/ }));
    fireEvent.click(screen.getByRole("button", { name: "Person (two legs)" }));

    // A blank clip, opened in Animate mode.
    fireEvent.click(within(bar).getByRole("radio", { name: /Animate/ }));
    fireEvent.click(within(bar).getByRole("button", { name: "New clip" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Blank clip" }));
    const clip = Object.values(character(characterId).clips)[0]!;
    expect(useRig.getState().clipOf[characterId]).toBe(clip.id);
    expect(screen.getByText(`Clip: ${clip.name}`)).toBeTruthy();

    // Rotate a bone by dragging its middle around its joint.
    const bones = view().scene!.resolved.bones;
    const { bone, mid } = grabbable(bones);
    drag(canvas, mid, turned(mid, bone.start, 30));
    const track = boneTrack(character(characterId).clips[clip.id]!.tracks, bone.boneId);
    expect(track?.keyframes).toHaveLength(1);
    const posed = track!.keyframes[0]!.value;
    expect(posed - bone.bone.rotation).toBeCloseTo(30, 0);
    // The inspector shows the pose of the selected bone at the playhead.
    expect(screen.getByRole("heading", { name: `Pose: ${bone.bone.name}` })).toBeTruthy();
    // The drawn bone moved.
    const moved = view().scene!.resolved.bonesByKey.get(bone.key)!;
    expect(moved.pose.rotation).toBeCloseTo(posed);

    // Back in the scene, play the clip on the placed character.
    fireEvent.click(within(bar).getByRole("button", { name: "Done" }));
    expect(useStudio.getState().selectedNodeIds).toEqual([instanceId]);
    fireEvent.click(screen.getByRole("button", { name: "Play a clip from frame 0" }));
    fireEvent.click(screen.getByRole("menuitem", { name: clip.name }));
    const node = scene().nodes[instanceId]!;
    expect(node.type === "character" ? node.clips : []).toHaveLength(1);
    expect(screen.getByRole("button", { name: new RegExp(`${clip.name} clip on`) })).toBeTruthy();
    const key = `${instanceId}/${bone.boneId}`;
    expect(view().scene!.resolved.bonesByKey.get(key)!.pose.rotation).toBeCloseTo(posed);

    // Pose the placed character's bone in the scene: the key goes on the scene timeline. Bones are on
    // the canvas only while posing, so dragging a selected character still moves it.
    expect(view().overlay?.bones).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pose bones" }));
    expect(view().overlay?.bones?.items).toHaveLength(16);
    const placed = view().scene!.resolved.bonesByKey.get(key)!;
    const placedMid = { x: (placed.start.x + placed.end.x) / 2, y: (placed.start.y + placed.end.y) / 2 };
    drag(canvas, placedMid, turned(placedMid, placed.start, -20));
    expect(useRig.getState().selectedBone).toBe(key);
    const sceneTrack = Object.values(scene().tracks).find(
      (t) => t.target.kind === "instanceBone" && t.target.boneId === bone.boneId,
    );
    expect(sceneTrack).toBeTruthy();
    expect(view().scene!.resolved.bonesByKey.get(key)!.pose.rotation).toBeCloseTo(posed - 20, 0);
    // Selecting something else lets go of the bone and ends posing.
    act(() => {
      useStudio.getState().select([]);
    });
    expect(useRig.getState().selectedBone).toBeNull();
    expect(useRig.getState().posing).toBe(false);
  });
});
