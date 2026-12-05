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

const SUPPORTED_CODEX = { userAgent: "codex_cli_rs/0.171.0 (Linux; x86_64)" };
const OLDER_CODEX = { userAgent: "codex_cli_rs/0.170.0 (Linux; x86_64)" };

async function startSession(script: Record<string, unknown>): Promise<void> {
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-codex-mcp-sign-in-"));
  const scriptPath = join(workspaceDir, "script.json");
  writeFileSync(
    scriptPath,
    JSON.stringify({ initializeResult: SUPPORTED_CODEX, ...script }),
  );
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

  it("keeps the newest of two overlapping starts, so the older tab's denial can't settle it", async () => {
    const [first, second] = await Promise.all([startSignIn(), startSignIn()]);
    expect(second.authorizationUrl).not.toBe(first.authorizationUrl);
    const [older, newer] =
      first.state < second.state ? [first, second] : [second, first];

    await fetch(`${older.redirectUri}?code=reject&state=${older.state}`);

    expect((await send("thread/mcpSignIn/complete", {})).result).toEqual({
      signedIn: false,
    });
    expect(
      (
        await send("thread/mcpSignIn/complete", {
          callbackUrl: `${newer.redirectUri}?code=ok&state=${newer.state}`,
        })
      ).result,
    ).toEqual({ signedIn: true });
  });

  it("reports signed in when an older tab of a replaced attempt finishes the sign-in", async () => {
    const older = await startSignIn();
    await startSignIn();

    await fetch(`${older.redirectUri}?code=ok&state=${older.state}`);

    await vi.waitFor(async () => {
      expect((await send("thread/mcpSignIn/complete", {})).result).toEqual({
        signedIn: true,
      });
    });
  });
});

describe("Codex bridge MCP sign-in across Codex versions", () => {
  const signInWarnings = () =>
    harness.messages.flatMap((message) =>
      message.method === "thread/delta"
        ? z
            .object({ deltas: z.array(z.record(z.string(), z.unknown())) })
            .parse(message.params)
            .deltas.filter((delta) => delta.mcpSignIn !== undefined)
        : [],
    );

  it("offers Sign in from 0.171.0, with the registration's environment named", async () => {
    await startSession({
      mcpStartupSignInFailures: [{ name: "exa", environmentId: "production" }],
    });

    await vi.waitFor(() => {
      expect(signInWarnings()).toEqual([
        expect.objectContaining({
          summary:
            'MCP server "exa" in environment "production" needs you to sign in again',
          details:
            "If Sign in doesn't work, run codex mcp login exa on the machine running this thread, then send a message.",
          mcpSignIn: { server: "exa", scope: "production", bbSignIn: true },
        }),
      ]);
    });
  });

  it("keeps today's codex mcp login notice, with no Sign in offer, before 0.171.0", async () => {
    await startSession({
      initializeResult: OLDER_CODEX,
      mcpStartupSignInFailures: [{ name: "exa" }],
    });

    await vi.waitFor(() => {
      expect(signInWarnings()).toEqual([
        expect.objectContaining({
          summary: 'MCP server "exa" needs you to sign in again',
          details:
            "Run codex mcp login exa on the machine running this thread, then send a message.",
          mcpSignIn: { server: "exa" },
        }),
      ]);
    });
    const started = await send("thread/mcpSignIn/start", {});
    expect(started.error?.message).toBe(
      "This Codex version can't sign in from bb. Update Codex to 0.171.0 or later, or run codex mcp login exa on the machine running this thread, then send a message.",
    );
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

  it("refuses a scope Codex doesn't list instead of signing in to the default", async () => {
    await startSession({
      mcpRegistrations: [{ name: "exa", environmentId: null }],
      mcpListIgnoresEnvironment: true,
    });

    const refused = await send("thread/mcpSignIn/start", { scope: "gone" });

    expect(refused.error?.message).toBe(
      'Codex doesn\'t list an MCP server "exa" in environment "gone" for this thread, so bb can\'t sign in to it.',
    );
    const status = await send("thread/mcpSignIn/complete", { scope: "gone" });
    expect(status.error?.message).toBe(refused.error?.message);
  });

  it("refuses when Codex lists the registration more than once", async () => {
    await startSession({
      mcpRegistrations: [
        { name: "exa", environmentId: null },
        { name: "exa", environmentId: null },
      ],
    });

    const refused = await send("thread/mcpSignIn/start", {});

    expect(refused.error?.message).toBe(
      'Codex lists more than one MCP server "exa", and bb can\'t tell which one needs sign-in. Run codex mcp login exa on the machine running this thread, then send a message.',
    );
  });
});
