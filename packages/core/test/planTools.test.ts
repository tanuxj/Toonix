import { describe, expect, it } from "vitest";
import { storyPlanSchemas } from "../src/index.js";

describe("story plan tool schemas", () => {
  it("are plain objects the AI providers accept (no references, required fields only where needed)", () => {
    const { plan, scene } = storyPlanSchemas();
    expect(plan.type).toBe("object");
    expect(scene.type).toBe("object");
    const text = JSON.stringify(plan);
    expect(text).not.toContain("$ref");
    // Fields with defaults can be left out; only the essentials are required.
    expect(plan.required).toEqual(["title", "scenes"]);
    const sceneRequired = (scene.required as string[]).sort();
    expect(sceneRequired).toEqual(["durationSec", "key", "title"]);
    // Small enough to send with every request.
    expect(text.length).toBeLessThan(20_000);
  });
});
