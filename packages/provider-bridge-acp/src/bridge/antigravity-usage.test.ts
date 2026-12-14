import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { providerUsageResultSchema } from "@bb/provider-bridge-protocol";
import { captureBridgeJsonRpcOutput } from "@bb/provider-bridge-protocol/testing";
import { ANTIGRAVITY_ACP_DIALECT } from "../dialect.js";
import { readAntigravityUsage } from "./antigravity-usage.js";
import { getAcpProviderUsage } from "./provider-maintenance.js";

let directory: string;
let command: string;
let env: NodeJS.ProcessEnv;
const response = {
  status: "SUCCESS",
  num_turns: 0,
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.625,
              reset_time: "2026-11-28T16:27:36Z",
            },
            {
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0,
              reset_time: "2026-11-21T21:27:36Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
            {
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
            },
          ],
        },
      ],
    },
  },
};

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "bb-antigravity-usage-"));
  const script = path.join(directory, "usage.cjs");
  await fs.writeFile(
    script,
    `
    require("node:fs").readFileSync(0);
    if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(["usage", "--json"])) process.exit(2);
    if (process.env.BB_TEST_AGY_ENV !== "launch-env") process.exit(3);
    if (process.env.BB_TEST_AGY_STDERR) {
      process.stderr.write(process.env.BB_TEST_AGY_STDERR);
      process.exit(Number(process.env.BB_TEST_AGY_EXIT_CODE ?? 1));
    }
    process.stdout.write(process.env.BB_TEST_AGY_OUTPUT);
    if (process.env.BB_TEST_AGY_FAIL) { process.stderr.write("secret-token"); process.exit(1); }
  `,
  );
  command = path.join(
    directory,
    process.platform === "win32" ? "agy.cmd" : "agy",
  );
  await fs.writeFile(
    command,
    process.platform === "win32"
      ? `@echo off\r\n"${process.execPath}" "%~dp0usage.cjs" %*\r\n`
      : `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' '${script.replaceAll("'", "'\\''")}' "$@"\n`,
    { mode: 0o755 },
  );
  env = {
    ...process.env,
    BB_TEST_AGY_ENV: "launch-env",
    BB_TEST_AGY_OUTPUT: JSON.stringify(response),
  };
});

afterEach(async () => {
  await fs.rm(directory, { recursive: true, force: true });
});

