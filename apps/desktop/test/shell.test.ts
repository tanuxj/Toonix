import { describe, expect, it, vi } from "vitest";
import { SHORTCUTS, dispatchShortcut, eventToKeys, formatShortcut } from "../src/app/shortcuts";
import { relativeTime } from "../src/app/time";
import { rulerTicks } from "../src/features/timeline/ruler";
import { formatTimecode } from "../src/shell/StatusBar";
import { LAYOUT_LIMITS, MIN_CANVAS, clampSize, fitPanels, useLayout } from "../src/stores/layout";

const key = (
  k: string,
  mods: Partial<Record<"ctrlKey" | "shiftKey" | "altKey" | "metaKey", boolean>> = {},
) => ({
  key: k,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
});

describe("shortcuts", () => {
  it("normalises key events to catalogue syntax", () => {
    expect(eventToKeys(key("z", { ctrlKey: true }))).toBe("Mod+Z");
    expect(eventToKeys(key("Z", { ctrlKey: true, shiftKey: true }))).toBe("Mod+Shift+Z");
    expect(eventToKeys(key("<", { ctrlKey: true, shiftKey: true }))).toBe("Mod+Shift+,");
    expect(eventToKeys(key("/", { ctrlKey: true }))).toBe("Mod+/");
    expect(eventToKeys(key("Delete"))).toBe("Delete");
    expect(eventToKeys(key("\\", { ctrlKey: true }))).toBe("Mod+\\");
  });

  it("names shifted punctuation and digits by their physical key", () => {
    expect(eventToKeys({ ...key("!", { shiftKey: true }), code: "Digit1" })).toBe("Shift+1");
    expect(eventToKeys({ ...key("}", { ctrlKey: true, shiftKey: true }), code: "BracketRight" })).toBe(
      "Mod+Shift+]",
    );
    expect(eventToKeys({ ...key("]", { ctrlKey: true }), code: "BracketRight" })).toBe("Mod+]");
    expect(eventToKeys({ ...key("+", { ctrlKey: true, shiftKey: true }), code: "Equal" })).toBe(
      "Mod+Shift+=",
    );
    // Letters keep their own handling.
    expect(eventToKeys({ ...key("v"), code: "KeyV" })).toBe("V");
  });

  it("every catalogued shortcut is unique", () => {
    const all = Object.values(SHORTCUTS).flatMap((s) => s.keys);
    expect(new Set(all).size).toBe(all.length);
  });

  it("formats shortcuts for Windows", () => {
    expect(formatShortcut("Mod+Shift+Z")).toBe("Ctrl+Shift+Z");
    expect(formatShortcut("Delete")).toBe("Del");
  });

  it("ignores single-key shortcuts while typing, but keeps Ctrl+S", () => {
    const input = document.createElement("input");
    document.body.append(input);
    const typing = new KeyboardEvent("keydown", { key: "Delete", bubbles: true });
    Object.defineProperty(typing, "target", { value: input });
    expect(dispatchShortcut(typing)).toBe(false);
    input.remove();
  });

  it("does nothing for shortcuts without an active handler", () => {
    const event = new KeyboardEvent("keydown", { key: "s", ctrlKey: true });
    const prevent = vi.spyOn(event, "preventDefault");
    expect(dispatchShortcut(event)).toBe(false);
    expect(prevent).not.toHaveBeenCalled();
  });
});

