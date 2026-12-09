import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BbHttpError } from "@bb/sdk";
import { generateDpopPrivateJwk } from "@bb/sdk/node";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCliBbSdk } from "../client.js";
import {
  readServerCredential,
  saveServerCredential,
} from "../server-credentials.js";
import { registerAccessCommands } from "./access.js";

const SERVER_URL = "https://server.example";

let dataDir = "";

function seedExpiringCredential(): void {
  saveServerCredential(SERVER_URL, {
    privateJwk: generateDpopPrivateJwk(),
    accessToken: "bbt_expired",
    accessTokenExpiresAt: Date.now() + 10_000,
    credentialId: "acc_1",
    label: "bb CLI",
  });
}

async function runAccessCommand(args: string[]): Promise<void> {
  const program = new Command();
  program.exitOverride();
  registerAccessCommands(program, () => SERVER_URL);
  await program.parseAsync(["node", "bb", ...args]);
}

describe("bb access logout with renewal 401", () => {
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "bb-cli-access-test-"));
    vi.stubEnv("BB_DATA_DIR", dataDir);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`process.exit:${code ?? 0}`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    if (dataDir) {
      rmSync(dataDir, { recursive: true, force: true });
      dataDir = "";
    }
  });

  it("succeeds and emits JSON when token renewal returns 401 unauthenticated", async () => {
    seedExpiringCredential();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: "unauthenticated" }), {
            status: 401,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    await runAccessCommand(["access", "logout", "--json"]);

    expect(readServerCredential(SERVER_URL)).toBeNull();
    expect(console.log).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0])),
    ).toEqual({
      signedOut: false,
      forgotten: true,
    });
  });

  it("prints signed out message when token renewal returns 401 unauthenticated", async () => {
    seedExpiringCredential();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: "unauthenticated" }), {
            status: 401,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    await runAccessCommand(["access", "logout"]);

    expect(readServerCredential(SERVER_URL)).toBeNull();
    expect(console.log).toHaveBeenCalledWith(`Signed out of ${SERVER_URL}.`);
  });

  it("succeeds and emits JSON when token renewal returns a non-JSON 401 response", async () => {
    seedExpiringCredential();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("<html>Unauthorized</html>", {
            status: 401,
            headers: { "content-type": "text/html" },
          }),
      ),
    );

    await runAccessCommand(["access", "logout", "--json"]);

    expect(readServerCredential(SERVER_URL)).toBeNull();
    expect(console.log).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0])),
    ).toEqual({
      signedOut: false,
      forgotten: true,
    });
  });

  it("preserves user-friendly BbHttpError details for non-logout callers on 401 renewal failure", async () => {
    seedExpiringCredential();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: "unauthenticated" }), {
            status: 401,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    await expect(
      createCliBbSdk(SERVER_URL).experimental_access.session(),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BbHttpError &&
        error.status === 401 &&
        error.code === "unauthenticated" &&
        error.message.includes("was revoked or expired"),
    );
    expect(readServerCredential(SERVER_URL)).toBeNull();
  });

  it("throws BbHttpError without forgetting credential on non-JSON 401 proxy response", async () => {
    seedExpiringCredential();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("Unauthorized", {
            status: 401,
            headers: { "content-type": "text/plain" },
          }),
      ),
    );

    await expect(
      createCliBbSdk(SERVER_URL).experimental_access.session(),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BbHttpError &&
        error.status === 401 &&
        error.code === null &&
        error.message ===
          `HTTP 401: Could not renew this CLI's sign-in to ${SERVER_URL}.`,
    );
    expect(readServerCredential(SERVER_URL)).not.toBeNull();
  });

  it("explains a server-rejected renewal with the server's message and keeps the credential", async () => {
    seedExpiringCredential();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              code: "credential_requires_https",
              message:
                "This sign-in was made over HTTPS and is not accepted over plain HTTP.",
            }),
            {
              status: 401,
              headers: { "content-type": "application/json" },
            },
          ),
      ),
    );

    await expect(
      createCliBbSdk(SERVER_URL).experimental_access.session(),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BbHttpError &&
        error.code === "credential_requires_https" &&
        error.message ===
          `HTTP 401: Could not renew this CLI's sign-in to ${SERVER_URL}: This sign-in was made over HTTPS and is not accepted over plain HTTP.`,
    );
    expect(readServerCredential(SERVER_URL)).not.toBeNull();
  });
});
