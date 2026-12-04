import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DaemonCore, type DaemonIO, LinkCore } from "../src/index.ts";
import { nodeDaemonIO } from "../src/node-io.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A link and the daemons on the other end of it, joined by a wire that can drop. A drop is seen
 * by the link (`onOffline`), as a socket that closes is; `back` brings a daemon on a new
 * connection: the same one, or a new one over the same home, as after the daemon restarted.
 */
function line(
  home: string,
  options: { reconnectMs?: number; fileOpTimeoutMs?: number } = {},
) {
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
    {
      execGraceMs: 50,
      fileOpTimeoutMs: options.fileOpTimeoutMs ?? 2_000,
      ...options,
    },
  );
  /** Frames the daemon sent, to the link, while the wire is up. */
  const fromDaemon = (frame: string) => {
    if (!up) return false;
    if (dying) return true;
    queueMicrotask(() => link.onFrame(frame));
    return true;
  };
  const make = (
    io: DaemonIO = nodeDaemonIO({
      home,
      dir: join(home, ".bb-box/daemon/here"),
      audit: () => {},
      shell: "sh",
    }),
  ) => new DaemonCore(io, fromDaemon);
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
    const asked = start(
      wire.link,
      "build",
      "echo ran >> runs; sleep 0.4; echo built",
      10_000,
    );
    await expect.poll(() => existsSync(join(home, "runs"))).toBe(true);
    wire.drop();
    // A daemon that restarted while it was away: the command ran on, in a session of its own.
    await sleep(100);
    wire.back(true);
    expect(await asked).toMatchObject({
      state: "exited",
      exitCode: 0,
      output: "built\n",
    });
    expect(readFileSync(join(home, "runs"), "utf8")).toBe("ran\n");
    expect(wire.link.pendingCount).toBe(0);
  });

  it("is answered by the same daemon, back, without the command run again", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-drop-"));
    const wire = line(home);
    const asked = start(
      wire.link,
      "build",
      "echo ran >> runs; sleep 0.3; echo built",
      10_000,
    );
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
    const asked = start(
      wire.link,
      "build",
      "echo ran >> runs; sleep 0.3; echo built",
      10_000,
    );
    await expect.poll(() => existsSync(join(home, "runs"))).toBe(true);
    // The daemon answers into a connection that takes it and delivers nothing.
    wire.dying();
    await expect
      .poll(() =>
        existsSync(
          join(home, ".bb-box/daemon/here/jobs/agent-1/build/answered"),
        ),
      )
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
    await expect
      .poll(() =>
        existsSync(join(home, ".bb-box/daemon/here/jobs/agent-1/serve/pid")),
      )
      .toBe(true);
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
    await expect
      .poll(() =>
        existsSync(join(home, ".bb-box/daemon/here/jobs/agent-1/build/pid")),
      )
      .toBe(true);
    // The daemon restarted and connected again, the server never told the old one was gone.
    wire.replace(true);
    expect(await asked).toMatchObject({ state: "exited", output: "built\n" });
  });

  it("says the job is lost when the daemon that comes back never heard of it, and starts nothing", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-drop-"));
    const wire = line(home);
    // The start goes out on a connection that is already dead: the daemon never hears of it.
    wire.dying();
    const asked = start(
      wire.link,
      "never",
      "echo should-not-run > ran",
      10_000,
    );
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
    await expect
      .poll(() =>
        existsSync(join(home, ".bb-box/daemon/here/jobs/agent-1/build/pid")),
      )
      .toBe(true);
    wire.drop();
    await expect(asked).rejects.toMatchObject({
      code: "disconnected",
      message: expect.stringContaining(
        "The command may still be running there",
      ),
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
        ...nodeDaemonIO({
          home,
          dir: join(home, ".bb-box/daemon/here"),
          audit: () => {},
          shell: "sh",
        }),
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
