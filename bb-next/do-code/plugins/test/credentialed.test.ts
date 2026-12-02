import { linkStatus } from "@do-code/computers";
import { DeadlineError, type ActorStub } from "@do-code/runtime";
import type { Sandbox } from "@do-code/sandbox";
import { describe, expect, it } from "vitest";
import { withCredentials } from "../machines/credentialed.ts";

const never = <T>() => new Promise<T>(() => {});

/** A machine that runs whatever it is asked at once, and says what it ran. */
function machine(ran: string[]): Sandbox {
  return {
    home: "/home/dev",
    fs: {},
    jobs: {},
    flush: async () => {},
    exec: async (command: string) => {
      ran.push(command);
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  } as unknown as Sandbox;
}

const options = {
  mask: async () => undefined,
  written: { get: async () => ({}), set: async () => {} },
  chmod: false,
  warn: () => {},
  waitMs: 50,
};

describe("a command on a machine, when the thread's stored credentials are not answered", () => {
  it("fails in a sentence that says so, and the next command is not left waiting behind it", async () => {
    const ran: string[] = [];
    let asked = 0;
    const dressed = withCredentials(machine(ran), {
      ...options,
      // The workspace takes the first request and never answers it; it answers the second.
      give: () => (++asked === 1 ? never() : Promise.resolve({ env: {}, files: [] })),
    });
    const began = Date.now();
    const first = dressed.exec("echo one");
    await expect(first).rejects.toBeInstanceOf(DeadlineError);
    await expect(first).rejects.toThrow(/stored credentials were not handed over within/);
    expect(Date.now() - began).toBeLessThan(2_000);
    expect(ran).toEqual([]);
    await dressed.exec("echo two");
    expect(ran).toEqual(["echo two"]);
  });

  it("fails, and runs nothing, when what to hide in its output is not answered", async () => {
    const ran: string[] = [];
    const dressed = withCredentials(machine(ran), {
      ...options,
      give: async () => ({ env: {}, files: [] }),
      mask: () => never(),
    });
    await expect(dressed.exec("echo one")).rejects.toThrow(/What to hide .* was not answered/);
    expect(ran).toEqual([]);
  });
});

describe("a machine's link asked whether its daemon is connected", () => {
  it("is given up on when it never answers", async () => {
    const silent = { fetch: () => never<Response>() } as unknown as ActorStub;
    await expect(linkStatus(silent, 50)).rejects.toBeInstanceOf(DeadlineError);
  });
});