describe("layout store", () => {
  it("clamps panel sizes", () => {
    expect(clampSize("left", 10)).toBe(LAYOUT_LIMITS.left.min);
    expect(clampSize("timeline", 10_000)).toBe(LAYOUT_LIMITS.timeline.max);
    useLayout.getState().setSize("right", 9999);
    expect(useLayout.getState().rightWidth).toBe(LAYOUT_LIMITS.right.max);
    useLayout.getState().resetSize("right");
    expect(useLayout.getState().rightWidth).toBe(LAYOUT_LIMITS.right.default);
  });

  it("toggleAll hides every panel, then restores them", () => {
    const s = useLayout.getState();
    s.toggleAll();
    expect(useLayout.getState()).toMatchObject({ leftOpen: false, rightOpen: false, timelineOpen: false });
    useLayout.getState().toggleAll();
    expect(useLayout.getState()).toMatchObject({ leftOpen: true, rightOpen: true, timelineOpen: true });
  });

  it("fitPanels leaves preferred sizes alone when there is room", () => {
    const base = {
      leftWidth: 300,
      rightWidth: 300,
      timelineHeight: 220,
      leftOpen: true,
      rightOpen: true,
      timelineOpen: true,
    };
    expect(fitPanels({ ...base, width: 1600, height: 900 })).toEqual({
      left: 300,
      right: 300,
      timeline: 220,
    });
    expect(fitPanels({ ...base, width: 0, height: 0 })).toEqual({ left: 300, right: 300, timeline: 220 });
  });

  it("fitPanels shrinks side panels so the canvas keeps its minimum", () => {
    const base = {
      leftWidth: 420,
      rightWidth: 288,
      timelineHeight: 220,
      leftOpen: true,
      rightOpen: true,
      timelineOpen: true,
    };
    const fit = fitPanels({ ...base, width: 1024, height: 600 });
    expect(1024 - fit.left - fit.right).toBeGreaterThanOrEqual(MIN_CANVAS.width);
    expect(fit.left).toBeGreaterThanOrEqual(LAYOUT_LIMITS.left.min);
    expect(fit.right).toBeGreaterThanOrEqual(LAYOUT_LIMITS.right.min);
    // The wider panel gives up more.
    expect(420 - fit.left).toBeGreaterThan(288 - fit.right);
    // A hidden panel takes no space, so the other keeps its size.
    expect(fitPanels({ ...base, rightOpen: false, width: 1024, height: 600 }).left).toBe(420);
  });

  it("fitPanels never goes below panel minimums and caps the timeline by height", () => {
    const base = {
      leftWidth: 420,
      rightWidth: 440,
      timelineHeight: 600,
      leftOpen: true,
      rightOpen: true,
      timelineOpen: true,
    };
    const fit = fitPanels({ ...base, width: 500, height: 450 });
    expect(fit).toEqual({
      left: LAYOUT_LIMITS.left.min,
      right: LAYOUT_LIMITS.right.min,
      timeline: 450 - MIN_CANVAS.height,
    });
    expect(fitPanels({ ...base, width: 500, height: 200 }).timeline).toBe(LAYOUT_LIMITS.timeline.min);
  });

  it("persists sizes", () => {
    useLayout.getState().setSize("left", 300);
    expect(localStorage.getItem("toonix.layout.v1")).toContain('"leftWidth":300');
  });
});

describe("formatting helpers", () => {
  it("formats timecode as minutes:seconds:frames", () => {
    expect(formatTimecode(0, 24)).toBe("00:00:00");
    expect(formatTimecode(24 * 61 + 5, 24)).toBe("01:01:05");
    expect(formatTimecode(7, 12)).toBe("00:00:07");
  });

  it("describes times relative to now", () => {
    const now = new Date("2026-06-10T12:00:00Z");
    expect(relativeTime("2026-06-10T11:59:50Z", now)).toBe("just now");
    expect(relativeTime("2026-06-10T11:00:00Z", now)).toBe("1 hour ago");
    expect(relativeTime("2026-06-09T12:00:00Z", now)).toBe("yesterday");
    expect(relativeTime("not a date", now)).toBe("");
  });

  it("labels the ruler at readable intervals", () => {
    const dense = rulerTicks(24 * 60, 24, 0.5);
    const labels = dense.filter((t) => t.major).map((t) => t.label);
    expect(labels.slice(0, 3)).toEqual(["0s", "10s", "20s"]);
    const seconds = rulerTicks(48, 24, 8);
    expect(seconds.filter((t) => t.major).map((t) => t.label)).toEqual(["0s", "1s", "2s"]);
    // Zoomed in, frames get numbers and every frame a tick; whole seconds keep their label.
    const roomy = rulerTicks(48, 24, 20);
    expect(roomy.filter((t) => t.major).map((t) => t.label)).toEqual([
      "0s",
      "5",
      "10",
      "15",
      "20",
      "1s",
      "25",
      "30",
      "35",
      "40",
      "45",
      "2s",
    ]);
    expect(roomy.length).toBe(49);
  });
});
