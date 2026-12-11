import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BbPluginApi, PluginCliContext } from "@get-bb/plugin-sdk";
import { testFactory } from "@get-bb/plugin-sdk/next";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const PLUGINS_ROOT = resolve(
  fileURLToPath(import.meta.url),
  "../../../../../../plugins",
);
const SERVER_HOST = { id: "host_srv", name: "server" };
const INVOKING_HOST = { id: "host_inv", name: "laptop" };
const HOSTLESS_THREAD = {
  id: "thr_hostless",
  projectId: "proj_1",
  environmentId: null,
  workEnvironmentIds: [],
};
const NO_ENVIRONMENT =
  /has no environment|no machine folder|has no machine|origin thread has no environment/iu;

interface CliCase {
  plugin: string;
  option: string;
  setup?: string[][];
  argv: string[];
  touches: { read: string } | { host: true };
}

const CASES: CliCase[] = [
  {
    plugin: "environment-modal-sandbox",
    option: "file",
    argv: ["image", "set", "--file", "Dockerfile"],
    touches: { read: "/w/Dockerfile" },
  },
  {
    plugin: "workflows",
    option: "file",
    argv: ["validate", "--file", "flow.js"],
    touches: { read: "/w/flow.js" },
  },
  {
    plugin: "connect",
    option: "host",
    argv: ["shares"],
    touches: { host: true },
  },
  {
    plugin: "automations",
    option: "script-file",
    argv: [
      "create",
      "--project",
      "proj_1",
      "--name",
      "probe",
      "--disabled",
      "--in",
      "1d",
      "--script-file",
      "job.sh",
    ],
    touches: { read: "/w/job.sh" },
  },
  {
    plugin: "secrets",
    option: "write-env",
    argv: ["request", "DUMMY", "--write-env", ".env"],
    touches: { read: "/w/.env" },
  },
  {
    plugin: "browser-automation",
    option: "script-file",
    argv: [
      "run",
      "00000000-0000-4000-8000-000000000000",
      "--script-file",
      "check.js",
    ],
    touches: { read: "/w/check.js" },
  },
  {
    plugin: "docs",
    option: "file",
    argv: [
      "propose",
      "plan.md",
      "--version",
      "1",
      "--expected-sha256",
      "0".repeat(64),
      "--file",
      "plan.md",
    ],
    touches: { read: "/w/plan.md" },
  },
  {
    plugin: "tasks",
    option: "description-file",
    setup: [["project", "create", "--name", "Hostless", "--prefix", "HLS"]],
    argv: [
      "create",
      "--project",
      "hls",
      "--title",
      "Probe",
      "--description-file",
      "notes.txt",
    ],
    touches: { read: "/w/notes.txt" },
  },
];

const EXEMPT: Record<string, string> = {
  "docs:into":
    "resolved through the same resolveLocalPath as docs --file, covered above",
  "tasks:body-file": "same resolveCliPath call as --description-file",
  "tasks:attach": "same resolveCliPath call as --description-file",
  "tasks:file": "same resolveCliPath call as --description-file",
  "tasks:out": "same resolveCliPath call as --description-file",
  "git:file": "a path inside an explicit environment, not a local file",
  "git:path": "a repository-relative path inside an explicit environment",
  "storage-retention:path":
    "picks a worktree from the last --machine scan; it is never read as a local file",
  "automations:working-directory":
    "where a scheduled script runs; script automations run on the bb server's machine, and the option says so",
  "mcp-gateway:project-path":
    "an absolute path read on the same --machine as mcp-gateway:host, covered in plugins/mcp-gateway/src/import/plugin.test.ts",
  "mcp-gateway:cwd":
    "the absolute working directory of a local MCP command on the connection's machine; never read as a local file",
  "mcp-gateway:home-dir": "a boolean (run the command in the home directory)",
  "automations:output": "not a path",
  "mcp-gateway:host":
    "covered in plugins/mcp-gateway/src/import/plugin.test.ts; its server pulls a module Node cannot type-strip under node_modules",
};

const PATH_OPTION =
  /^\s*"?(file|path|dir|directory|cwd|[a-z]+-(?:file|path|dir|directory)|write-env|out|attach|into|output)"?: \{/gmu;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (/^(node_modules|dist|generated)$/u.test(name)) return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name) ? [path] : [];
  });
}

