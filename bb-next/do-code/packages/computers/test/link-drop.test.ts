import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileBlobs, NodeActorNamespace, type SocketLike } from "@do-code/runtime/node";
import { JobConnectionLost } from "@do-code/sandbox";
import { afterAll, describe, expect, it } from "vitest";
import {
  computerSandbox,
  createComputerLinkActor,
  DaemonCore,
  type DaemonIO,
  LinkCore,
} from "../src/index.ts";
import { nodeDaemonIO } from "../src/node-io.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A link and the daemons on the other end of it, joined by a wire that can drop. A drop is seen
 * by the link (`onOffline`), as a socket that closes is; `back` brings a daemon on a new
 * connection: the same one, or a new one over the same home, as after the daemon restarted.
 */
function line(home: string, options: { reconnectMs?: number; fileOpTimeoutMs?: number } = {}) {
  let up = true;
  /** The connection is dying without knowing it: what is sent on it is taken and lost. */
  let dying = false;
  let daemon: DaemonCore;
  const link = new LinkCore(
    (frame) => {
      if (!up) return false;
      if (dying) return true;
      const to = daemon;
      queueMicrotask(() => to.onFrame(frame));
      return true;
    },
    { execGraceMs: 50, fileOpTimeoutMs: options.fileOpTimeoutMs ?? 2_000, ...options },
  );
  /** Frames the daemon sent, to the link, while the wire is up. */
  const fromDaemon = (frame: string) => {
    if (!up) return false;
    if (dying) return true;
    queueMicrotask(() => link.onFrame(frame));
    return true;
  };
  const make = (io: DaemonIO = nodeDaemonIO({ home, audit: () => {}, shell: "sh" })) =>
    new DaemonCore(io, fromDaemon);
  daemon = make();
  return {
    link,
    get daemon() {
      return daemon;
    },
    drop: () => {
      up = false;
      link.onOffline();
    },
    dying: () => void (dying = true),
    /** A new connection, with no word that the old one closed: as one replaced. */
    replace: (fresh = true) => {
      if (fresh) daemon = make();
      link.onOnline();
      daemon.onOpen();
    },
    back: (fresh: boolean) => {
      up = true;
      dying = false;
      if (fresh) daemon = make();
      link.onOnline();
      daemon.onOpen();
    },
  };
}

const start = (link: LinkCore, job: string, command: string, waitMs: number) =>
  link.job({
    op: "start",
    scope: "agent-1",
    job,
    command,
    lifeMs: 60_000,
    waitMs,
    removeUnder: { bytes: 50_000, lines: 2_000 },
  });

