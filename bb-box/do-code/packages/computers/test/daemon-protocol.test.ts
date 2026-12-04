import { describe, expect, it } from "vitest";
import {
  DaemonCore,
  type DaemonIO,
  LinkCore,
  RemoteError,
} from "../src/index.ts";

const fakeIO = (
  overrides: Partial<DaemonIO> = {},
): DaemonIO & { audits: Record<string, unknown>[] } => {
  const files = new Map<string, Uint8Array>();
  const audits: Record<string, unknown>[] = [];
  return {
    audits,
    exec: async (command) => ({
      stdout: `ran ${command}`,
      stderr: "",
      exitCode: 0,
    }),
    statSize: async (path) => files.get(path)?.length ?? null,
    readFile: async (path) => files.get(path)!,
    writeFile: async (path, bytes) => void files.set(path, bytes),
    stat: async (path) =>
      files.has(path)
        ? { kind: "file", size: files.get(path)!.length, mtimeMs: 1 }
        : null,
    list: async () => [],
    realpath: async (path) => path,
    mkdir: async () => {},
    remove: async () => {},
    rename: async () => {},
    audit: (entry) => void audits.push(entry),
    ...overrides,
  };
};

/** A link and a daemon joined by a wire that can be cut and restored. */
function wire(io: DaemonIO, options: { readOnly?: boolean } = {}) {
  let up = true;
  const deliver =
    (to: () => { onFrame(raw: unknown): void }) => (frame: string) => {
      if (!up) return false;
      queueMicrotask(() => to().onFrame(frame));
      return true;
    };
  const link: LinkCore = new LinkCore(
    deliver(() => daemon),
    { execGraceMs: 50, fileOpTimeoutMs: 300 },
  );
  const daemon: DaemonCore = new DaemonCore(
    io,
    deliver(() => link),
    options,
  );
  return {
    link,
    daemon,
    cut: () => void (up = false),
    restore: () => {
      up = true;
      daemon.onOpen();
    },
  };
}

describe("daemon protocol", () => {
  it("runs commands and records them", async () => {
    const io = fakeIO();
    const { link } = wire(io);
    expect(await link.exec("uname -a")).toEqual({
      stdout: "ran uname -a",
      stderr: "",
      exitCode: 0,
    });
    expect(io.audits[0]).toMatchObject({
      kind: "exec",
      command: "uname -a",
      exitCode: 0,
    });
  });

  it("moves files of any size in both directions, intact", async () => {
    const { link } = wire(fakeIO());
    const big = Uint8Array.from(
      { length: 700_000 },
      (_, index) => (index * 7) % 256,
    );
    await link.writeFile("/tmp/big.bin", big);
    const back = await link.readFile("/tmp/big.bin");
    expect(back.length).toBe(big.length);
    expect(back.every((byte, index) => byte === big[index])).toBe(true);
    await link.writeFile("/tmp/empty", new Uint8Array());
    expect((await link.readFile("/tmp/empty")).length).toBe(0);
    await expect(link.readFile("/tmp/missing")).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("fails at once when the computer is offline", async () => {
    const { link, cut } = wire(fakeIO());
    cut();
    await expect(link.exec("ls")).rejects.toMatchObject({ code: "offline" });
    await expect(link.readFile("/x")).rejects.toBeInstanceOf(RemoteError);
    expect(link.pendingCount).toBe(0);
  });

  it("delivers a result late when the connection dropped while the command ran", async () => {
    const finish = Promise.withResolvers<void>();
    const io = fakeIO({
      exec: async () => {
        await finish.promise;
        return { stdout: "built", stderr: "", exitCode: 0 };
      },
    });
    const { link, daemon, cut, restore } = wire(io);
    const result = link.exec("make", { timeoutMs: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    cut();
    finish.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(daemon.outboxSize).toBe(1);
    restore();
    expect(await result).toMatchObject({ stdout: "built" });
    expect(daemon.outboxSize).toBe(0);
  });

  it("gives up on a result that never comes", async () => {
    const { link } = wire(fakeIO({ exec: () => new Promise(() => {}) }));
    await expect(link.exec("hang", { timeoutMs: 30 })).rejects.toMatchObject({
      code: "timeout",
    });
  });

  it("fails a job's request in words when the connection dropped while the command ran and stayed down, and answers the next once it is back", async () => {
    const started: string[] = [];
    const jobs = () =>
      ({
        // The first never answers, as one whose answer was lost with the connection.
        start: async (job: { id: string }) => {
          started.push(job.id);
          if (job.id === "lost") await new Promise(() => {});
          return {
            state: "exited",
            exitCode: 0,
            output: `${job.id}\n`,
            next: 0,
            kept: false,
          };
        },
      }) as never;
    const { link, cut, restore } = wire(fakeIO({ jobs }));
    const start = (job: string, waitMs: number) =>
      link.job({
        op: "start",
        scope: "agent-1",
        job,
        command: "make",
        waitMs,
      } as never);
    const began = Date.now();
    const lost = start("lost", 200);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(started).toEqual(["lost"]);
    cut();
    // Not before the command's own wait was over, and then in a sentence, not for ever.
    await expect(lost).rejects.toMatchObject({
      code: "timeout",
      message:
        "No response from the computer. The connection may have been lost.",
    });
    expect(Date.now() - began).toBeGreaterThanOrEqual(200);
    expect(Date.now() - began).toBeLessThan(2_000);
    expect(link.pendingCount).toBe(0);
    // While it is down the next fails at once, and once it is back the next is answered.
    await expect(start("down", 200)).rejects.toMatchObject({ code: "offline" });
    restore();
    expect(await start("back", 200)).toMatchObject({
      state: "exited",
      output: "back\n",
    });
  });

  it("does not cut a job's request on a healthy connection before the command's own wait is over", async () => {
    const jobs = () =>
      ({
        start: async () => {
          // Longer than the link gives a file operation here (300 ms), inside the wait asked for.
          await new Promise((resolve) => setTimeout(resolve, 600));
          return {
            state: "exited",
            exitCode: 0,
            output: "slow\n",
            next: 0,
            kept: false,
          };
        },
      }) as never;
    const { link } = wire(fakeIO({ jobs }));
    const done = await link.job({
      op: "start",
      scope: "agent-1",
      job: "slow",
      command: "make",
      waitMs: 1_000,
    } as never);
    expect(done).toMatchObject({ state: "exited", output: "slow\n" });
  });

  it("refuses commands and writes when read-only, but still reads", async () => {
    const io = fakeIO();
    await io.writeFile("/notes.txt", new TextEncoder().encode("hello"));
    const { link } = wire(io, { readOnly: true });
    await expect(link.exec("rm -rf /")).rejects.toMatchObject({
      code: "read_only",
    });
    await expect(
      link.writeFile("/x", new Uint8Array([1])),
    ).rejects.toMatchObject({
      code: "read_only",
    });
    await expect(
      link.fs({ op: "remove", path: "/notes.txt" }),
    ).rejects.toMatchObject({
      code: "read_only",
    });
    expect(new TextDecoder().decode(await link.readFile("/notes.txt"))).toBe(
      "hello",
    );
    expect(await link.fs({ op: "stat", path: "/notes.txt" })).toMatchObject({
      kind: "file",
      size: 5,
    });
    expect(io.audits.filter((entry) => entry.kind === "refused").length).toBe(
      3,
    );
  });
});
