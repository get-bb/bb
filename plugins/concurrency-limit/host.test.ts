import { beforeEach, describe, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({
  platform: vi.fn<() => string>(),
  freemem: vi.fn<() => number>(),
  totalmem: vi.fn<() => number>(),
}));
const execHostFile = vi.hoisted(() => vi.fn());

vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  ...os,
}));
vi.mock("@get-bb/plugin-sdk/process", () => ({
  experimental_execHostFile: execHostFile,
}));

const { default: hostEntry } = await import("./host.js");

function getMemory(signal = new AbortController().signal) {
  const handler = hostEntry.handlers.getMemory as (
    input: null,
    context: { signal: AbortSignal },
  ) => Promise<unknown>;
  return handler(null, { signal });
}

beforeEach(() => {
  vi.clearAllMocks();
  os.totalmem.mockReturnValue(16 * 16384);
  os.freemem.mockReturnValue(2 * 16384);
});

describe("getMemory", () => {
  it("reads vm_stat on macOS with the call's abort signal and a short timeout", async () => {
    os.platform.mockReturnValue("darwin");
    execHostFile.mockResolvedValue({
      stdout: [
        "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
        "Pages free:                                    1.",
        "Pages inactive:                                5.",
        "Pages speculative:                             2.",
      ].join("\n"),
      stderr: "",
    });
    const controller = new AbortController();

    await expect(getMemory(controller.signal)).resolves.toEqual({
      totalBytes: 16 * 16384,
      availableBytes: 8 * 16384,
    });
    expect(execHostFile).toHaveBeenCalledWith("vm_stat", [], {
      signal: controller.signal,
      timeout: 1_000,
    });
  });

  it("reports nothing on macOS when vm_stat fails instead of using free pages", async () => {
    os.platform.mockReturnValue("darwin");
    execHostFile.mockRejectedValue(new Error("timed out"));

    await expect(getMemory()).resolves.toBeNull();
  });

  it("uses the OS available memory on other platforms", async () => {
    os.platform.mockReturnValue("linux");

    await expect(getMemory()).resolves.toEqual({
      totalBytes: 16 * 16384,
      availableBytes: 2 * 16384,
    });
    expect(execHostFile).not.toHaveBeenCalled();
  });
});
