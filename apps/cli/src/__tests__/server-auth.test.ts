import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateDpopPrivateJwk } from "@bb/sdk/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { websocketHeaders } from "../server-auth.js";
import { saveServerCredential } from "../server-credentials.js";

const TERMINAL_PATH = "/ws/terminals/term_1";

let dataDir = "";

function signIn(serverUrl: string, accessTokenExpiresAt: number): void {
  saveServerCredential(serverUrl, {
    privateJwk: generateDpopPrivateJwk(),
    accessToken: "bbt_signed_in",
    accessTokenExpiresAt,
    credentialId: "acc_1",
    label: "bb CLI",
  });
}

function proofUrl(proof: string | undefined): unknown {
  const payload = proof?.split(".")[1];
  if (payload === undefined) throw new Error("Missing DPoP proof");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")).htu;
}

describe("websocketHeaders", () => {
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "bb-cli-server-auth-"));
    vi.stubEnv("BB_DATA_DIR", dataDir);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it.each([
    {
      serverUrl: "https://server.example",
      socketOrigin: "wss://server.example",
    },
    {
      serverUrl: "http://100.64.0.5:38886",
      socketOrigin: "ws://100.64.0.5:38886",
    },
  ])(
    "signs a socket to $socketOrigin with the sign-in to $serverUrl",
    async ({ serverUrl, socketOrigin }) => {
      signIn(serverUrl, Date.now() + 3_600_000);

      const headers = await websocketHeaders(`${socketOrigin}${TERMINAL_PATH}`);

      expect(headers.authorization).toBe("DPoP bbt_signed_in");
      expect(proofUrl(headers.dpop)).toBe(`${serverUrl}${TERMINAL_PATH}`);
    },
  );

  it("renews an expiring sign-in over HTTP before it opens the socket", async () => {
    signIn("https://server.example", Date.now() + 10_000);
    const fetchMock = vi.fn(async (_url: string) =>
      Response.json({
        accessToken: "bbt_renewed",
        accessTokenExpiresAt: Date.now() + 3_600_000,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const headers = await websocketHeaders(
      `wss://server.example${TERMINAL_PATH}`,
    );

    expect(headers.authorization).toBe("DPoP bbt_renewed");
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://server.example/api/v1/access/token",
    );
  });

  it("does not send an HTTPS sign-in over an unencrypted socket", async () => {
    signIn("https://server.example", Date.now() + 3_600_000);

    await expect(
      websocketHeaders(`ws://server.example${TERMINAL_PATH}`),
    ).resolves.toEqual({});
  });
});
