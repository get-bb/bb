import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRIDGE_JSON_RPC_ERRORS } from "@get-bb/plugin-sdk/provider-bridge";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PI_BRIDGE_ARGS_ENV,
  PI_BRIDGE_COMMAND_ENV,
  PiRpcChild,
  PiRpcTimeoutError,
} from "./rpc-child.js";
import { PiRpcSession } from "./rpc-session.js";

afterEach(() => {
  vi.useRealTimers();
});

function silentChildEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    [PI_BRIDGE_COMMAND_ENV]: process.execPath,
    [PI_BRIDGE_ARGS_ENV]: JSON.stringify(["-e", "setInterval(() => {}, 1000)"]),
  };
}

describe("Pi RPC timeout error codes", () => {
  it("rejects timed-out PiRpcChild requests with PROVIDER_TIMEOUT", async () => {
    vi.useFakeTimers();
    const child = new PiRpcChild({
      cwd: process.cwd(),
      env: silentChildEnv(),
      args: [],
      onEvent: () => undefined,
      onChannelMessage: () => undefined,
      onExit: () => undefined,
      recordThreadId: null,
    });
    try {
      const pending = child.request({ type: "get_state" }, 50);
      const assertion = expect(pending).rejects.toMatchObject({
        name: "PiRpcTimeoutError",
        code: BRIDGE_JSON_RPC_ERRORS.PROVIDER_TIMEOUT,
        message: "pi did not answer get_state in time",
      });
      await vi.advanceTimersByTimeAsync(50);
      await assertion;
    } finally {
      child.kill();
      await child.waitForExit();
    }
  });

  it("rejects PiRpcSession readiness and channel timeouts with PROVIDER_TIMEOUT", async () => {
    const scratch = await mkdtemp(join(tmpdir(), "bb-pi-timeout-"));
    const session = new PiRpcSession(
      {
        cwd: scratch,
        sessionFilePath: join(scratch, "session.jsonl"),
        sessionDir: join(scratch, "sessions"),
        scratchDir: scratch,
        extensionPath: join(scratch, "extension.ts"),
        recordThreadId: "thr_timeout_test",
      },
      async () => ({ content: "ok" }),
      () => undefined,
      () => undefined,
    );
    const child = new PiRpcChild({
      cwd: scratch,
      env: silentChildEnv(),
      args: [],
      onEvent: () => undefined,
      onChannelMessage: () => undefined,
      onExit: () => undefined,
      recordThreadId: null,
    });
    try {
      vi.useFakeTimers();
      Reflect.set(session, "child", child);

      const awaitReady = Reflect.get(session, "awaitReady") as (
        timeoutMs: number,
        target: PiRpcChild,
      ) => Promise<void>;
      const readyPending = awaitReady.call(session, 50, child);
      const readyAssertion = expect(readyPending).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof PiRpcTimeoutError &&
          error.code === BRIDGE_JSON_RPC_ERRORS.PROVIDER_TIMEOUT &&
          error.message === "pi extension did not report ready in time",
      );
      await vi.advanceTimersByTimeAsync(50);
      await readyAssertion;

      const channelRequest = Reflect.get(session, "channelRequest") as (
        request: Record<string, unknown>,
        timeoutMs?: number,
      ) => Promise<unknown>;
      const channelPending = channelRequest.call(
        session,
        { method: "leaf" },
        50,
      );
      const channelAssertion = expect(channelPending).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof PiRpcTimeoutError &&
          error.code === BRIDGE_JSON_RPC_ERRORS.PROVIDER_TIMEOUT &&
          error.message === "pi extension did not answer leaf",
      );
      await vi.advanceTimersByTimeAsync(50);
      await channelAssertion;
    } finally {
      vi.useRealTimers();
      child.kill();
      await child.waitForExit();
      await rm(scratch, { recursive: true, force: true });
    }
  });
});
