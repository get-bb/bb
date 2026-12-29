import { startHost } from "@get-bb/plugin/testing/host";
import { afterEach, describe, expect, it, vi } from "vitest";
import { definePlugin } from "@get-bb/plugin/host";
import { Machine } from "./contract.js";
import { keepAwakeHost } from "./host.js";

function createKeepAwakeHostEntry(deps: Parameters<typeof keepAwakeHost>[1]) {
  return definePlugin({
    provides: [Machine],
    apply: (ctx) => void ctx.provide(Machine, keepAwakeHost(ctx, deps)),
  });
}

function createChild() {
  const listeners = new Map<"error" | "exit", () => void>();
  return {
    kill: vi.fn(() => true),
    once(event: "error" | "exit", listener: () => void) {
      listeners.set(event, listener);
      return this;
    },
    emit(event: "error" | "exit") {
      listeners.get(event)?.();
    },
  };
}

const SET_ENABLED = "svc.keep-awake.machine.setEnabled";

describe("builtin Keep Awake host entry", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("owns and restarts one caffeinate child for its generation", async () => {
    vi.useFakeTimers();
    const firstChild = createChild();
    const secondChild = createChild();
    const spawn = vi
      .fn()
      .mockReturnValueOnce(firstChild)
      .mockReturnValueOnce(secondChild);
    const harness = startHost(
      createKeepAwakeHostEntry({ platform: "darwin", pid: 1234, spawn }),
    );

    await expect(harness.call(SET_ENABLED, { enabled: true })).resolves.toEqual(
      { enabled: true, supported: true },
    );
    await harness.call(SET_ENABLED, { enabled: true });
    expect(spawn).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenCalledWith(
      "/usr/bin/caffeinate",
      ["-i", "-w", "1234"],
      { stdio: "ignore" },
    );
    expect(harness.retained).toBe(1);

    firstChild.emit("exit");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(spawn).toHaveBeenCalledTimes(2);
    await expect(harness.call(SET_ENABLED, { enabled: true })).resolves.toEqual(
      { enabled: true, supported: true },
    );
    await harness.stop();
  });

  it("retries when spawning caffeinate fails synchronously", async () => {
    vi.useFakeTimers();
    const child = createChild();
    const spawn = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("spawn failed");
      })
      .mockReturnValueOnce(child);
    const harness = startHost(
      createKeepAwakeHostEntry({ platform: "darwin", pid: 1234, spawn }),
    );

    await expect(harness.call(SET_ENABLED, { enabled: true })).resolves.toEqual(
      { enabled: false, supported: true },
    );

    await vi.advanceTimersByTimeAsync(1_000);
    expect(spawn).toHaveBeenCalledTimes(2);
    await expect(harness.call(SET_ENABLED, { enabled: true })).resolves.toEqual(
      { enabled: true, supported: true },
    );

    await harness.stop();
  });

  it("holds a Windows execution state for the worker's lifetime", async () => {
    const spawn = vi.fn(() => createChild());
    const harness = startHost(
      createKeepAwakeHostEntry({ platform: "win32", pid: 4321, spawn }),
    );

    await expect(harness.call(SET_ENABLED, { enabled: true })).resolves.toEqual(
      { enabled: true, supported: true },
    );
    expect(spawn).toHaveBeenCalledExactlyOnceWith(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        expect.stringMatching(
          /SetThreadExecutionState\(2147483649\).*Wait-Process -Id 4321$/u,
        ),
      ],
      { stdio: "ignore" },
    );
    await harness.stop();
  });

  it("waits longer between restarts while the child keeps exiting at once", async () => {
    vi.useFakeTimers();
    const children = [createChild(), createChild(), createChild()];
    const spawn = vi
      .fn()
      .mockReturnValueOnce(children[0])
      .mockReturnValueOnce(children[1])
      .mockReturnValueOnce(children[2]);
    const harness = startHost(
      createKeepAwakeHostEntry({ platform: "win32", pid: 4321, spawn }),
    );

    await harness.call(SET_ENABLED, { enabled: true });
    children[0]?.emit("exit");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(spawn).toHaveBeenCalledTimes(2);
    children[1]?.emit("exit");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(spawn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(spawn).toHaveBeenCalledTimes(3);
    await harness.stop();
  });

  it("does not restart a retired generation or let a stale exit stop its replacement", async () => {
    vi.useFakeTimers();
    const children = [createChild(), createChild()];
    const spawn = vi
      .fn()
      .mockReturnValueOnce(children[0])
      .mockReturnValueOnce(children[1]);
    const create = () =>
      startHost(
        createKeepAwakeHostEntry({ platform: "darwin", pid: 1234, spawn }),
      );
    const first = create();
    await first.call(SET_ENABLED, { enabled: true });
    children[0].emit("error");
    await first.stop();
    const next = create();
    await next.call(SET_ENABLED, { enabled: true });
    children[0].emit("exit");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(children[1].kill).not.toHaveBeenCalled();
    expect(next.retained).toBe(1);
    await next.stop();
    expect(children[1].kill).toHaveBeenCalledOnce();
  });

  it("never spawns on unsupported hosts", async () => {
    const spawn = vi.fn(() => createChild());
    const harness = startHost(
      createKeepAwakeHostEntry({ platform: "linux", pid: 1234, spawn }),
    );

    await expect(harness.call(SET_ENABLED, { enabled: true })).resolves.toEqual(
      { enabled: false, supported: false },
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  it("stops its child on disable and generation disposal", async () => {
    const firstChild = createChild();
    const secondChild = createChild();
    const spawn = vi
      .fn()
      .mockReturnValueOnce(firstChild)
      .mockReturnValueOnce(secondChild);
    const harness = startHost(
      createKeepAwakeHostEntry({ platform: "darwin", pid: 1234, spawn }),
    );

    await harness.call(SET_ENABLED, { enabled: true });
    await harness.call(SET_ENABLED, { enabled: false });
    expect(firstChild.kill).toHaveBeenCalledWith("SIGTERM");
    expect(harness.retained).toBe(0);

    await harness.call(SET_ENABLED, { enabled: true });
    expect(harness.retained).toBe(1);
    await harness.stop();
    expect(secondChild.kill).toHaveBeenCalledWith("SIGTERM");
    expect(harness.retained).toBe(0);
  });
});