describe("a job asked about while the connection drops", () => {
  it("is answered with how the job ended by a daemon that comes back new, and never runs it twice", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-drop-"));
    const wire = line(home);
    const asked = start(wire.link, "build", "echo ran >> runs; sleep 0.4; echo built", 10_000);
    await expect.poll(() => existsSync(join(home, "runs"))).toBe(true);
    wire.drop();
    // A daemon that restarted while it was away: the command ran on, in a session of its own.
    await sleep(100);
    wire.back(true);
    expect(await asked).toMatchObject({ state: "exited", exitCode: 0, output: "built\n" });
    expect(readFileSync(join(home, "runs"), "utf8")).toBe("ran\n");
    expect(wire.link.pendingCount).toBe(0);
  });

  it("is answered by the same daemon, back, without the command run again", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-drop-"));
    const wire = line(home);
    const asked = start(wire.link, "build", "echo ran >> runs; sleep 0.3; echo built", 10_000);
    await expect.poll(() => existsSync(join(home, "runs"))).toBe(true);
    wire.drop();
    // It ends while the connection is down: the daemon keeps the answer for when it is back.
    await sleep(600);
    expect(wire.daemon.outboxSize).toBe(1);
    wire.back(false);
    expect(await asked).toMatchObject({ state: "exited", output: "built\n" });
    expect(readFileSync(join(home, "runs"), "utf8")).toBe("ran\n");
  });

  it("is answered when the daemon's answer was lost on a connection that died without saying so", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-drop-"));
    const wire = line(home);
    const asked = start(wire.link, "build", "echo ran >> runs; sleep 0.3; echo built", 10_000);
    await expect.poll(() => existsSync(join(home, "runs"))).toBe(true);
    // The daemon answers into a connection that takes it and delivers nothing.
    wire.dying();
    await expect
      .poll(() => existsSync(join(home, ".do-code/jobs/agent-1/build/answered")))
      .toBe(true);
    expect(wire.daemon.outboxSize).toBe(0);
    wire.drop();
    wire.back(false);
    expect(await asked).toMatchObject({ state: "exited", output: "built\n" });
    expect(readFileSync(join(home, "runs"), "utf8")).toBe("ran\n");
  });

  it("says it is still running when the wait it was given is over by the time it is back", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-drop-"));
    const wire = line(home);
    const began = Date.now();
    const asked = start(wire.link, "serve", "echo up; sleep 30", 300);
    await expect.poll(() => existsSync(join(home, ".do-code/jobs/agent-1/serve/pid"))).toBe(true);
    wire.drop();
    await sleep(400);
    wire.back(true);
    // Not waited for again past what was asked: the caller leaves it in the background.
    expect(await asked).toMatchObject({ state: "running", output: "up\n" });
    expect(Date.now() - began).toBeLessThan(2_000);
    await wire.link.job({ op: "stop", scope: "agent-1", job: "serve" });
  });

  it("asks again over a connection that replaced one that never said it closed", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-drop-"));
    const wire = line(home);
    const asked = start(wire.link, "build", "sleep 0.2; echo built", 10_000);
    await expect.poll(() => existsSync(join(home, ".do-code/jobs/agent-1/build/pid"))).toBe(true);
    // The daemon restarted and connected again, the server never told the old one was gone.
    wire.replace(true);
    expect(await asked).toMatchObject({ state: "exited", output: "built\n" });
  });

  it("says the job is lost when the daemon that comes back never heard of it, and starts nothing", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-drop-"));
    const wire = line(home);
    // The start goes out on a connection that is already dead: the daemon never hears of it.
    wire.dying();
    const asked = start(wire.link, "never", "echo should-not-run > ran", 10_000);
    wire.drop();
    wire.back(true);
    expect(await asked).toMatchObject({ state: "lost" });
    // Asking again looked; it did not start the command.
    await sleep(300);
    expect(existsSync(join(home, "ran"))).toBe(false);
  });

  it("fails soon, in a sentence that says the command may still be running, when it does not come back", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-drop-"));
    const wire = line(home, { reconnectMs: 300 });
    const began = Date.now();
    const asked = start(wire.link, "build", "sleep 5", 60_000);
    await expect.poll(() => existsSync(join(home, ".do-code/jobs/agent-1/build/pid"))).toBe(true);
    wire.drop();
    await expect(asked).rejects.toMatchObject({
      code: "disconnected",
      message: expect.stringContaining("The command may still be running there"),
    });
    // Not the minute it was to be waited for, and not that and two more.
    expect(Date.now() - began).toBeLessThan(3_000);
    expect(wire.link.pendingCount).toBe(0);
    wire.back(true);
    await wire.link.job({ op: "stop", scope: "agent-1", job: "build" });
  });

  it("fails file operations at once when the connection drops", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-drop-"));
    // A daemon slow to answer, and a link that would give it a minute.
    const slow = new DaemonCore(
      {
        ...nodeDaemonIO({ home, audit: () => {}, shell: "sh" }),
        stat: () => new Promise(() => {}),
      },
      () => true,
    );
    const link = new LinkCore(
      (frame) => {
        queueMicrotask(() => slow.onFrame(frame));
        return true;
      },
      { fileOpTimeoutMs: 60_000 },
    );
    const began = Date.now();
    const looked = link.fs({ op: "stat", path: "/anything" });
    await sleep(20);
    link.onOffline();
    await expect(looked).rejects.toMatchObject({ code: "offline" });
    expect(Date.now() - began).toBeLessThan(1_000);
    expect(link.pendingCount).toBe(0);
  });
});

/** An in-memory WebSocket: the server end looks like a `ws` socket, the client end is the daemon's. */
function socketPair() {
  const server = {
    message: [] as ((data: unknown, binary: boolean) => void)[],
    close: [] as ((code: number, reason: unknown) => void)[],
  };
  const clientMessages: ((data: string) => void)[] = [];
  let state = 1;
  const like: SocketLike = {
    get readyState() {
      return state;
    },
    send: (data) => {
      if (state !== 1) return;
      queueMicrotask(() => clientMessages.forEach((listener) => listener(data)));
    },
    close: (code = 1000) => {
      if (state !== 1) return;
      state = 3;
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
    },
  };
}

