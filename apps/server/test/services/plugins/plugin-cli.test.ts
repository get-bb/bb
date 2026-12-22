import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PLUGIN_CLI_OUTPUT_MAX_BYTES } from "@get-bb/plugin-sdk";
import {
  generatedSkillsRootPath,
  pluginCommandsSkillDir,
} from "../../../src/services/plugins/plugin-commands-skill.js";
import { resolveSkillCatalogEntries } from "../../../src/services/skills/injected-skills.js";
import {
  createTestAppHarness,
  testLogger,
  type TestAppHarness,
} from "../../helpers/test-app.js";

const BASE = "http://127.0.0.1:3334";

const CLI_SOURCE = `
  export default function plugin(bb: any) {
    bb.log.info("cli plugin loaded");
    bb.cli.register({
      name: "acme",
      summary: "Acme tools",
      commands: [
        { name: "issues", summary: "List issues", usage: "bb acme issues [--json]" },
      ],
      async run(argv: string[], ctx: any) {
        if (argv[0] === "fail") return { exitCode: 3, stderr: "acme failed" };
        if (argv[0] === "throw") throw new Error("kaboom");
        if (argv[0] === "malformed") return { exitCode: "nope" };
        if (argv[0] === "bytes") {
          const size = Number(argv[1]);
          if (argv.includes("--json")) {
            const prefix = '{"data":"';
            const suffix = '"}';
            return {
              exitCode: 0,
              stdout: prefix + "x".repeat(size - prefix.length - suffix.length) + suffix,
            };
          }
          return { exitCode: 0, stdout: "x".repeat(size) };
        }
        const { signal, ...requestContext } = ctx;
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            argv,
            ctx: requestContext,
            signalAborted: signal?.aborted,
          }),
        };
      },
    });
  }
`;

