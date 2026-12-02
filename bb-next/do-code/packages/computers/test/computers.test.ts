import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  IMAGE_MAX_EDGE,
  IMAGE_MAX_PIXELS,
  IMAGE_RESULT_BYTES,
  REVOKED_CLOSE_CODE,
  SUPERSEDED_CLOSE_CODE,
} from "@do-code/protocol";
import { fileBlobs, NodeActorNamespace, type SocketLike } from "@do-code/runtime/node";
import { JobsUnsupported, type Sandbox, SandboxEnv } from "@do-code/sandbox";
import { registerSandboxConformance } from "@do-code/sandbox/testing";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { PNG } from "pngjs";
import { afterAll, describe, expect, it } from "vitest";
import {
  computerSandbox,
  createComputerLinkActor,
  DaemonCore,
  type DaemonIO,
  LinkCore,
  linkStatus,
  RemoteError,
} from "../src/index.ts";
import { nodeDaemonIO } from "../src/node-io.ts";
import { nodeJobs } from "../src/node-jobs.ts";

// Typed as the interface the agent's tools are written against.
const environment = (sandbox: Sandbox): ExecutionEnv => new SandboxEnv(sandbox);

const fakeIO = (
  overrides: Partial<DaemonIO> = {},
): DaemonIO & { audits: Record<string, unknown>[] } => {
  const files = new Map<string, Uint8Array>();
  const audits: Record<string, unknown>[] = [];
  return {
    audits,
    exec: async (command) => ({ stdout: `ran ${command}`, stderr: "", exitCode: 0 }),
    statSize: async (path) => files.get(path)?.length ?? null,
    readFile: async (path) => files.get(path)!,
    writeFile: async (path, bytes) => void files.set(path, bytes),
    stat: async (path) =>
      files.has(path) ? { kind: "file", size: files.get(path)!.length, mtimeMs: 1 } : null,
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
  const deliver = (to: () => { onFrame(raw: unknown): void }) => (frame: string) => {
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
    expect(io.audits[0]).toMatchObject({ kind: "exec", command: "uname -a", exitCode: 0 });
  });

  it("moves files of any size in both directions, intact", async () => {
    const { link } = wire(fakeIO());
    const big = Uint8Array.from({ length: 700_000 }, (_, index) => (index * 7) % 256);
    await link.writeFile("/tmp/big.bin", big);
    const back = await link.readFile("/tmp/big.bin");
    expect(back.length).toBe(big.length);
    expect(back.every((byte, index) => byte === big[index])).toBe(true);
    await link.writeFile("/tmp/empty", new Uint8Array());
    expect((await link.readFile("/tmp/empty")).length).toBe(0);
    await expect(link.readFile("/tmp/missing")).rejects.toMatchObject({ code: "not_found" });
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
    await expect(link.exec("hang", { timeoutMs: 30 })).rejects.toMatchObject({ code: "timeout" });
  });

  it("fails a job's request in words when the connection dropped while the command ran and stayed down, and answers the next once it is back", async () => {
    const started: string[] = [];
    const jobs = () =>
      ({
        // The first never answers, as one whose answer was lost with the connection.
        start: async (job: { id: string }) => {
          started.push(job.id);
          if (job.id === "lost") await new Promise(() => {});
          return { state: "exited", exitCode: 0, output: `${job.id}\n`, next: 0, kept: false };
        },
      }) as never;
    const { link, cut, restore } = wire(fakeIO({ jobs }));
    const start = (job: string, waitMs: number) =>
      link.job({ op: "start", scope: "agent-1", job, command: "make", waitMs } as never);
    const began = Date.now();
    const lost = start("lost", 200);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(started).toEqual(["lost"]);
    cut();
    // Not before the command's own wait was over, and then in a sentence, not for ever.
    await expect(lost).rejects.toMatchObject({
      code: "timeout",
      message: "No response from the computer. The connection may have been lost.",
    });
    expect(Date.now() - began).toBeGreaterThanOrEqual(200);
    expect(Date.now() - began).toBeLessThan(2_000);
    expect(link.pendingCount).toBe(0);
    // While it is down the next fails at once, and once it is back the next is answered.
    await expect(start("down", 200)).rejects.toMatchObject({ code: "offline" });
    restore();
    expect(await start("back", 200)).toMatchObject({ state: "exited", output: "back\n" });
  });

  it("does not cut a job's request on a healthy connection before the command's own wait is over", async () => {
    const jobs = () =>
      ({
        start: async () => {
          // Longer than the link gives a file operation here (300 ms), inside the wait asked for.
          await new Promise((resolve) => setTimeout(resolve, 600));
          return { state: "exited", exitCode: 0, output: "slow\n", next: 0, kept: false };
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
    await expect(link.exec("rm -rf /")).rejects.toMatchObject({ code: "read_only" });
    await expect(link.writeFile("/x", new Uint8Array([1]))).rejects.toMatchObject({
      code: "read_only",
    });
    await expect(link.fs({ op: "remove", path: "/notes.txt" })).rejects.toMatchObject({
      code: "read_only",
    });
    expect(new TextDecoder().decode(await link.readFile("/notes.txt"))).toBe("hello");
    expect(await link.fs({ op: "stat", path: "/notes.txt" })).toMatchObject({
      kind: "file",
      size: 5,
    });
    expect(io.audits.filter((entry) => entry.kind === "refused").length).toBe(3);
  });
});

/** An in-memory WebSocket: the server end looks like a `ws` socket, the client end is the daemon's. */
function socketPair() {
  const server = {
    message: [] as ((data: unknown, binary: boolean) => void)[],
    close: [] as ((code: number, reason: unknown) => void)[],
  };
  const clientMessages: ((data: string) => void)[] = [];
  const closed = Promise.withResolvers<number>();
  let state = 1;
  const like: SocketLike = {
    get readyState() {
      return state;
    },
    send: (data) => queueMicrotask(() => clientMessages.forEach((listener) => listener(data))),
    close: (code = 1000) => {
      if (state !== 1) return;
      state = 3;
      closed.resolve(code);
      server.close.forEach((listener) => listener(code, ""));
    },
    on: (event: string, listener: never) => {
      if (event === "message" || event === "close") server[event].push(listener);
      return like;
    },
  };
  return {
    like,
    client: {
      send: (data: string) => {
        if (state !== 1) return false;
        queueMicrotask(() => server.message.forEach((listener) => listener(data, false)));
        return true;
      },
      onMessage: (listener: (data: string) => void) => void clientMessages.push(listener),
      closed: closed.promise,
    },
  };
}

const directory = mkdtempSync(join(tmpdir(), "docode-computers-"));
const namespace = new NodeActorNamespace({
  directory: join(directory, "links"),
  blobs: () => fileBlobs(join(directory, "blobs")),
  // The daemons here say they are version "test", which is the one this deployment serves.
  factory: (host) =>
    createComputerLinkActor(host, {
      daemonVersion: async () => "test",
      updateWaitMs: 600,
      onJobEnded: async (scope, jobs) => void jobsEnded.push({ scope, jobs }),
    }),
});
/** What the links told threads of jobs that ended. */
const jobsEnded: { scope: string; jobs: string[] }[] = [];
afterAll(() => namespace.close());

let counter = 0;
/** Pair a "computer": a real daemon core on a temporary home directory, connected to its link. */
async function connectDaemon(
  name = `computer-${++counter}`,
  readOnly = false,
  old = false,
  /** What its hello says differently from a daemon of today. */
  said: Record<string, unknown> = {},
  /** How long after it connected its hello arrives: at once, unless a test is about the gap. */
  helloAfterMs = 0,
  /** Its home, for a daemon that comes back on the same machine. */
  home = mkdtempSync(join(tmpdir(), "docode-daemon-home-")),
) {
  const pair = socketPair();
  const audits: Record<string, unknown>[] = [];
  /** How often it was told to update, and what to do when it is. */
  const told = { times: 0, then: () => {} };
  const daemon = new DaemonCore(
    nodeDaemonIO({ home, audit: (entry) => void audits.push(entry), shell: "sh" }),
    pair.client.send,
    {
      readOnly,
      watchEveryMs: 50,
      onUpdate: () => {
        told.times++;
        told.then();
      },
    },
  );
  pair.client.onMessage((data) => daemon.onFrame(data));
  await namespace.connect(name, pair.like, new Request("http://link/connect"));
  const hello = (more: Record<string, unknown>) =>
    pair.client.send(
      JSON.stringify({
        t: "hello",
        platform: "linux",
        hostname: "test-box",
        home,
        readOnly,
        version: "test",
        // A daemon from before there were jobs says nothing about them.
        ...(old ? {} : { jobs: true, jobEnds: true }),
        ...more,
      }),
    );
  if (helloAfterMs > 0) setTimeout(() => hello(said), helloAfterMs);
  else hello(said);
  daemon.onOpen();
  const sandbox = computerSandbox({ id: name, home, link: namespace.get(name) });
  return { name, home, sandbox, audits, closed: pair.client.closed, told, hello, daemon };
}

// A paired computer has to behave exactly like the agent's own computer.
registerSandboxConformance({ describe, it, expect }, "paired computer", async () => {
  return (await connectDaemon()).sandbox;
});

describe("computer link", () => {
  it("cancels a running exec through the paired computer's link actor", async () => {
    const { sandbox, home, audits } = await connectDaemon();
    const controller = new AbortController();
    const pending = sandbox.exec("echo started > started; sleep 30", { signal: controller.signal });
    const rejected = expect(pending).rejects.toThrow("Command was aborted");
    await expect.poll(() => existsSync(join(home, "started"))).toBe(true);
    controller.abort();
    await rejected;
    await expect
      .poll(() => audits.some((entry) => entry.kind === "exec" && entry.exitCode === 130))
      .toBe(true);
  });

  it("reports whether the computer is online and what it said about itself", async () => {
    const { name, home } = await connectDaemon();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const status = await linkStatus(namespace.get(name));
    expect(status).toMatchObject({
      online: true,
      hello: { hostname: "test-box", home, readOnly: false },
    });
    expect(typeof status.lastSeenAt).toBe("number");
    expect(await linkStatus(namespace.get("never-connected"))).toEqual({
      online: false,
      lastSeenAt: null,
      hello: null,
    });
  });

  it("keeps a log on the machine of everything the agent did there", async () => {
    const { sandbox, audits } = await connectDaemon();
    const env = environment(sandbox);
    await env.exec("echo hi", undefined, BACKGROUND_CONTEXT);
    await env.writeFile("made.txt", "x", BACKGROUND_CONTEXT);
    expect(audits.map((entry) => entry.kind)).toEqual(expect.arrayContaining(["exec", "write"]));
    expect(audits.find((entry) => entry.kind === "exec")).toMatchObject({
      command: "echo hi",
      exitCode: 0,
    });
  });

  it("says so plainly when the computer is offline", async () => {
    const sandbox = computerSandbox({
      id: "x",
      home: "/home/x",
      link: namespace.get("offline-box"),
    });
    const result = await environment(sandbox).exec("ls", undefined, BACKGROUND_CONTEXT);
    expect(!result.ok && result.error.message).toBe("The computer is offline.");
  });

  it("lets a read-only computer be read but not changed", async () => {
    const writable = await connectDaemon("shared-home");
    await environment(writable.sandbox).writeFile("doc.txt", "contents", BACKGROUND_CONTEXT);
    const { sandbox } = await connectDaemon("read-only-box", true);
    const env = environment({ ...sandbox, home: writable.home });
    expect(await env.readTextFile(`${writable.home}/doc.txt`, BACKGROUND_CONTEXT)).toEqual({
      ok: true,
      value: "contents",
    });
    const listed = await env.listDir(writable.home, BACKGROUND_CONTEXT);
    expect(listed.ok && listed.value.map((entry) => entry.name)).toEqual(["doc.txt"]);
    const write = await env.writeFile(`${writable.home}/new.txt`, "x", BACKGROUND_CONTEXT);
    expect(!write.ok && write.error.code).toBe("permission_denied");
    const exec = await env.exec("touch x", undefined, BACKGROUND_CONTEXT);
    expect(!exec.ok && exec.error.message).toContain("read-only");
  });

  it("replaces an older connection from the same computer", async () => {
    const first = await connectDaemon("twice");
    const second = await connectDaemon("twice");
    expect(await first.closed).toBe(SUPERSEDED_CLOSE_CODE);
    const result = await environment(second.sandbox).exec(
      "echo still here",
      undefined,
      BACKGROUND_CONTEXT,
    );
    expect(result.ok).toBe(true);
  });

  it("disconnects a removed computer and turns it away afterwards", async () => {
    const connected = await connectDaemon("to-revoke");
    await namespace.get("to-revoke").fetch(new Request("http://link/revoke", { method: "POST" }));
    expect(await connected.closed).toBe(REVOKED_CLOSE_CODE);
    const again = await connectDaemon("to-revoke");
    expect(await again.closed).toBe(REVOKED_CLOSE_CODE);
  });
});

describe("pictures on a paired computer", () => {
  const limits = {
    maxEdge: IMAGE_MAX_EDGE,
    maxPixels: IMAGE_MAX_PIXELS,
    maxBytes: IMAGE_RESULT_BYTES,
  };
  /** A PNG of `width` by `height` that does not compress, as a photo or a rendered scene does not. */
  const noisy = (width: number, height: number) => {
    const image = new PNG({ width, height });
    let seed = 1;
    for (let index = 0; index < image.data.length; index++) {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      image.data[index] = index % 4 === 3 ? 255 : 100 + ((seed >>> 16) % 80);
    }
    return PNG.sync.write(image, { colorType: 2 });
  };

  it("are made smaller on the machine before they are sent", async () => {
    const { sandbox, home, audits } = await connectDaemon(undefined, false, false, {
      images: true,
    });
    const shot = noisy(2000, 1000);
    writeFileSync(join(home, "shot.png"), shot);
    const image = await sandbox.fs.readImage!(join(home, "shot.png"), limits);
    expect(image).toMatchObject({
      mimeType: "image/jpeg",
      width: 1516,
      height: 758,
      from: { mimeType: "image/png", width: 2000, height: 1000, bytes: shot.length },
    });
    expect(Buffer.from(image!.data, "base64").subarray(0, 3)).toEqual(
      Buffer.from([0xff, 0xd8, 0xff]),
    );
    expect(audits).toContainEqual(expect.objectContaining({ kind: "read", bytes: shot.length }));
    // What is not a picture is read as it is; what is not there is said to be missing.
    writeFileSync(join(home, "notes.png"), "not really a picture");
    expect(await sandbox.fs.readImage!(join(home, "notes.png"), limits)).toBeUndefined();
    await expect(sandbox.fs.readImage!(join(home, "gone.png"), limits)).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("are read as they are from a daemon from before it could prepare them", async () => {
    const { sandbox, home } = await connectDaemon();
    writeFileSync(join(home, "shot.png"), noisy(20, 20));
    expect(await sandbox.fs.readImage!(join(home, "shot.png"), limits)).toBeUndefined();
  });

  it("are not prepared by a daemon that has no way to", async () => {
    const io = fakeIO();
    const { link } = wire(io);
    await link.writeFile("/tmp/shot.png", noisy(20, 20));
    expect(await link.image({ path: "/tmp/shot.png", ...limits })).toBeNull();
  });
});

describe("jobs on a paired computer", () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("answers for a quick command, and leaves nothing behind for long", async () => {
    const { sandbox, home, audits } = await connectDaemon();
    const jobs = sandbox.jobs!("agent/1");
    let told = "";
    const done = await jobs.start(
      {
        id: "a",
        command: 'echo "$GREETING"; echo err >&2; pwd; exit 3',
        env: { GREETING: "hi" },
        lifeMs: 60_000,
      },
      {
        waitMs: 10_000,
        onOutput: (text) => (told += text),
        removeUnder: { bytes: 1000, lines: 100 },
      },
    );
    expect(done).toEqual({
      state: "exited",
      exitCode: 3,
      timedOut: false,
      ranMs: expect.any(Number),
      output: `hi\nerr\n${home}\n`,
      next: `hi\nerr\n${home}\n`.length,
      kept: false,
    });
    expect(told).toBe(done.output);
    // Its folder is kept an hour, for an answer lost with the connection to be asked again,
    // and is gone at the first look after that.
    const folder = join(home, ".do-code/jobs/agent_1/a");
    expect(existsSync(join(folder, "answered"))).toBe(true);
    expect(await jobs.follow("a", { from: 0, waitMs: 0 })).toMatchObject({
      state: "exited",
      exitCode: 3,
      output: `hi\nerr\n${home}\n`,
    });
    await jobs.check(["other"]);
    expect(existsSync(folder)).toBe(true);
    const hourAgo = new Date(Date.now() - 61 * 60_000);
    utimesSync(join(folder, "answered"), hourAgo, hourAgo);
    await jobs.check(["other"]);
    expect(existsSync(folder)).toBe(false);
    expect(audits).toContainEqual(expect.objectContaining({ kind: "job" }));
  });

  it("leaves a slow command running, to be followed from where it was and stopped", async () => {
    const { sandbox, home } = await connectDaemon();
    const jobs = sandbox.jobs!("agent-1");
    const first = await jobs.start(
      {
        id: "slow",
        command: "echo one; sleep 1; echo two; sleep 300 & echo $! > child; wait",
        lifeMs: 600_000,
      },
      { waitMs: 200 },
    );
    expect(first).toEqual({ state: "running", output: "one\n", next: 4, kept: true });
    expect(jobs.log("slow")).toBe(join(home, ".do-code/jobs/agent-1/slow/output.log"));
    const rest = await jobs.follow("slow", { from: first.next, waitMs: 1_500 });
    expect(rest).toEqual({ state: "running", output: "two\n", next: 8, kept: true });
    expect(await jobs.check(["slow", "never"])).toEqual({
      slow: { state: "running", size: 8 },
      never: { state: "lost", size: 0 },
    });
    const child = Number(readFileSync(join(home, "child"), "utf8"));
    await jobs.stop("slow");
    const ended = await jobs.follow("slow", { from: 8, waitMs: 10_000 });
    expect(ended).toMatchObject({ state: "exited", timedOut: false });
    expect(ended.state === "exited" && ended.exitCode).not.toBe(0);
    await sleep(100);
    expect(() => process.kill(child, 0)).toThrow();
    await jobs.remove(["slow"]);
    expect(existsSync(join(home, ".do-code/jobs/agent-1/slow"))).toBe(false);
  });

  it("stops a job at its time limit and says that is what happened", async () => {
    const { sandbox } = await connectDaemon();
    const ended = await sandbox.jobs!("agent-1").start(
      { id: "t", command: "echo begun; sleep 30", lifeMs: 500 },
      { waitMs: 10_000 },
    );
    expect(ended).toMatchObject({
      state: "exited",
      exitCode: 124,
      timedOut: true,
      output: "begun\n",
    });
  });

  it("finds a job again after the daemon restarted, and can still stop it", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-daemon-home-"));
    const keeper = () => nodeJobs({ home, shell: "sh", resolve: (target) => target })("agent-1");
    const first = await keeper().start(
      { id: "j", command: "echo up; sleep 300", lifeMs: 600_000 },
      { waitMs: 200 },
    );
    expect(first).toMatchObject({ state: "running", output: "up\n" });
    // A daemon that knows nothing of the job but its folder.
    const after = keeper();
    expect((await after.check(["j"])).j).toEqual({ state: "running", size: 3 });
    await after.stop("j");
    expect(await after.follow("j", { from: 0, waitMs: 0 })).toMatchObject({
      state: "exited",
      exitCode: 143,
      output: "up\n",
    });
  });

  it("stops a job that was still being started when it was told to", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-daemon-home-"));
    const jobs = nodeJobs({ home, shell: "sh", resolve: (target) => target })("agent-1");
    const began = Date.now();
    // Not waited for: its folder is being made, and no process id is on record yet.
    const started = jobs.start(
      { id: "early", command: "echo up; sleep 300", lifeMs: 600_000 },
      { waitMs: 20_000 },
    );
    await jobs.stop("early");
    expect(await started).toMatchObject({ state: "exited", exitCode: 143 });
    expect(Date.now() - began).toBeLessThan(5_000);
    expect((await jobs.check(["early"])).early).toMatchObject({ state: "exited" });
  });

  it("will not start one on a read-only computer", async () => {
    const { sandbox } = await connectDaemon(undefined, true);
    await expect(
      sandbox.jobs!("agent-1").start({ id: "a", command: "echo hi", lifeMs: 1_000 }, { waitMs: 0 }),
    ).rejects.toThrow(/read-only/);
  });

  it("starts a job on a daemon that connected a moment ago and has yet to say what it can do", async () => {
    // Asked at once: the daemon is connected, and its hello has not arrived. Taken for one too
    // old for jobs, its first command would be run as a call that nothing can stop.
    const { sandbox } = await connectDaemon(undefined, false, false, {}, 150);
    const started = await sandbox.jobs!("agent-1").start(
      { id: "first", command: "echo hi", lifeMs: 5_000 },
      { waitMs: 2_000 },
    );
    expect(started).toMatchObject({ state: "exited", exitCode: 0, output: "hi\n" });
  });

  it("does not keep a stopped call waiting for a command run as a plain call", async () => {
    const { sandbox } = await connectDaemon();
    const stop = new AbortController();
    const began = Date.now();
    const running = sandbox.exec("sleep 5", { signal: stop.signal, timeoutMs: 6_000 });
    setTimeout(() => stop.abort(), 100);
    await expect(running).rejects.toThrow("aborted");
    expect(Date.now() - began).toBeLessThan(2_000);
    await expect(sandbox.exec("sleep 5", { signal: stop.signal })).rejects.toThrow("aborted");
    expect((await sandbox.exec("echo still-here")).output).toBe("still-here\n");
  });

  it("tells the thread once when a job it watches ends, and only of jobs it watches", async () => {
    const { sandbox, daemon } = await connectDaemon();
    const jobs = sandbox.jobs!("thread-w");
    await jobs.start({ id: "w", command: "sleep 0.4; echo done", lifeMs: 10_000 }, { waitMs: 0 });
    await jobs.start({ id: "u", command: "echo unwatched", lifeMs: 10_000 }, { waitMs: 0 });
    expect(await jobs.watch!(["w"])).toBe(true);
    expect(daemon.watchCount).toBe(1);
    await expect
      .poll(() => jobsEnded.filter((told) => told.scope === "thread-w"), { timeout: 5_000 })
      .toEqual([{ scope: "thread-w", jobs: ["w"] }]);
    // The daemon stopped looking, and an end it says of a job nobody watches wakes nobody.
    expect(daemon.watchCount).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(jobsEnded.filter((told) => told.scope === "thread-w")).toHaveLength(1);
    expect(await jobs.follow("w", { from: 0, waitMs: 0 })).toMatchObject({
      state: "exited",
      output: "done\n",
    });
  });

  it("asks a daemon that came back to watch what the one before it was watching", async () => {
    const first = await connectDaemon();
    const jobs = first.sandbox.jobs!("thread-r");
    await jobs.start({ id: "r", command: "sleep 0.6", lifeMs: 10_000 }, { waitMs: 0 });
    expect(await jobs.watch!(["r"])).toBe(true);
    // Gone before the job ended, and a new daemon on the same machine in its place.
    first.daemon.close();
    const second = await connectDaemon(first.name, false, false, {}, 0, first.home);
    await expect
      .poll(() => jobsEnded.filter((told) => told.scope === "thread-r"), { timeout: 5_000 })
      .toEqual([{ scope: "thread-r", jobs: ["r"] }]);
    expect(second.daemon.watchCount).toBe(0);
  });

  it("does not watch jobs on a daemon from before it could say when they end", async () => {
    const { sandbox } = await connectDaemon(undefined, false, false, { jobEnds: undefined });
    const jobs = sandbox.jobs!("thread-o");
    await jobs.start({ id: "o", command: "echo hi", lifeMs: 10_000 }, { waitMs: 0 });
    expect(await jobs.watch!(["o"])).toBe(false);
  });

  it("says so when the daemon is from before there were jobs", async () => {
    const { sandbox } = await connectDaemon(undefined, false, true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await expect(
      sandbox.jobs!("agent-1").start({ id: "a", command: "echo hi", lifeMs: 1_000 }, { waitMs: 0 }),
    ).rejects.toBeInstanceOf(JobsUnsupported);
  });
});

describe("telling a daemon to update", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

  it("tells one that is behind when it connects, and leaves one that is current alone", async () => {
    const behind = await connectDaemon(undefined, false, false, {
      version: "older",
      updates: true,
    });
    const current = await connectDaemon(undefined, false, false, { updates: true });
    await settle();
    expect(behind.told.times).toBe(1);
    expect(current.told.times).toBe(0);
    // Not again for everything that is asked of it.
    await behind.sandbox.exec("true");
    await behind.sandbox.exec("true");
    await settle();
    expect(behind.told.times).toBe(1);
  });

  it("does not tell one that does not update itself, which would not listen", async () => {
    const fixed = await connectDaemon(undefined, false, false, {
      version: "older",
      updates: false,
    });
    const before = await connectDaemon(undefined, false, false, { version: "older" });
    await fixed.sandbox.exec("true");
    await before.sandbox.exec("true");
    await settle();
    expect(fixed.told.times).toBe(0);
    expect(before.told.times).toBe(0);
    const answer = await namespace
      .get(fixed.name)
      .fetch(new Request("http://computer/update", { method: "POST" }));
    expect(await answer.json()).toEqual({ told: false });
  });

  it("says how a daemon stands against the one served", async () => {
    const standing = async (said: Record<string, unknown>) => {
      const { name } = await connectDaemon(undefined, false, false, said);
      await settle();
      const answer = await namespace.get(name).fetch(new Request("http://computer/status"));
      return ((await answer.json()) as { daemon?: string }).daemon;
    };
    expect(await standing({})).toBe("current");
    expect(await standing({ version: "older", updates: true })).toBe("updating");
    expect(await standing({ version: "older", updates: false })).toBe("outdated");
    expect(await standing({ version: "older" })).toBe("outdated");
  });

  it("tells one that is behind when someone asks it to be told", async () => {
    const { name, told } = await connectDaemon(undefined, false, false, { updates: true });
    const answer = await namespace
      .get(name)
      .fetch(new Request("http://computer/update", { method: "POST" }));
    expect(await answer.json()).toEqual({ told: true });
    await settle();
    expect(told.times).toBe(1);
  });

  it("waits for a daemon that cannot do what is asked to come back as one that can", async () => {
    const { sandbox, told, hello } = await connectDaemon(undefined, false, true, { updates: true });
    // Being told, it becomes a daemon that keeps commands running, and says so.
    told.then = () => void setTimeout(() => hello({ jobs: true, updates: true }), 150);
    const done = await sandbox.jobs!("agent-1").start(
      { id: "a", command: "echo after the update", lifeMs: 10_000 },
      { waitMs: 5_000 },
    );
    expect(told.times).toBe(1);
    expect(done).toMatchObject({ state: "exited", exitCode: 0, output: "after the update\n" });
  });

  it("says the daemon is updating when it is not back in time, and that it never will be when it does not update", async () => {
    const slow = await connectDaemon(undefined, false, true, { updates: true });
    await expect(
      slow.sandbox.jobs!("agent-1").start(
        { id: "a", command: "true", lifeMs: 1_000 },
        { waitMs: 0 },
      ),
    ).rejects.toThrow(/updating itself/);
    expect(slow.told.times).toBe(1);
    const fixed = await connectDaemon(undefined, false, true);
    await settle();
    const refused = fixed.sandbox.jobs!("agent-1").start(
      { id: "a", command: "true", lifeMs: 1_000 },
      { waitMs: 0 },
    );
    await expect(refused).rejects.toBeInstanceOf(JobsUnsupported);
    await expect(refused).rejects.toThrow(/does not update itself/);
  });
});
