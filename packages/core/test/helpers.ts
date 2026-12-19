import {
  ProjectEditor,
  createProject,
  sequentialIds,
  type ProjectDocument,
  type SceneId,
} from "../src/index.js";

export const NOW = "2026-01-01T00:00:00.000Z";

export function makeProject(): ProjectDocument {
  return createProject({ name: "Test project", now: NOW, ids: sequentialIds(), appVersion: "0.0.0-test" });
}

export function makeEditor(): { editor: ProjectEditor; sceneId: SceneId } {
  const ids = sequentialIds();
  const doc = createProject({ name: "Test project", now: NOW, ids, appVersion: "0.0.0-test" });
  const editor = new ProjectEditor(doc, { ids, now: () => NOW });
  const sceneId = doc.sceneOrder[0]!;
  return { editor, sceneId };
}

export function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(`Expected success, got: ${result.error.message}`);
  return result.value;
}