describe("a paired computer whose connection drops while a command runs", () => {
  const directory = mkdtempSync(join(tmpdir(), "docode-drop-links-"));
  const namespace = new NodeActorNamespace({
    directory: join(directory, "links"),
    blobs: () => fileBlobs(join(directory, "blobs")),
    factory: (host) =>
      createComputerLinkActor(host, { daemonVersion: async () => "test", reconnectMs: 500 }),
  });
  afterAll(() => namespace.close());

  /** A daemon over `home`, connected to the link `name`. */
  async function connect(name: string, home: string) {
    const pair = socketPair();
    const daemon = new DaemonCore(
      nodeDaemonIO({ home, audit: () => {}, shell: "sh" }),
      pair.client.send,
    );
    pair.client.onMessage((data) => daemon.onFrame(data));
    await namespace.connect(name, pair.like, new Request("http://link/connect"));
    pair.client.send(
      JSON.stringify({
        t: "hello",
        platform: "linux",
        hostname: "test-box",
        home,
        readOnly: false,
        version: "test",
        jobs: true,
      }),
    );
    daemon.onOpen();
    return { drop: () => pair.like.close(1006) };
  }

  it("gives the command's real result once a daemon is back", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-drop-home-"));
    const first = await connect("laptop", home);
    const sandbox = computerSandbox({ id: "laptop", home, link: namespace.get("laptop") });
    const jobs = sandbox.jobs!("agent-1");
    const followed = jobs.start(
      { id: "test", command: "echo ran >> runs; sleep 0.3; echo passed", lifeMs: 60_000 },
      { waitMs: 10_000 },
    );
    await expect.poll(() => existsSync(join(home, "runs"))).toBe(true);
    first.drop();
    await sleep(100);
    await connect("laptop", home);
    expect(await followed).toMatchObject({ state: "exited", exitCode: 0, output: "passed\n" });
    expect(readFileSync(join(home, "runs"), "utf8")).toBe("ran\n");
  });

  it("fails as a lost connection, not a silent minute and more, when no daemon comes back", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-drop-home-"));
    const first = await connect("desktop", home);
    const sandbox = computerSandbox({ id: "desktop", home, link: namespace.get("desktop") });
    const jobs = sandbox.jobs!("agent-1");
    const began = Date.now();
    const followed = jobs.start(
      { id: "long", command: "sleep 3; echo done > done", lifeMs: 60_000 },
      { waitMs: 60_000 },
    );
    await expect.poll(() => existsSync(join(home, ".do-code/jobs/agent-1/long/pid"))).toBe(true);
    first.drop();
    const error = await followed.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(JobConnectionLost);
    expect((error as Error).message).toContain("The command may still be running there");
    expect(Date.now() - began).toBeLessThan(3_000);
    // It was not stopped: it runs to its end on the computer.
    await expect.poll(() => existsSync(join(home, "done")), { timeout: 6_000 }).toBe(true);
  });

  it("fails a file operation at once when the connection drops under it", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-drop-home-"));
    const pair = socketPair();
    // A daemon that takes in the request and never answers.
    pair.client.onMessage(() => {});
    await namespace.connect("tablet", pair.like, new Request("http://link/connect"));
    const sandbox = computerSandbox({ id: "tablet", home, link: namespace.get("tablet") });
    const began = Date.now();
    const read = sandbox.fs.readFile(join(home, "notes.txt"));
    await sleep(50);
    pair.like.close(1006);
    await expect(read).rejects.toThrow(
      "The connection to the computer was lost before it answered.",
    );
    expect(Date.now() - began).toBeLessThan(1_000);
  });
});

describe("a paired computer when the server restarts", () => {
  const directory = mkdtempSync(join(tmpdir(), "docode-restart-links-"));
  /** How far the links' clock is ahead of the real one. */
  let ahead = 0;
  const open = () =>
    new NodeActorNamespace({
      directory: join(directory, "links"),
      now: () => Date.now() + ahead,
      blobs: () => fileBlobs(join(directory, "blobs")),
      factory: (host) => createComputerLinkActor(host, { daemonVersion: async () => "test" }),
    });
  async function connect(namespace: NodeActorNamespace, name: string, home: string) {
    const pair = socketPair();
    const daemon = new DaemonCore(
      nodeDaemonIO({ home, audit: () => {}, shell: "sh" }),
      pair.client.send,
    );
    pair.client.onMessage((data) => daemon.onFrame(data));
    await namespace.connect(name, pair.like, new Request("http://link/connect"));
    pair.client.send(
      JSON.stringify({
        t: "hello",
        platform: "linux",
        hostname: "test-box",
        home,
        readOnly: false,
        version: "test",
        jobs: true,
      }),
    );
    daemon.onOpen();
    return { drop: () => pair.like.close(1006) };
  }

  it("waits a moment for a daemon that was connected to dial in again, and not for one that left", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-restart-home-"));
    let namespace = open();
    await connect(namespace, "laptop", home);
    const gone = await connect(namespace, "desktop", home);
    gone.drop();
    await sleep(100);
    // The desktop's daemon left a minute before the server stopped; the laptop's was connected.
    ahead = 60_000;
    await namespace.close();

    namespace = open();
    try {
      // The laptop's daemon dials in again a moment after the server is back: what was asked
      // meanwhile waits for it rather than finding the computer offline.
      setTimeout(() => void connect(namespace, "laptop", home), 300);
      const laptop = computerSandbox({ id: "laptop", home, link: namespace.get("laptop") });
      expect(await laptop.fs.realpath(home)).toBe(home);
      // The desktop's left while the server ran: it is said to be offline at once.
      const desktop = computerSandbox({ id: "desktop", home, link: namespace.get("desktop") });
      const began = Date.now();
      await expect(desktop.fs.realpath(home)).rejects.toThrow("offline");
      expect(Date.now() - began).toBeLessThan(1_000);
    } finally {
      await namespace.close();
    }
  });
});
