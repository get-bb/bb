import type { JobFollowed, Sandbox } from "@bb-box/agents-sandbox";
import { describe, expect, it } from "vitest";
import { withCredentials } from "../machines/credentialed.ts";
import {
  CallStopped,
  stopIfAborted,
  unlessStopped,
} from "../machines/stopping.ts";

describe("a wait that a stopped call does not sit out", () => {
  it("fails at once when the call is stopped, and the work goes on to its end", async () => {
    const stop = new AbortController();
    let finish!: (value: string) => void;
    const work = new Promise<string>((resolve) => (finish = resolve));
    const waited = unlessStopped(work, stop.signal);
    stop.abort();
    await expect(waited).rejects.toBeInstanceOf(CallStopped);
    finish("made");
    expect(await work).toBe("made");
  });

  it("fails a call that was stopped before the wait began, and drops what the work fails with", async () => {
    const stop = new AbortController();
    stop.abort();
    const work = Promise.reject(new Error("could not be made"));
    await expect(unlessStopped(work, stop.signal)).rejects.toBeInstanceOf(
      CallStopped,
    );
    expect(() => stopIfAborted(stop.signal)).toThrow(CallStopped);
  });

  it("is the work itself when nothing stops the call", async () => {
    const stop = new AbortController();
    expect(await unlessStopped(Promise.resolve(7), stop.signal)).toBe(7);
    expect(await unlessStopped(Promise.resolve(8), undefined)).toBe(8);
    await expect(
      unlessStopped(Promise.reject(new Error("no")), stop.signal),
    ).rejects.toThrow("no");
    expect(() => stopIfAborted(stop.signal)).not.toThrow();
  });
});

/**
 * A command is started on a machine only after what the thread has stored was placed there,
 * which takes a moment. A call stopped in that moment told the machine to end a command it had
 * not heard of yet: started afterwards, the command would run with nobody left to end it.
 */
describe("a command of a call that is stopped while credentials are being placed", () => {
  const machine = () => {
    const started: string[] = [];
    const ran: string[] = [];
    const ended: JobFollowed = {
      state: "exited",
      exitCode: 0,
      timedOut: false,
      output: "",
      next: 0,
      kept: false,
    };
    const sandbox = {
      id: "fake",
      home: "/home/fake",
      capabilities: { realBinaries: true, network: true },
      fs: {},
      flush: async () => {},
      exec: async (command: string) => {
        ran.push(command);
        return { exitCode: 0, output: "" };
      },
      jobs: () => ({
        start: async (job: { id: string }) => {
          started.push(job.id);
          return ended;
        },
        follow: async () => ended,
        stop: async () => {},
        check: async () => ({}),
        remove: async () => {},
        log: () => "",
      }),
    } as unknown as Sandbox;
    let placed!: () => void;
    const placing = new Promise<void>((resolve) => (placed = resolve));
    const dressed = withCredentials(sandbox, {
      give: async () => {
        await placing;
        return { env: {}, files: [] };
      },
      mask: async () => undefined,
      written: { get: async () => ({}), set: async () => {} },
      chmod: true,
      warn: () => {},
    });
    return { dressed, started, ran, placed };
  };

  it("is not started as a job", async () => {
    const { dressed, started, placed } = machine();
    const stop = new AbortController();
    const starting = dressed.jobs!("thread").start(
      { id: "j1", command: "sleep 240", lifeMs: 1000 },
      { waitMs: 0, signal: stop.signal },
    );
    stop.abort();
    placed();
    await expect(starting).rejects.toBeInstanceOf(CallStopped);
    expect(started).toEqual([]);
    // The machine is as usable as before: the next call's command starts.
    await dressed.jobs!("thread").start(
      { id: "j2", command: "true", lifeMs: 1000 },
      { waitMs: 0 },
    );
    expect(started).toEqual(["j2"]);
  });

  it("is not run as a plain command", async () => {
    const { dressed, ran, placed } = machine();
    const stop = new AbortController();
    const running = dressed.exec("sleep 240", { signal: stop.signal });
    stop.abort();
    placed();
    await expect(running).rejects.toBeInstanceOf(CallStopped);
    expect(ran).toEqual([]);
    await dressed.exec("true");
    expect(ran).toEqual(["true"]);
  });
});
