import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hasUncommittedChanges as provisioningDirty } from "../src/git.js";
import {
  hasUncommittedChanges,
  runGit,
  WORKSPACE_STATUS_GIT_TIMEOUT_MS,
} from "../src/workspace-git.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("@get-bb/plugin-sdk/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@get-bb/plugin-sdk/host")>()),
  experimental_spawnPortableOutputProcess: spawn,
}));

function child() {
  return Object.assign(new EventEmitter(), {
    kill: vi.fn(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
}

const children: ReturnType<typeof child>[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  spawn.mockImplementation(() => {
    const process = child();
    children.push(process);
    return process;
  });
});

afterEach(async () => {
  for (const process of children) {
    process.emit("close", 0, null);
    await vi.advanceTimersByTimeAsync(0);
  }
  children.length = 0;
  spawn.mockReset();
  vi.useRealTimers();
});

it("keeps local Git capacity for another checkout during repeated dirty reads", async () => {
  const reads = Array.from({ length: 6 }, () =>
    hasUncommittedChanges("/a", { priority: "interactive" }),
  );
  await vi.advanceTimersByTimeAsync(0);
  const discovery = runGit(["rev-parse", "--show-toplevel"], {
    cwd: "/b",
    priority: "interactive",
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(spawn.mock.calls.map(([request]) => request.cwd)).toEqual([
    "/a",
    "/b",
  ]);
  children[1]!.stdout.write("/b\n");
  children[1]!.emit("close", 0, null);
  await expect(discovery).resolves.toMatchObject({ stdout: "/b\n" });

  children[0]!.emit("close", 0, null);
  await expect(reads[0]).resolves.toBe(false);
  for (const read of reads.slice(1)) {
    await vi.advanceTimersByTimeAsync(0);
    const active = children.at(-1)!;
    active.stdout.write("?? new\n");
    active.emit("close", 0, null);
    await expect(read).resolves.toBe(true);
  }
});

it("bounds dirty reads even before child close and permits a fresh retry", async () => {
  const active = hasUncommittedChanges("/a");
  const queued = provisioningDirty("/a");
  const results = Promise.allSettled([active, queued]);
  await vi.advanceTimersByTimeAsync(WORKSPACE_STATUS_GIT_TIMEOUT_MS);
  expect(children).toHaveLength(1);
  await expect(results).resolves.toMatchObject([
    { status: "rejected", reason: { code: "git_command_timeout" } },
    { status: "rejected", reason: { code: "git_command_timeout" } },
  ]);
  const retry = hasUncommittedChanges("/a");
  await vi.advanceTimersByTimeAsync(1000);
  expect(children).toHaveLength(1);
  if (process.platform !== "win32") {
    expect(children[0]!.kill.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
  }
  children[0]!.emit("close", null, "SIGKILL");
  await vi.advanceTimersByTimeAsync(0);
  expect(children).toHaveLength(2);
  children[1]!.stdout.write(" M tracked\n");
  children[1]!.emit("close", 0, null);
  await expect(retry).resolves.toBe(true);
});

it("cancels a queued check without stopping the active check or spawning later", async () => {
  const active = hasUncommittedChanges("/a");
  const controller = new AbortController();
  const queued = hasUncommittedChanges("/a", { signal: controller.signal });
  await vi.advanceTimersByTimeAsync(0);
  expect(children).toHaveLength(1);
  controller.abort();
  await expect(queued).rejects.toMatchObject({ code: "provision_cancelled" });
  children[0]!.emit("close", 0, null);
  await expect(active).resolves.toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(children).toHaveLength(1);
});
