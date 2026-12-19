import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { BackendError, backend, isDesktop } from "../src/platform/backend";
import { SAMPLE_INFO } from "./fixtures";

afterEach(() => {
  clearMocks();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe("backend bridge", () => {
  it("reports a clear error outside the desktop window", async () => {
    expect(isDesktop()).toBe(false);
    await expect(backend.appInfo()).rejects.toMatchObject({ code: "not_desktop" });
  });

  it("calls the app_info command", async () => {
    const calls: string[] = [];
    mockIPC((cmd) => {
      calls.push(cmd);
      return SAMPLE_INFO;
    });
    expect(isDesktop()).toBe(true);
    await expect(backend.appInfo()).resolves.toEqual(SAMPLE_INFO);
    expect(calls).toEqual(["app_info"]);
  });

  it("turns Rust AppError payloads into BackendError with the same code", async () => {
    mockIPC(() => {
      // Tauri rejects with the serialized AppError object, not an Error instance.
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      throw { code: "unavailable", message: "Documents folder unavailable" };
    });
    const error = await backend.appInfo().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BackendError);
    expect(error).toMatchObject({ code: "unavailable", message: "Documents folder unavailable" });
  });

  it("wraps plain string errors", async () => {
    mockIPC(() => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      throw "command app_info not found";
    });
    await expect(backend.appInfo()).rejects.toMatchObject({
      code: "backend",
      message: "command app_info not found",
    });
  });
});
