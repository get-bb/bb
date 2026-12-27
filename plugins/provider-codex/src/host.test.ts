import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  experimental_createHostEntryHarness,
  startHost,
} from "@get-bb/plugin/testing/host";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CodexAi } from "./ai/host-contract.js";
import hostEntry from "./host.js";

const tempDirs: string[] = [];
const host = startHost(hostEntry);
const harness = experimental_createHostEntryHarness(hostEntry);

function base64UrlJson(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function createAccessToken(expSeconds: number): string {
  return `${base64UrlJson({ alg: "none", typ: "JWT" })}.${base64UrlJson({
    exp: expSeconds,
    "https://api.openai.com/auth": {
      chatgpt_account_id: "account-123",
    },
  })}.sig`;
}

async function makeTempHome(): Promise<string> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bb-codex-host-"));
  tempDirs.push(tempDir);
  vi.stubEnv("HOME", tempDir);
  vi.stubEnv("USERPROFILE", tempDir);
  vi.stubEnv("CODEX_HOME", "");
  return tempDir;
}

async function writeAuthJson(homeDir: string, content: unknown): Promise<void> {
  const authDir = path.join(homeDir, ".codex");
  await fs.mkdir(authDir, { recursive: true });
  await fs.writeFile(
    path.join(authDir, "auth.json"),
    typeof content === "string" ? content : JSON.stringify(content),
  );
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    tempDirs
      .splice(0)
      .map((tempDir) => fs.rm(tempDir, { force: true, recursive: true })),
  );
});

afterAll(async () => {
  await harness.experimental_dispose();
  await host.stop();
});

describe("Codex host entry status", () => {
  it("reports not ready when ChatGPT access token is expired", async () => {
    const homeDir = await makeTempHome();
    await writeAuthJson(homeDir, {
      auth_mode: "chatgpt",
      tokens: {
        access_token: createAccessToken(Math.floor(Date.now() / 1000) - 60),
        refresh_token: "refresh-token",
        account_id: "account-123",
      },
    });

    await expect(host.service(CodexAi).status()).resolves.toEqual({
      ready: false,
      message:
        "Your Codex session expired. Run `codex login` on the primary machine to sign in",
    });
  });

  it("reports ready when ChatGPT access token is valid or API key auth is configured", async () => {
    const homeDir = await makeTempHome();
    await writeAuthJson(homeDir, {
      auth_mode: "chatgpt",
      tokens: {
        access_token: createAccessToken(Math.floor(Date.now() / 1000) + 3600),
        refresh_token: "refresh-token",
        account_id: "account-123",
      },
    });

    await expect(host.service(CodexAi).status()).resolves.toEqual({
      ready: true,
    });

    await writeAuthJson(homeDir, {
      auth_mode: "apikey",
      OPENAI_API_KEY: "sk-test-key",
      tokens: null,
    });

    await expect(host.service(CodexAi).status()).resolves.toEqual({
      ready: true,
    });
  });

  it("reports sign-in instructions when auth.json is missing or invalid", async () => {
    const homeDir = await makeTempHome();

    await expect(host.service(CodexAi).status()).resolves.toEqual({
      ready: false,
      message: "Run `codex login` on the primary machine to sign in",
    });

    await writeAuthJson(homeDir, "{not json");

    await expect(host.service(CodexAi).status()).resolves.toEqual({
      ready: false,
      message: expect.stringContaining("not valid JSON"),
    });
  });
});

it("answers the native-roots method the daemon calls by name", async () => {
  const homeDir = await makeTempHome();
  await expect(
    harness.experimental_call("resolveNativeRoots", {
      providerId: "codex",
      cwd: null,
    }),
  ).resolves.toMatchObject({
    skills: [
      { path: path.join(homeDir, ".codex", "skills"), origin: "user" },
      {
        path: path.join(homeDir, ".codex", "skills", ".system"),
        origin: "user",
      },
    ],
  });
});
