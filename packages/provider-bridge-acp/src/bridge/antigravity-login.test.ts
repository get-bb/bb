import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureBridgeJsonRpcOutput } from "@bb/provider-bridge-protocol/testing";
import { withAntigravityLogin } from "./antigravity-login.js";
import { getAcpProviderUsage } from "./provider-maintenance.js";

let directory: string;
let command: string;
let baseEnv: NodeJS.ProcessEnv;

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "bb-antigravity-login-"));
  const script = path.join(directory, "agy.cjs");
  await fs.writeFile(
    script,
    `
    const store = process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ? "file" : "keyring";
    const signedIn = (process.env.BB_TEST_AGY_LOGINS ?? "").split(",").includes(store);
    const args = process.argv.slice(2).join(" ");
    if (args === "login --status") process.exit(signedIn ? 0 : 1);
    if (args === "usage --json") {
      if (!signedIn) { process.stderr.write("Error: Please sign in to view account usage."); process.exit(1); }
      process.stdout.write(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [
        { name: "Gemini Models", buckets: [{ name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.75 }] },
      ] } } }));
      process.exit(0);
    }
    if (args !== "acp") process.exit(2);
    require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
      const { id, method } = JSON.parse(line);
      if (id === undefined) return;
      const reply = method === "initialize"
        ? { result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } }
        : method === "session/new" && signedIn
          ? { result: { sessionId: "s1", models: { currentModelId: "m1", availableModels: [{ modelId: "m1", name: "Model One" }] } } }
          : { error: { code: -32000, message: "Authentication required" } };
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...reply }) + "\\n");
    });
  `,
  );
  command = path.join(
    directory,
    process.platform === "win32" ? "agy.cmd" : "agy",
  );
  await fs.writeFile(
    command,
    process.platform === "win32"
      ? `@echo off\r\n"${process.execPath}" "%~dp0agy.cjs" %*\r\n`
      : `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' '${script.replaceAll("'", "'\\''")}' "$@"\n`,
    { mode: 0o755 },
  );
  vi.stubEnv("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", undefined);
  baseEnv = { ...process.env };
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(directory, { recursive: true, force: true });
});

describe("Antigravity login store", () => {
  it.each([
    ["only the file store is signed in", "file", "1"],
    ["the keyring is signed in", "keyring", undefined],
    ["both stores are signed in", "keyring,file", undefined],
    ["neither store is signed in", "", undefined],
  ])("when %s", async (_case, logins, expected) => {
    const env = { ...baseEnv, BB_TEST_AGY_LOGINS: logins };
    const resolved = await withAntigravityLogin({
      dialectId: "antigravity",
      command,
      env,
    });
    expect(resolved.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe(expected);
  });

  it("keeps a store chosen in the launch environment", async () => {
    const env = {
      ...baseEnv,
      BB_TEST_AGY_LOGINS: "file",
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "",
    };
    expect(
      await withAntigravityLogin({ dialectId: "antigravity", command, env }),
    ).toBe(env);
  });

  it("reads usage from a login made over SSH", async () => {
    expect(
      await getAcpProviderUsage({
        maintenance: undefined,
        dialectId: "antigravity",
        command,
        env: { ...baseEnv, BB_TEST_AGY_LOGINS: "file" },
      }),
    ).toMatchObject({
      usage: { status: "ok", windows: [{ usedPercent: 25 }] },
    });
  });

  it("lists models from a login made over SSH", async () => {
    const { handleLine } = await import("./bridge.js");
    const output = captureBridgeJsonRpcOutput();
    try {
      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "agy-models",
          method: "model/list",
          params: {
            providerId: "acp-antigravity",
            envVars: {},
            providerOptions: {
              acpDialect: "antigravity",
              acpLaunchSpec: {
                displayName: "Antigravity",
                command,
                args: ["acp"],
                env: { BB_TEST_AGY_LOGINS: "file" },
              },
            },
          },
        }),
      );
      await vi.waitFor(
        () =>
          expect(
            output.messages.find((message) => message.id === "agy-models"),
          ).toBeDefined(),
        { timeout: 10_000 },
      );
      expect(
        JSON.stringify(
          output.messages.find((message) => message.id === "agy-models"),
        ),
      ).toContain("Model One");
    } finally {
      output.restore();
    }
  });
});
