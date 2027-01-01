import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SpawnPiRpcChildArgs } from "./rpc-child.js";
import { PiRpcTimeoutError } from "./rpc-child.js";
import { PiRpcSession } from "./rpc-session.js";

const fake = vi.hoisted(() => ({
  stateDelayMs: 0,
  readyDelayMs: 0,
  unknownModel: false,
  children: [] as {
    args: SpawnPiRpcChildArgs;
    kill: ReturnType<typeof vi.fn>;
    requestOk: ReturnType<typeof vi.fn>;
  }[],
}));

vi.mock("./rpc-child.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./rpc-child.js")>();
  return {
    ...actual,
    PiRpcChild: class {
      exited = false;
      private readyTimer: ReturnType<typeof setTimeout>;
      private finishExit!: () => void;
      private exit = new Promise<void>((resolve) => {
        this.finishExit = resolve;
      });
      kill = vi.fn(() => {
        clearTimeout(this.readyTimer);
        this.exited = true;
        this.finishExit();
        this.args.onExit({ code: null, signal: "SIGTERM", stderrTail: "" });
      });
      requestOk = vi.fn(
        (command: Record<string, unknown>, timeoutMs = 30_000) => {
          if (command.type !== "get_state") return Promise.resolve(undefined);
          return new Promise((resolve, reject) => {
            setTimeout(
              () => {
                if (fake.stateDelayMs >= timeoutMs) {
                  reject(
                    new actual.PiRpcTimeoutError(
                      "pi did not answer get_state in time",
                    ),
                  );
                } else {
                  resolve({
                    model: { provider: fake.unknownModel ? "unknown" : "test" },
                  });
                }
              },
              Math.min(fake.stateDelayMs, timeoutMs),
            );
          });
        },
      );
      constructor(readonly args: SpawnPiRpcChildArgs) {
        fake.children.push(this);
        this.readyTimer = setTimeout(() => {
          args.onChannelMessage({ kind: "ready" });
        }, fake.readyDelayMs);
      }
      waitForExit() {
        return this.exit;
      }
    },
  };
});

let scratch: string;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("BB_PI_BRIDGE_READINESS_TIMEOUT_MS", "60000");
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  fake.stateDelayMs = 0;
  fake.readyDelayMs = 0;
  fake.unknownModel = false;
  fake.children = [];
  scratch = mkdtempSync(join(tmpdir(), "bb-pi-startup-"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(scratch, { recursive: true, force: true });
});

function session() {
  return new PiRpcSession(
    {
      cwd: scratch,
      sessionFilePath: join(scratch, "session.jsonl"),
      sessionDir: scratch,
      scratchDir: scratch,
      extensionPath: join(scratch, "extension.ts"),
      recordThreadId: "startup-test",
    },
    async () => ({ content: "" }),
    () => undefined,
    () => undefined,
  );
}

it("allows extension initialization to delay the first state response beyond 30 seconds", async () => {
  fake.stateDelayMs = 40_000;
  fake.readyDelayMs = 40_000;
  const target = session();
  const start = target.start().then(
    () => null,
    (error: unknown) => error,
  );
  await vi.advanceTimersByTimeAsync(40_000);
  expect(await start).toBeNull();
  expect(fake.children).toHaveLength(1);
  expect(fake.children[0]!.requestOk).toHaveBeenCalledWith(
    { type: "get_state" },
    60_000,
  );
  expect(fake.children[0]!.kill).not.toHaveBeenCalled();
  expect(process.stderr.write).toHaveBeenCalledWith(
    expect.stringContaining('"phase":"ready","attempt":1,"elapsedMs":40000'),
  );

  fake.stateDelayMs = 31_000;
  const state = target.getState();
  const assertion = expect(state).rejects.toBeInstanceOf(PiRpcTimeoutError);
  await vi.advanceTimersByTimeAsync(30_000);
  await assertion;
});

it("shares the state and extension readiness deadline and cleans a timed-out child", async () => {
  fake.stateDelayMs = 20_000;
  fake.readyDelayMs = 80_000;
  let settled = false;
  const start = session()
    .start()
    .then(
      () => {
        settled = true;
        return null;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
  await vi.advanceTimersByTimeAsync(60_000);
  expect(settled).toBe(true);
  expect(await start).toMatchObject({
    name: "PiRpcTimeoutError",
    message: "pi extension did not report ready in time",
  });
  expect(fake.children).toHaveLength(1);
  expect(fake.children[0]!.kill).toHaveBeenCalledTimes(1);
});

it("cleans the last exhausted auth attempt and preserves the conversation", async () => {
  fake.unknownModel = true;
  const sessionFile = join(scratch, "session.jsonl");
  writeFileSync(sessionFile, "retained conversation\n");
  const start = session().start();
  const assertion = expect(start).rejects.toThrow(
    "Pi has no authenticated model provider available.",
  );
  await vi.advanceTimersByTimeAsync(3_000);
  await assertion;
  expect(fake.children).toHaveLength(9);
  expect(
    fake.children.every((child) => child.kill.mock.calls.length === 1),
  ).toBe(true);
  expect(readFileSync(sessionFile, "utf8")).toBe("retained conversation\n");
});

it("keeps transient auth retries within the same startup budget", async () => {
  fake.unknownModel = true;
  fake.stateDelayMs = 400;
  vi.stubEnv("BB_PI_BRIDGE_READINESS_TIMEOUT_MS", "1000");
  let settled = false;
  const start = session()
    .start()
    .then(
      () => {
        settled = true;
        return null;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
  await vi.advanceTimersByTimeAsync(1_000);
  expect(settled).toBe(true);
  expect(await start).toBeInstanceOf(PiRpcTimeoutError);
  expect(fake.children).toHaveLength(2);
  expect(
    fake.children.every((child) => child.kill.mock.calls.length === 1),
  ).toBe(true);
});
