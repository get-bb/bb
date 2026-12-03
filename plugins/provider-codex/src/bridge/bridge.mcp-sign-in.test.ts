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

async function startSession(script: Record<string, unknown>): Promise<void> {
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-codex-mcp-sign-in-"));
  const scriptPath = join(workspaceDir, "script.json");
  writeFileSync(scriptPath, JSON.stringify(script));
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
}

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

async function startSignIn(
  params: Record<string, unknown> = {},
): Promise<{ authorizationUrl: string; redirectUri: string; state: string }> {
  const started = await send("thread/mcpSignIn/start", params);
  const { authorizationUrl } = z
    .object({ authorizationUrl: z.string() })
    .parse(started.result);
  const url = new URL(authorizationUrl);
  return {
    authorizationUrl,
    redirectUri: url.searchParams.get("redirect_uri") ?? "",
    state: url.searchParams.get("state") ?? "",
  };
}

describe("Codex bridge MCP sign-in", () => {
  beforeEach(() => startSession({}));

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

describe("Codex bridge MCP sign-in on app-servers without login ids (0.136 to 0.160)", () => {
  beforeEach(() => startSession({ mcpLegacyProtocol: true }));

  it("reads sign-in state from authStatus when runtimeStatus is absent", async () => {
    const { redirectUri, state } = await startSignIn();

    const finished = await send("thread/mcpSignIn/complete", {
      callbackUrl: `${redirectUri}?code=ok&state=${state}`,
    });

    expect(finished.result).toEqual({ signedIn: true });
    expect((await send("thread/mcpSignIn/start", {})).result).toEqual({
      authorizationUrl: null,
    });
  });

  it("reuses the unfinished attempt, so an earlier tab's denial can't settle a newer one", async () => {
    const first = await startSignIn();
    const second = await startSignIn();
    expect(second.authorizationUrl).toBe(first.authorizationUrl);

    await fetch(`${first.redirectUri}?code=reject&state=${first.state}`);

    await vi.waitFor(async () => {
      expect((await send("thread/mcpSignIn/complete", {})).error?.message).toBe(
        "exa didn't accept the sign-in: access_denied",
      );
    });
    const retry = await startSignIn();
    expect(retry.authorizationUrl).not.toBe(first.authorizationUrl);
    expect(
      (
        await send("thread/mcpSignIn/complete", {
          callbackUrl: `${retry.redirectUri}?code=ok&state=${retry.state}`,
        })
      ).result,
    ).toEqual({ signedIn: true });
  });
});

describe("Codex bridge MCP sign-in with environment-scoped registrations", () => {
  it("signs in to the registration the notice named, not the default one", async () => {
    await startSession({
      mcpRegistrations: [
        { name: "exa", environmentId: null },
        { name: "exa", environmentId: "env-a" },
      ],
      mcpConnected: [":exa"],
    });

    const { redirectUri, state } = await startSignIn({ scope: "env-a" });
    const finished = await send("thread/mcpSignIn/complete", {
      scope: "env-a",
      callbackUrl: `${redirectUri}?code=ok&state=${state}`,
    });

    expect(finished.result).toEqual({ signedIn: true });
    expect(
      (await send("thread/mcpSignIn/start", { scope: "env-a" })).result,
    ).toEqual({ authorizationUrl: null });
  });

  it("signs in to the default registration when the notice names no scope", async () => {
    await startSession({
      mcpRegistrations: [
        { name: "exa", environmentId: null },
        { name: "exa", environmentId: "env-a" },
      ],
      mcpConnected: ["env-a:exa"],
    });

    const { redirectUri, state } = await startSignIn();
    const finished = await send("thread/mcpSignIn/complete", {
      callbackUrl: `${redirectUri}?code=ok&state=${state}`,
    });

    expect(finished.result).toEqual({ signedIn: true });
    expect((await send("thread/mcpSignIn/start", {})).result).toEqual({
      authorizationUrl: null,
    });
  });

  it("refuses when Codex lists the name more than once and can't pick one", async () => {
    await startSession({
      mcpRegistrations: [
        { name: "exa", environmentId: null },
        { name: "exa", environmentId: null },
      ],
    });

    const refused = await send("thread/mcpSignIn/start", {});

    expect(refused.error?.message).toBe(
      'Codex has more than one MCP server named "exa", and bb can\'t tell which one needs sign-in. Run codex mcp login exa on the machine running this thread, then send a message.',
    );
  });
});
