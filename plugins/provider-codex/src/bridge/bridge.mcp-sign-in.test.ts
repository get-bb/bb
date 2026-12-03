import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";
import { z } from "zod";
import { handleLine } from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

const THREAD_ID = "thr_codex_mcp_sign_in";

let harness: ReturnType<typeof createBridgeJsonRpcTestHarness>;
let workspaceDir: string;
let providerThreadId: string;
let nextRequestId = 100;

beforeEach(async () => {
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-codex-mcp-sign-in-"));
  const scriptPath = join(workspaceDir, "script.json");
  writeFileSync(scriptPath, JSON.stringify({}));
  stubFakeCodexAppServer(scriptPath);
  harness = createBridgeJsonRpcTestHarness(handleLine);
  harness.sendRequest(1, "thread/start", {
    threadId: THREAD_ID,
    cwd: workspaceDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });
  providerThreadId = z
    .object({ providerThreadId: z.string() })
    .parse((await harness.waitForResponse(1)).result).providerThreadId;
});

afterEach(async () => {
  const cleanupId = 995_002;
  harness.sendRequest(cleanupId, "thread/stop", {
    threadId: THREAD_ID,
    providerThreadId,
    intent: "release",
    activeTurnId: null,
  });
  await harness.waitForResponse(cleanupId).catch(() => undefined);
  harness.restore();
  vi.unstubAllEnvs();
  rmSync(workspaceDir, { recursive: true, force: true });
});

async function send(
  method: "thread/mcpSignIn/start" | "thread/mcpSignIn/complete",
  params: Record<string, unknown>,
) {
  const id = nextRequestId++;
  harness.sendRequest(id, method, {
    threadId: THREAD_ID,
    providerThreadId,
    server: "exa",
    ...params,
  });
  return harness.waitForResponse(id);
}

async function startSignIn(): Promise<{ redirectUri: string; state: string }> {
  const started = await send("thread/mcpSignIn/start", {});
  const { authorizationUrl } = z
    .object({ authorizationUrl: z.string() })
    .parse(started.result);
  const url = new URL(authorizationUrl);
  return {
    redirectUri: url.searchParams.get("redirect_uri") ?? "",
    state: url.searchParams.get("state") ?? "",
  };
}

describe("Codex bridge MCP sign-in", () => {
  it("delivers a pasted address to Codex's listener and reports the result", async () => {
    const { redirectUri, state } = await startSignIn();

    const finished = await send("thread/mcpSignIn/complete", {
      callbackUrl: `${redirectUri}?code=ok&state=${state}`,
    });

    expect(finished.result).toEqual({ signedIn: true });
    const again = await send("thread/mcpSignIn/start", {});
    expect(again.result).toEqual({ authorizationUrl: null });
  });

  it("reports a sign-in a browser on this machine finished, after reporting it pending", async () => {
    const { redirectUri, state } = await startSignIn();

    expect((await send("thread/mcpSignIn/complete", {})).result).toEqual({
      signedIn: false,
    });

    await fetch(`${redirectUri}?code=ok&state=${state}`);

    await vi.waitFor(async () => {
      expect((await send("thread/mcpSignIn/complete", {})).result).toEqual({
        signedIn: true,
      });
    });
  });

  it("refuses an address that would send the code anywhere but Codex's listener", async () => {
    const { state } = await startSignIn();

    const refused = await send("thread/mcpSignIn/complete", {
      callbackUrl: `http://169.254.169.254/callback?code=ok&state=${state}`,
    });

    expect(refused.error).toMatchObject({
      code: -32602,
      message:
        "That address isn't on this computer. Paste the address your browser went to after you approved.",
    });
  });

  it("passes on the provider's refusal when the user denies access", async () => {
    const { redirectUri, state } = await startSignIn();

    const denied = await send("thread/mcpSignIn/complete", {
      callbackUrl: `${redirectUri}?code=reject&state=${state}`,
    });

    expect(denied.error?.message).toBe(
      "exa didn't accept the sign-in: access_denied",
    );
  });
});