async function writePlugin(
  dir: string,
  options: { name: string; serverSource: string },
): Promise<string> {
  const rootDir = join(dir, options.name);
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: options.name,
      version: "0.1.0",
      bb: {
        name: "CLI fixture",
        description: "Plugin CLI fixture.",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(join(rootDir, "server.ts"), options.serverSource);
  return rootDir;
}

async function runCli(
  harness: TestAppHarness,
  id: string,
  body: unknown,
): Promise<Response> {
  return await harness.app.request(`${BASE}/api/v1/plugins/${id}/cli`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("plugin CLI commands (bb.cli.register + endpoints + skill + logs)", () => {
  let harness: TestAppHarness;
  let rootDir: string;

  beforeEach(async () => {
    harness = await createTestAppHarness();
    rootDir = await writePlugin(join(harness.config.dataDir, "fixtures"), {
      name: "bb-plugin-acme",
      serverSource: CLI_SOURCE,
    });
    const entry = await harness.pluginService.installPath(rootDir);
    expect(entry.status).toBe("running");
  });

  afterEach(async () => {
    await harness.pluginService.stop();
    await harness.cleanup();
  });

  it("serves CLI contributions without executing plugin commands", async () => {
    const response = await harness.app.request(
      `${BASE}/api/v1/plugins/contributions`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      cliCommands: [
        {
          pluginId: "acme",
          name: "acme",
          summary: "Acme tools",
          commands: [
            {
              name: "issues",
              summary: "List issues",
              usage: "bb acme issues [--json]",
            },
          ],
          rendersHelp: false,
        },
      ],
      mentionProviders: [],
    });
    const entry = harness.pluginService.list().find((p) => p.id === "acme");
    expect(entry?.cliCommand).toEqual({ name: "acme", summary: "Acme tools" });
  });

  it("runs the command end to end: argv and ctx pass through verbatim", async () => {
    const response = await runCli(harness, "acme", {
      argv: ["issues", "--team", "ENG"],
      cwd: "/tmp/somewhere",
      threadId: "thr_123",
      projectId: "proj_456",
    });
    expect(response.status).toBe(200);
    const result = (await response.json()) as {
      exitCode: number;
      stdout: string;
      stderr: string;
    };
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({
      argv: ["issues", "--team", "ENG"],
      ctx: {
        cwd: "/tmp/somewhere",
        threadId: "thr_123",
        projectId: "proj_456",
      },
      signalAborted: false,
    });
  });

  it("accepts output through the shared byte ceiling and rejects larger output atomically", async () => {
    for (const jsonOutput of [false, true]) {
      for (const bytes of [
        PLUGIN_CLI_OUTPUT_MAX_BYTES - 1,
        PLUGIN_CLI_OUTPUT_MAX_BYTES,
      ]) {
        const argv = [
          "bytes",
          String(bytes),
          ...(jsonOutput ? ["--json"] : []),
        ];
        const result = (await (
          await runCli(harness, "acme", { argv })
        ).json()) as {
          exitCode: number;
          stdout: string;
          stderr: string;
          error?: unknown;
        };
        expect(result.exitCode).toBe(0);
        expect(Buffer.byteLength(result.stdout, "utf8")).toBe(bytes);
        expect(result.stderr).toBe("");
        expect(result.error).toBeUndefined();
        if (jsonOutput) expect(() => JSON.parse(result.stdout)).not.toThrow();
      }

      const argv = [
        "bytes",
        String(PLUGIN_CLI_OUTPUT_MAX_BYTES + 1),
        ...(jsonOutput ? ["--json"] : []),
      ];
      const result = (await (
        await runCli(harness, "acme", { argv })
      ).json()) as {
        exitCode: number;
        stdout: string;
        stderr: string;
        error: {
          code: string;
          maxBytes: number;
          totalBytes: number;
        };
      };
      expect(result).toMatchObject({
        exitCode: 1,
        error: {
          code: "plugin_cli_output_too_large",
          maxBytes: PLUGIN_CLI_OUTPUT_MAX_BYTES,
          totalBytes: PLUGIN_CLI_OUTPUT_MAX_BYTES + 1,
        },
      });
      if (jsonOutput) {
        expect(result.stderr).toBe("");
        expect(JSON.parse(result.stdout)).toEqual({
          ok: false,
          error: result.error,
        });
      } else {
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("request a smaller page");
      }
    }
  });

  it("propagates nonzero exit codes and stderr", async () => {
    const result = await (
      await runCli(harness, "acme", { argv: ["fail"] })
    ).json();
    expect(result).toEqual({ exitCode: 3, stdout: "", stderr: "acme failed" });
  });

  it("maps a throwing handler to exitCode 1 with the error in stderr", async () => {
    const result = (await (
      await runCli(harness, "acme", { argv: ["throw"] })
    ).json()) as { exitCode: number; stderr: string };
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("kaboom");
    const stats = harness.pluginService
      .list()
      .find((p) => p.id === "acme")?.handlerStats;
    expect(stats?.errorCount).toBe(1);
  });

  it("drops a failed call from the status once that same call succeeds", async () => {
    const toolSource = `bb.agents.registerTool({
      name: "shared_tool",
      description: "Registered twice",
      parameters: { type: "object" },
      execute: () => "",
    });`;
    await harness.pluginService.installPath(
      await writePlugin(join(harness.config.dataDir, "fixtures"), {
        name: "bb-plugin-tool-owner",
        serverSource: `export default function plugin(bb: any) { ${toolSource} }`,
      }),
    );
    await harness.pluginService.installPath(
      await writePlugin(join(harness.config.dataDir, "fixtures"), {
        name: "bb-plugin-flaky",
        serverSource: `export default function plugin(bb: any) {
          const schema = { "~standard": { version: 1, vendor: "test", validate(value: unknown) { return { value }; } } };
          ${toolSource}
          bb.rpc.register({ ping: { input: schema, output: schema } }, { ping: () => "pong" });
          bb.cli.register({
            name: "flaky",
            summary: "Fails on request",
            run(argv: string[]) {
              if (argv[0] === "throw") throw new Error("kaboom");
              return { exitCode: 0 };
            },
          });
        }`,
      }),
    );
    const listed = () =>
      harness.pluginService.list().find((plugin) => plugin.id === "flaky");
    const loadProblem = listed()?.statusDetail;
    expect(loadProblem).toContain("already registered");

    await runCli(harness, "flaky", { argv: ["throw"] });
    expect(listed()?.statusDetail).toBe("cli flaky failed: kaboom");

    const ping = await harness.app.request(
      `${BASE}/api/v1/plugins/flaky/rpc/ping`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "null",
      },
    );
    expect(ping.status).toBe(200);
    expect(listed()?.statusDetail).toBe("cli flaky failed: kaboom");

    await runCli(harness, "flaky", { argv: [] });
    expect(listed()?.statusDetail).toBe(loadProblem);
    expect(listed()?.handlerStats.errorCount).toBe(1);
  });

  it("rejects malformed request bodies", async () => {
    const response = await runCli(harness, "acme", { argv: "not-an-array" });
    expect(response.status).toBe(400);
  });

  it("gives every host-side failure the core --json error envelope", async () => {
    const bare = await writePlugin(join(harness.config.dataDir, "fixtures"), {
      name: "bb-plugin-bare",
      serverSource: "export default function plugin() {}",
    });
    expect((await harness.pluginService.installPath(bare)).status).toBe(
      "running",
    );
    const cases: Array<{
      id: string;
      argv: string[];
      prepare?: () => Promise<unknown>;
      code: string;
      message: string;
    }> = [
      {
        id: "acme",
        argv: ["throw"],
        code: "command_failed",
        message: "bb acme failed: kaboom",
      },
      {
        id: "acme",
        argv: ["malformed"],
        code: "command_failed",
        message:
          "bb acme failed: cli run() must return { exitCode: number, stdout?, stderr? }",
      },
      {
        id: "bare",
        argv: [],
        code: "plugin_cli_not_registered",
        message: 'plugin "bare" registers no CLI command',
      },
      {
        id: "nope",
        argv: [],
        code: "plugin_not_found",
        message: 'unknown plugin "nope"',
      },
      {
        id: "acme",
        argv: [],
        prepare: () => harness.pluginService.setEnabled("acme", false),
        code: "plugin_not_running",
        message: 'plugin "acme" is not running (status: disabled)',
      },
    ];
    for (const failure of cases) {
      await failure.prepare?.();
      for (const json of [false, true]) {
        const result = (await (
          await runCli(harness, failure.id, {
            argv: [...failure.argv, ...(json ? ["--json"] : [])],
          })
        ).json()) as { exitCode: number; stdout: string; stderr: string };
        expect(result.exitCode, failure.code).toBe(1);
        expect(result.stderr, failure.code).toBe(failure.message);
        if (json) {
          expect(JSON.parse(result.stdout), failure.code).toEqual({
            ok: false,
            error: { code: failure.code, message: failure.message },
          });
        } else {
          expect(result.stdout, failure.code).toBe("");
        }
      }
    }
  });

  it("keeps a core-name collision callable by plugin id", async () => {
    const reserved = await writePlugin(
      join(harness.config.dataDir, "fixtures"),
      {
        name: "bb-plugin-shadower",
        serverSource: `
          export default function plugin(bb: any) {
            bb.cli.register({ name: "thread", summary: "s", commands: [{ name: "inspect", summary: "Inspect", usage: "bb thread inspect" }], run: async () => ({ exitCode: 0, stdout: "thread" }) });
          }
        `,
      },
    );
    const entry = await harness.pluginService.installPath(reserved);
    expect(entry.status).toBe("running");
    const warnings = (await harness.pluginService.readLogTail("shadower", 10))
      ?.map((line) => JSON.parse(line) as { level: string; message: string })
      .filter((line) => line.level === "warn")
      .map(({ level, message }) => ({ level, message }));
    expect(warnings).toEqual([
      {
        level: "warn",
        message:
          'CLI command "thread" collides with core command "bb thread"; core keeps the short form. Use "bb plugin run shadower" to invoke this plugin.',
      },
    ]);
    expect(
      await (await runCli(harness, "shadower", { argv: [] })).json(),
    ).toMatchObject({ exitCode: 0, stdout: "thread" });
    const skill = await readFile(
      join(pluginCommandsSkillDir(harness.config.dataDir), "SKILL.md"),
      "utf8",
    );
    expect(skill).toContain("bb plugin run shadower inspect");

    const invalid = await writePlugin(
      join(harness.config.dataDir, "fixtures"),
      {
        name: "bb-plugin-badname",
        serverSource: `
        export default function plugin(bb: any) {
          bb.cli.register({ name: "Bad Name", summary: "s", run: async () => ({ exitCode: 0 }) });
        }
      `,
      },
    );
    const badEntry = await harness.pluginService.installPath(invalid);
    expect(badEntry.status).toBe("error");
    expect(badEntry.statusDetail).toContain("invalid cli command name");
  });

  it("rejects a second CLI registration within one factory execution", async () => {
    const replacer = await writePlugin(
      join(harness.config.dataDir, "fixtures"),
      {
        name: "bb-plugin-replacer",
        serverSource: `
        export default function plugin(bb: any) {
          bb.cli.register({ name: "first", summary: "old", run: async () => ({ exitCode: 0 }) });
          bb.cli.register({ name: "second", summary: "new", run: async () => ({ exitCode: 0 }) });
        }
      `,
      },
    );
    const entry = await harness.pluginService.installPath(replacer);
    expect(entry.status).toBe("error");
    expect(entry.statusDetail).toContain("cli command is already registered");
    expect(
      harness.pluginService
        .listCliContributions()
        .filter((contribution) => contribution.pluginId === "replacer"),
    ).toEqual([]);
  });

  it("generates the plugin-commands skill, regenerates on reload, removes on toggle-off", async () => {
    const skillFile = join(
      pluginCommandsSkillDir(harness.config.dataDir),
      "SKILL.md",
    );
    const content = await readFile(skillFile, "utf8");
    expect(content).toContain("name: plugin-commands");
    expect(content).toContain("capped at 33554432 UTF-8 bytes");
    expect(content).toContain("plugin_cli_output_too_large");
    expect(content).toContain("## bb acme — Acme tools");
    expect(content).toContain("bb acme issues [--json]");

    const sources = (
      await resolveSkillCatalogEntries(testLogger, {
        additionalSkillsRootPaths: [
          generatedSkillsRootPath(harness.config.dataDir),
        ],
        dataDir: harness.config.dataDir,
        skillTreeRegistry: harness.deps.skillTreeRegistry,
      })
    ).map((entry) => entry.runtimeSource);
    const skill = sources.find((source) => source.name === "plugin-commands");
    expect(skill?.sourceType).toBe("data-dir");
    expect(skill).toMatchObject({ kind: "tree", entryPath: "SKILL.md" });

    await writeFile(
      join(rootDir, "server.ts"),
      `
        export default function plugin(bb: any) {
          bb.cli.register({ name: "acme2", summary: "Acme v2", run: async () => ({ exitCode: 0 }) });
        }
      `,
    );
    await harness.pluginService.reload("acme");
    const reloaded = await readFile(skillFile, "utf8");
    expect(reloaded).toContain("## bb acme2 — Acme v2");
    expect(reloaded).not.toContain("## bb acme —");
  });

  it("bb.log writes JSONL to the plugin log file and the tail endpoint serves it", async () => {
    const logFile = join(
      harness.config.dataDir,
      "plugins",
      "acme",
      "logs",
      "plugin.log",
    );
    const raw = await readFile(logFile, "utf8");
    const lines = raw.split("\n").filter((line) => line.length > 0);
    const parsed = lines
      .map(
        (line) =>
          JSON.parse(line) as { ts: number; level: string; message: string },
      )
      .find((line) => line.message === "cli plugin loaded");
    if (parsed === undefined) throw new Error("bb.log line missing");
    expect(parsed.level).toBe("info");
    expect(parsed.message).toBe("cli plugin loaded");
    expect(typeof parsed.ts).toBe("number");

    const response = await harness.app.request(
      `${BASE}/api/v1/plugins/acme/logs?tail=2`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; lines: string[] };
    expect(body.ok).toBe(true);
    expect(body.lines.map((line) => JSON.parse(line))).toMatchObject([
      { level: "info", message: "cli plugin loaded" },
      { level: "info", message: "loaded version 0.1.0" },
    ]);

    const missing = await harness.app.request(
      `${BASE}/api/v1/plugins/nope/logs`,
    );
    expect(missing.status).toBe(404);
  });
});