function declaredPathOptions(): string[] {
  const found = new Set<string>();
  for (const plugin of readdirSync(PLUGINS_ROOT)) {
    const root = join(PLUGINS_ROOT, plugin);
    if (!statSync(root).isDirectory()) continue;
    for (const file of sourceFiles(root)) {
      const text = readFileSync(file, "utf8");
      if (!/\b(cliCommand|defineCli)\(/u.test(text)) continue;
      for (const match of text.matchAll(PATH_OPTION)) {
        found.add(`${plugin}:${match[1]}`);
      }
    }
  }
  return [...found].sort();
}

async function loadPlugin(plugin: string) {
  const manifest = z
    .object({ bb: z.object({ server: z.string() }) })
    .parse(
      JSON.parse(
        readFileSync(join(PLUGINS_ROOT, plugin, "package.json"), "utf8"),
      ),
    );
  const fake = createFakePluginHost({
    pluginId: plugin,
    sdk: {
      threads: { get: async () => HOSTLESS_THREAD },
      hosts: {
        list: async () => [SERVER_HOST, INVOKING_HOST],
        get: async ({ hostId }) =>
          hostId === SERVER_HOST.id ? SERVER_HOST : INVOKING_HOST,
      },
      files: {
        read: async ({ path }) => ({
          path,
          content: "x",
          contentEncoding: "utf8",
          sizeBytes: 1,
        }),
        write: async () => ({ outcome: "written" }),
      },
    },
  });
  const module = z
    .object({
      default: z.union([
        z.custom<(bb: BbPluginApi) => Promise<void> | void>(
          (value) => typeof value === "function",
        ),
        z.custom<Parameters<typeof testFactory>[0]>(
          (value) =>
            typeof value === "object" &&
            value !== null &&
            "apiVersion" in value,
        ),
      ]),
    })
    .parse(
      await import(
        new URL(join(PLUGINS_ROOT, plugin, manifest.bb.server), "file://").href
      ),
    );
  const start =
    typeof module.default === "function"
      ? module.default
      : testFactory(module.default);
  await start(fake.bb);
  return fake;
}

function hostIdsOf(calls: Array<{ path: string; args: unknown[] }>): unknown[] {
  return calls.flatMap((call) =>
    call.args.flatMap((arg) =>
      typeof arg === "object" && arg !== null && "hostId" in arg
        ? [(arg as { hostId: unknown }).hostId]
        : [],
    ),
  );
}

async function runCase(
  entry: CliCase,
  ctx: PluginCliContext,
): Promise<{
  output: string;
  exitCode: number;
  calls: Array<{ path: string; args: unknown[] }>;
}> {
  const fake = await loadPlugin(entry.plugin);
  try {
    for (const argv of entry.setup ?? []) await fake.harness.runCli(argv);
    const before = fake.harness.sdk.calls.length;
    const result = await fake.harness.runCli(entry.argv, ctx);
    return {
      output: `${result.stdout}\n${result.stderr}`,
      exitCode: result.exitCode,
      calls: fake.harness.sdk.calls.slice(before),
    };
  } finally {
    await fake.harness.dispose();
  }
}

describe("plugin CLI commands from a hostless thread", () => {
  it("classifies every local-path option a bundled plugin CLI declares", () => {
    const covered = new Set([
      ...CASES.map((entry) => `${entry.plugin}:${entry.option}`),
      ...Object.keys(EXEMPT),
    ]);
    const unclassified = declaredPathOptions().filter(
      (option) => !covered.has(option),
    );
    expect(
      unclassified,
      `Add a case (or an exemption with its reason) to ${relative(process.cwd(), fileURLToPath(import.meta.url))}`,
    ).toEqual([]);
  });

  it.each(CASES)(
    "$plugin $argv.0 acts on the machine the command runs on",
    async (entry) => {
      const run = await runCase(entry, {
        threadId: HOSTLESS_THREAD.id,
        projectId: HOSTLESS_THREAD.projectId,
        cwd: "/w",
        experimental_hostId: INVOKING_HOST.id,
      });
      expect(run.output).not.toMatch(NO_ENVIRONMENT);
      expect(hostIdsOf(run.calls)).not.toContain(SERVER_HOST.id);
      if ("read" in entry.touches) {
        expect(
          run.calls.filter((call) => call.path === "files.read")[0]?.args[0],
        ).toMatchObject({ hostId: INVOKING_HOST.id, path: entry.touches.read });
      } else {
        expect(hostIdsOf(run.calls)).toContain(INVOKING_HOST.id);
      }
    },
  );

  it.each(CASES)(
    "$plugin $argv.0 from an older CLI names the flag instead of using the server's machine",
    async (entry) => {
      const run = await runCase(entry, {
        threadId: HOSTLESS_THREAD.id,
        projectId: HOSTLESS_THREAD.projectId,
        cwd: "/w",
      });
      expect(run.exitCode).not.toBe(0);
      expect(run.output).toMatch(/pass --[a-z-]+ <machine>/u);
      expect(
        run.calls.filter((call) => call.path.startsWith("files.")),
      ).toEqual([]);
      expect(hostIdsOf(run.calls)).not.toContain(SERVER_HOST.id);
    },
  );
});