describe("Antigravity quota collection", () => {
  it("reads structured quota and reports agy's zero or missing reset time as unknown", async () => {
    expect(
      providerUsageResultSchema.parse(
        await readAntigravityUsage({ command, env }),
      ),
    ).toEqual({
      supported: true,
      usage: {
        status: "ok",
        accountKey: null,
        accountEmail: null,
        planLabel: null,
        windows: [
          {
            label: "Gemini Models: Weekly Limit",
            kind: "weekly",
            model: "Gemini",
            usedPercent: 37.5,
            resetsAt: "2026-11-28T16:27:36Z",
          },
          {
            label: "Gemini Models: Five Hour Limit",
            kind: "five-hour",
            model: "Gemini",
            usedPercent: 100,
            resetsAt: "2026-11-21T21:27:36Z",
          },
          {
            label: "Claude and GPT models: Weekly Limit",
            kind: "weekly",
            model: "Claude and GPT",
            usedPercent: 0,
            resetsAt: null,
          },
          {
            label: "Claude and GPT models: Five Hour Limit",
            kind: "five-hour",
            model: "Claude and GPT",
            usedPercent: 0,
            resetsAt: null,
          },
        ],
      },
    });
  });

  it("keeps active fraction windows when agy reports disabled, amount-based, empty, or windowless buckets", async () => {
    const mixed = {
      status: "SUCCESS",
      num_turns: 0,
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: 0.8,
                  reset_time: "2026-12-13T16:37:42Z",
                },
                {
                  id: "gemini-monthly",
                  name: "Monthly Limit Remaining",
                  remaining_fraction: 0.75,
                  reset_time: "2026-12-31T00:00:00Z",
                },
                {
                  id: "gemini-credits",
                  name: "Credits Remaining",
                  remaining_amount: 500,
                },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                {
                  id: "3p-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  disabled: true,
                },
                {
                  id: "3p-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  disabled: true,
                  remaining_fraction: 1,
                },
              ],
            },
            {
              name: "Experimental models",
              buckets: [],
            },
          ],
        },
      },
    };
    expect(
      providerUsageResultSchema.parse(
        await readAntigravityUsage({
          command,
          env: { ...env, BB_TEST_AGY_OUTPUT: JSON.stringify(mixed) },
        }),
      ),
    ).toEqual({
      supported: true,
      usage: {
        status: "ok",
        accountKey: null,
        accountEmail: null,
        planLabel: null,
        windows: [
          {
            label: "Gemini Models: Weekly Limit",
            kind: "weekly",
            model: "Gemini",
            usedPercent: 20,
            resetsAt: "2026-12-13T16:37:42Z",
          },
          {
            label: "Gemini Models: Monthly Limit",
            kind: "custom",
            model: "Gemini",
            usedPercent: 25,
            resetsAt: "2026-12-31T00:00:00Z",
          },
        ],
      },
    });
  });

  it.each([
    "not json",
    JSON.stringify({ status: "ERROR", response: "secret-token" }),
    JSON.stringify({
      ...response,
      command: { name: "other", data: response.command.data },
    }),
    JSON.stringify({
      ...response,
      command: { name: "usage", data: { groups: [] } },
    }),
    JSON.stringify({
      ...response,
      command: {
        name: "usage",
        data: { groups: [{ name: "Gemini Models", buckets: [] }] },
      },
    }),
    JSON.stringify({
      ...response,
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [{ name: "Weekly Limit Remaining", window: "weekly" }],
            },
          ],
        },
      },
    }),
    JSON.stringify(response).replace(
      '"remaining_fraction":0.625',
      '"remaining_fraction":1.5',
    ),
    JSON.stringify(response).replace("2026-11-28T16:27:36Z", "invalid-date"),
  ])(
    "reports malformed or unsuccessful quota as unavailable: %#",
    async (output) => {
      const result = await readAntigravityUsage({
        command,
        env: { ...env, BB_TEST_AGY_OUTPUT: output },
      });
      expect(result).toMatchObject({
        supported: true,
        usage: { status: "error" },
      });
      expect(JSON.stringify(result)).not.toContain("secret-token");
    },
  );

  it("reports a signed-out CLI as unauthenticated", async () => {
    expect(
      await readAntigravityUsage({
        command,
        env: {
          ...env,
          BB_TEST_AGY_STDERR:
            "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.\n",
        },
      }),
    ).toEqual({ supported: true, usage: { status: "unauthenticated" } });
  });

  it("asks for an update when the CLI has no usage command", async () => {
    expect(
      await readAntigravityUsage({
        command,
        env: {
          ...env,
          BB_TEST_AGY_STDERR:
            'Error: unexpected argument "usage".\nPrompts are read only from -p/--print, -i/--prompt-interactive, or stdin, so this argument would have been ignored.\n',
          BB_TEST_AGY_EXIT_CODE: "2",
        },
      }),
    ).toEqual({
      supported: true,
      usage: {
        status: "error",
        accountEmail: null,
        planLabel: null,
        message:
          "Update the Antigravity CLI to 1.5.22 or later to see its quota.",
      },
    });
  });

  it("keeps CLI diagnostics out of the usage response", async () => {
    const result = await readAntigravityUsage({
      command,
      env: {
        ...env,
        BB_TEST_AGY_STDERR:
          'Error: retrieving quota summary: Post "https://internal-host.test/v1internal:loadCodeAssist": dial tcp: lookup internal-host.test: Temporary failure in name resolution\n',
      },
    });

    expect(result).toEqual({
      supported: true,
      usage: {
        status: "error",
        accountEmail: null,
        planLabel: null,
        message: "Could not read Antigravity quota. Run agy usage for details.",
      },
    });
    expect(JSON.stringify(result)).not.toContain("internal-host.test");
  });

  it("does not turn failed commands into zero usage or expose process output", async () => {
    const result = await readAntigravityUsage({
      command,
      env: { ...env, BB_TEST_AGY_FAIL: "1" },
    });
    expect(result).toMatchObject({
      supported: true,
      usage: { status: "error" },
    });
    expect(JSON.stringify(result)).not.toContain("secret-token");
  });

  it("reports a missing CLI without attempting collection", async () => {
    expect(
      await getAcpProviderUsage({
        maintenance: ANTIGRAVITY_ACP_DIALECT.maintenance,
        command: path.join(directory, "missing"),
        env,
      }),
    ).toEqual({ supported: true, usage: { status: "not_installed" } });
  });

  it("routes bridge usage with an explicit dialect and the configured launch environment", async () => {
    const { handleLine } = await import("./bridge.js");
    const output = captureBridgeJsonRpcOutput();
    try {
      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "agy-usage",
          method: "provider/usage",
          params: {
            providerId: "custom-antigravity",
            envVars: {},
            providerOptions: {
              acpDialect: "antigravity",
              acpLaunchSpec: {
                displayName: "Antigravity",
                command,
                args: ["acp"],
                env,
              },
            },
          },
        }),
      );
      await vi.waitFor(() =>
        expect(
          output.messages.some((message) => message.id === "agy-usage"),
        ).toBe(true),
      );
      expect(
        providerUsageResultSchema.parse(
          output.messages.find((message) => message.id === "agy-usage")?.result,
        ),
      ).toMatchObject({
        supported: true,
        usage: {
          status: "ok",
          windows: [
            { usedPercent: 37.5 },
            { usedPercent: 100 },
            { usedPercent: 0 },
            { usedPercent: 0 },
          ],
        },
      });
    } finally {
      output.restore();
    }
  });
});
