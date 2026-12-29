import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DbConnection } from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import { encodeClientTurnRequestIdNumber } from "@bb/domain";
import type { Logger } from "@bb/logger";
import { createAiServices } from "../../../src/services/ai/ai-services.js";
import {
  createPluginService,
  type PluginService,
} from "../../../src/services/plugins/plugin-service.js";
import {
  SkillTreeRegistry,
  resolveProjectSkillSourceFromContent,
} from "../../../src/services/skills/injected-skills.js";
import {
  buildExecutionOptions,
  buildThreadStartCommand,
  prepareTurnSubmitCommandPayload,
} from "../../../src/services/threads/thread-commands.js";
import { resolveServerPlacedRuntimeConfig } from "../../../src/services/threads/thread-runtime-config.js";
import { textInput } from "../../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../../helpers/seed.js";
import {
  createTestAppHarness,
  testLogger,
  type TestAppHarness,
} from "../../helpers/test-app.js";
import { createNoopTelemetryService } from "../../../src/services/system/telemetry.js";
import { resolveSkillCatalogEntries } from "../../helpers/agent-skills.js";

const logger = testLogger as unknown as Logger;

async function writeSkill(rootPath: string, name: string): Promise<string> {
  const dir = join(rootPath, name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "SKILL.md"),
    [
      "---",
      `name: ${name}`,
      `description: Use ${name} in plugin skill tests.`,
      "---",
      "",
      `# ${name}`,
      "",
    ].join("\n"),
    "utf8",
  );
  return dir;
}

async function writePlugin(
  dir: string,
  options: {
    name: string;
    serverSource?: string;
    bbSkills?: string[];
    skillNames?: string[];
    skillsDirName?: string;
  },
): Promise<string> {
  const rootDir = join(dir, options.name);
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: options.name,
      version: "0.1.0",
      bb: {
        name: "Agent contributions fixture",
        description: "Agent contributions plugin fixture.",
        branding: { icon: "Zap" },
        server: "./server.ts",
        ...(options.bbSkills ? { skills: options.bbSkills } : {}),
      },
    }),
  );
  await writeFile(
    join(rootDir, "server.ts"),
    options.serverSource ?? "export default function plugin() {}",
  );
  for (const skillName of options.skillNames ?? []) {
    await writeSkill(
      join(rootDir, options.skillsDirName ?? "skills"),
      skillName,
    );
  }
  return rootDir;
}

describe("plugin skills tier", () => {
  let db: DbConnection;
  let workDir: string;
  let service: PluginService;

  beforeEach(async () => {
    db = createMigratedConnection();
    workDir = await mkdtemp(join(tmpdir(), "bb-plugin-skills-test-"));
    service = createPluginService({
      aiServices: createAiServices({ changed: () => {} }),
      telemetry: createNoopTelemetryService(),
      db,
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginChanged: () => {},
        onWatchedTargets: () => () => {},
        notifyPluginSignal: () => 0,
        notifySystem: () => {},
      },
      logger,
      dataDir: join(workDir, "data"),
      appVersion: "0.9.0",
      loadTimeoutMs: 2000,
    });
  });

  afterEach(async () => {
    await service.stop();
    await rm(workDir, { recursive: true, force: true });
  });

  it("layers plugin skills below data-dir and project skills", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-skiller",
      skillNames: ["alpha", "beta", "gamma"],
    });
    await service.installPath(rootDir);

    const dataDir = join(workDir, "data");
    await writeSkill(join(dataDir, "skills"), "beta");
    const projectGamma = await writeSkill(
      join(workDir, "project-skills"),
      "gamma",
    );
    const projectGammaSource = resolveProjectSkillSourceFromContent(
      testLogger,
      {
        candidatePath: projectGamma,
        content: await readFile(join(projectGamma, "SKILL.md"), "utf8"),
        directoryName: "gamma",
      },
    );
    if (projectGammaSource === null) {
      throw new Error("Expected a project skill source");
    }

    const skillTreeRegistry = new SkillTreeRegistry();
    const entries = await resolveSkillCatalogEntries(testLogger, {
      dataDir,
      pluginSkillRoots: service.listSkillRootContributions(),
      projectSkillSources: [projectGammaSource],
      skillTreeRegistry,
    });
    const sources = entries.map((entry) => entry.runtimeSource);
    const byName = new Map(sources.map((source) => [source.name, source]));

    const alpha = byName.get("alpha");
    const beta = byName.get("beta");
    expect(alpha?.kind).toBe("tree");
    expect(beta?.kind).toBe("tree");
    if (alpha?.kind !== "tree" || beta?.kind !== "tree") {
      throw new Error("Expected server-owned tree sources");
    }
    expect(alpha.sourceType).toBe("data-dir");
    expect(
      entries.find((entry) => entry.runtimeSource.name === "alpha")?.provenance,
    ).toEqual({ kind: "plugin", pluginId: "skiller" });
    expect(beta.sourceType).toBe("data-dir");
    expect(byName.get("gamma")).toMatchObject({
      kind: "workspace-path",
      sourceRootPath: projectGamma,
    });
    expect(byName.get("gamma")?.sourceType).toBe("project");
    expect(sources).toHaveLength(byName.size);
  });

  it("manifest bb.skills relocates the convention root and the experiment gates the tier", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-relocated",
      bbSkills: ["./custom/*"],
      skillNames: ["relocated-skill"],
      skillsDirName: "custom",
    });
    await service.installPath(rootDir);

    expect(service.listSkillRootContributions()).toEqual([
      { pluginId: "relocated", rootPath: join(rootDir, "custom") },
    ]);
    const sources = (
      await resolveSkillCatalogEntries(testLogger, {
        dataDir: join(workDir, "data"),
        pluginSkillRoots: service.listSkillRootContributions(),
        skillTreeRegistry: new SkillTreeRegistry(),
      })
    ).map((entry) => entry.runtimeSource);
    expect(sources.map((source) => source.name)).toEqual(["relocated-skill"]);
  });
});

describe("plugin agent contributions reach thread runtime config", () => {
  let harness: TestAppHarness;
  let pluginsDir: string;

  beforeEach(async () => {
    harness = await createTestAppHarness();
    pluginsDir = await mkdtemp(join(tmpdir(), "bb-plugin-runtime-test-"));
  });

  it("isolates resolver failures and timeouts", async () => {
    const db = createMigratedConnection();
    const service = createPluginService({
      aiServices: createAiServices({ changed: () => {} }),
      telemetry: createNoopTelemetryService(),
      db,
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginChanged: () => {},
        onWatchedTargets: () => () => {},
        notifyPluginSignal: () => 0,
        notifySystem: () => {},
      },
      logger,
      dataDir: join(pluginsDir, "timeout-data"),
      appVersion: "0.9.0",
      loadTimeoutMs: 2_000,
      providerEnvResolveTimeoutMs: 10,
    });
    try {
      const root = await writePlugin(pluginsDir, {
        name: "bb-plugin-env-failures",
        serverSource: `
          export default function plugin(bb) {
            bb.providers.experimental_contributeEnv("codex", () => {
              throw new Error("resolver exploded");
            });
            bb.providers.experimental_contributeEnv("claude-code", () => new Promise(() => {}));
          }
        `,
      });
      await service.installPath(root);
      const context = {
        threadId: "thread-timeout",
        projectId: "project-timeout",
        hostId: "host-timeout",
      };

      await expect(
        service.resolveProviderEnv({ providerId: "codex", context }),
      ).resolves.toEqual({ entries: [] });
      await expect(
        service.resolveProviderEnv({ providerId: "claude-code", context }),
      ).resolves.toEqual({ entries: [] });
    } finally {
      await service.stop();
    }
  });

  it("refuses a thread's environment when a credential plugin times out", async () => {
    const db = createMigratedConnection();
    const service = createPluginService({
      aiServices: createAiServices({ changed: () => {} }),
      telemetry: createNoopTelemetryService(),
      db,
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginChanged: () => {},
        onWatchedTargets: () => () => {},
        notifyPluginSignal: () => 0,
        notifySystem: () => {},
      },
      logger,
      dataDir: join(pluginsDir, "credential-timeout-data"),
      appVersion: "0.9.0",
      loadTimeoutMs: 2_000,
      providerEnvResolveTimeoutMs: 10,
    });
    try {
      await service.installPath(
        await writePlugin(pluginsDir, {
          name: "bb-plugin-slow-credentials",
          serverSource: `
            export default function plugin(bb) {
              bb.providers.experimental_contributeEnv("codex", () => new Promise(() => {}));
              bb.providers.experimental_contributeEnvHealth("codex", () => null);
            }
          `,
        }),
      );

      await expect(
        service.resolveProviderEnv({
          providerId: "codex",
          context: { threadId: "thr_1", projectId: "proj_1", hostId: "host_1" },
        }),
      ).rejects.toMatchObject({
        status: 503,
        body: {
          code: "provider_credentials_unavailable",
          message:
            'Plugin "slow-credentials" could not supply the credentials for codex. Try again.',
          retryable: true,
        },
      });
      await expect(
        service.resolveProviderEnv({
          providerId: "codex",
          context: { threadId: null, projectId: null, hostId: "host_1" },
        }),
      ).resolves.toEqual({ entries: [] });
    } finally {
      await service.stop();
    }
  });

  afterEach(async () => {
    await harness.pluginService.stop();
    await harness.cleanup();
    await rm(pluginsDir, { recursive: true, force: true });
  });

  it("only preflights skills that a configure callback can select", async () => {
    const plain = await writePlugin(pluginsDir, {
      name: "bb-plugin-plain",
      skillNames: ["always"],
    });
    const conditional = await writePlugin(pluginsDir, {
      name: "bb-plugin-conditional",
      skillNames: ["selected", "hidden"],
      serverSource: `
        export default function plugin(bb) {
          bb.agents.configure(() => ({ tools: [], skills: ["selected"] }));
        }
      `,
    });
    await harness.pluginService.installPath(plain);
    await harness.pluginService.installPath(conditional);
    const { host } = seedHostSession(harness.deps);
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const environment = seedEnvironment(harness.deps, {
      projectId: project.id,
      hostId: host.id,
      path: join(harness.config.dataDir, "workspace"),
    });
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
    });
    const reads = vi.spyOn(harness.deps.skillTreeRegistry, "readTree");
    const plainTree = join(plain, "skills", "always");
    await resolveServerPlacedRuntimeConfig(harness.deps, {
      thread,
      model: "test-model",
    });
    expect(reads).not.toHaveBeenCalledWith(plainTree);
    expect(reads).toHaveBeenCalledWith(join(conditional, "skills", "selected"));

    reads.mockClear();
    const command = await prepareTurnSubmitCommandPayload(harness.deps, {
      environment,
      execution: await buildExecutionOptions(
        harness.deps,
        { model: "gpt-5" },
        { threadId: thread.id },
      ),
      permissionEscalation: "ask",
      input: textInput("continue"),
      target: { mode: "start" },
      thread,
      providerThreadId: "provider-thread-skills",
    });
    expect(
      reads.mock.calls.filter(([root]) => root === plainTree),
    ).toHaveLength(1);
    const names = command.resumeContext.injectedSkillSources.map(
      (skill) => skill.name,
    );
    expect(names).toContain("always");
    expect(names).toContain("selected");
    expect(names).not.toContain("hidden");
  });

  it("plugin skills reach the thread.start command and update after reload", async () => {
    const rootDir = await writePlugin(pluginsDir, {
      name: "bb-plugin-ctxdemo",
      skillNames: ["ctx-skill"],
      serverSource: `
        export default function plugin() {}
      `,
    });
    const entry = await harness.pluginService.installPath(rootDir);
    expect(entry.status).toBe("running");

    const { host } = seedHostSession(harness.deps, {
      id: "host-plugin-agent-contributions",
    });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
      path: join(harness.config.dataDir, "plugin-agent-workspace"),
    });
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      providerId: "codex",
    });
    const execution = await buildExecutionOptions(
      harness.deps,
      { model: "gpt-5" },
      { threadId: thread.id },
    );
    const buildCommand = (requestValue: number) =>
      buildThreadStartCommand(harness.deps, {
        environment,
        execution,
        fork: null,
        permissionEscalation: "ask",
        input: textInput("hello"),
        projectId: project.id,
        providerId: "codex",
        requestId: encodeClientTurnRequestIdNumber({ value: requestValue }),
        syncGeneratedTitle: false,
        thread,
      });

    const command = await buildCommand(1);
    expect(command.injectedSkillSources).toContainEqual(
      expect.objectContaining({
        kind: "tree",
        name: "ctx-skill",
        entryPath: "SKILL.md",
      }),
    );
    await writeSkill(join(rootDir, "skills"), "late-skill");
    await harness.pluginService.reload("ctxdemo");
    const reloaded = await buildCommand(2);
    expect(
      reloaded.injectedSkillSources.map((source) => source.name),
    ).toContain("late-skill");
  });

  it("hands contributed MCP servers to thread.start and turn.submit, and nothing from a plugin that is silent, broken or disabled", async () => {
    const firstRoot = await writePlugin(pluginsDir, {
      name: "bb-plugin-mcp-first",
      serverSource: `
        export default function plugin(bb) {
          bb.http.route("POST", "/mcp", () => new Response(null), { auth: "local" });
          bb.agents.experimental_contributeMcpServers((context) => [
            {
              name: "shared",
              route: "/mcp?view=all",
              headers: {
                "x-plugin-token": [
                  context.thread.id,
                  context.provider.id,
                  context.host.id,
                  context.project.id,
                  String(context.origin.kind),
                ].join(":"),
              },
            },
          ]);
        }
      `,
    });
    const secondRoot = await writePlugin(pluginsDir, {
      name: "bb-plugin-mcp-second",
      serverSource: `
        export default function plugin(bb) {
          bb.agents.experimental_contributeMcpServers(() => [
            { name: "shared", url: "https://second.example/mcp" },
            { name: "docs", url: "https://docs.example/mcp", headers: { Authorization: "Bearer k" } },
          ]);
        }
      `,
    });
    const silentRoot = await writePlugin(pluginsDir, {
      name: "bb-plugin-mcp-silent",
      serverSource: `
        export default function plugin(bb) {
          bb.agents.experimental_contributeMcpServers(() => null);
        }
      `,
    });
    const brokenRoot = await writePlugin(pluginsDir, {
      name: "bb-plugin-mcp-broken",
      serverSource: `
        export default function plugin(bb) {
          bb.agents.experimental_contributeMcpServers((context) =>
            context.thread.title === "throw"
              ? (() => { throw new Error("exploded"); })()
              : [
                  { name: "fine", url: "https://fine.example/mcp" },
                  { name: "unrouted", route: "/not-registered" },
                ],
          );
        }
      `,
    });

    const { host } = seedHostSession(harness.deps, { id: "host-mcp-servers" });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
      path: join(harness.config.dataDir, "mcp-servers-workspace"),
    });
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      providerId: "codex",
    });
    const execution = await buildExecutionOptions(
      harness.deps,
      { model: "gpt-5" },
      { threadId: thread.id },
    );
    let requestValue = 10;
    const startCommand = () =>
      buildThreadStartCommand(harness.deps, {
        environment,
        execution,
        fork: null,
        permissionEscalation: "ask",
        input: textInput("hello"),
        projectId: project.id,
        providerId: "codex",
        requestId: encodeClientTurnRequestIdNumber({ value: requestValue++ }),
        syncGeneratedTitle: false,
        thread,
      });

    expect((await startCommand()).mcpServers).toEqual([]);

    await harness.pluginService.installPath(silentRoot);
    await harness.pluginService.installPath(brokenRoot);
    expect((await startCommand()).mcpServers).toEqual([]);

    await harness.pluginService.installPath(firstRoot);
    await harness.pluginService.installPath(secondRoot);
    const contributed = [
      {
        name: "shared",
        url: { serverPath: "/api/v1/plugins/mcp-first/http/mcp?view=all" },
        headers: {
          "x-plugin-token": `${thread.id}:codex:${host.id}:${project.id}:null`,
        },
        source: { plugin: "mcp-first" },
      },
      {
        name: "docs",
        url: "https://docs.example/mcp",
        headers: { Authorization: "Bearer k" },
        source: { plugin: "mcp-second" },
      },
    ];
    expect((await startCommand()).mcpServers).toEqual(contributed);
    const submitCommand = await prepareTurnSubmitCommandPayload(harness.deps, {
      environment,
      execution,
      permissionEscalation: "ask",
      input: textInput("continue"),
      target: { mode: "start" },
      thread,
      providerThreadId: "provider-thread-mcp",
    });
    expect(submitCommand.resumeContext.mcpServers).toEqual(contributed);

    await harness.pluginService.setEnabled("mcp-first", false);
    expect((await startCommand()).mcpServers).toEqual([
      {
        name: "shared",
        url: "https://second.example/mcp",
        headers: {},
        source: { plugin: "mcp-second" },
      },
      contributed[1],
    ]);
  });

  it("offers a tool source's tools per thread, sorted, without a namespace on a machine, and routes a call by thread", async () => {
    const root = await writePlugin(pluginsDir, {
      name: "bb-plugin-tool-source",
      serverSource: `
        export default function plugin(bb) {
          bb.agents.registerTool({
            name: "taken",
            description: "A registered tool.",
            parameters: { type: "object", properties: {} },
            execute: () => "registered",
          });
          bb.agents.experimental_registerToolSource({
            list: (context) =>
              context.thread.title === "none"
                ? null
                : {
                    namespaces: [
                      { name: "empty", description: "No tools right now." },
                      { name: "docs", description: "The docs server." },
                    ],
                    tools: [
                      { name: "docs__zeta", description: "Last.", inputSchema: { type: "object" }, namespace: "docs" },
                      {
                        name: "docs__echo",
                        description: "Echo text.",
                        inputSchema: { type: "object", properties: { text: { type: "string" } } },
                        namespace: "docs",
                      },
                      { name: "taken", description: "Clashes.", inputSchema: { type: "object" } },
                      { name: "bad name", description: "Bad.", inputSchema: { type: "object" } },
                      { name: "no_schema", description: "Bad.", inputSchema: { type: "string" } },
                    ],
                  },
            execute: (name, params, ctx) =>
              name + " " + JSON.stringify(params) + " " + ctx.threadId,
          });
        }
      `,
    });
    await harness.pluginService.installPath(root);
    const second = await writePlugin(pluginsDir, {
      name: "bb-plugin-tool-source-b",
      serverSource: `
        export default function plugin(bb) {
          bb.agents.experimental_registerToolSource({
            list: () => ({
              namespaces: [
                { name: "docs", description: "Someone else's docs." },
                { name: "aaa", description: "First by name." },
              ],
              tools: [
                { name: "docs__other", description: "Other.", inputSchema: { type: "object" }, namespace: "docs" },
                { name: "aaa__one", description: "One.", inputSchema: { type: "object" }, namespace: "aaa" },
              ],
            }),
            execute: (name) => name,
          });
        }
      `,
    });
    await harness.pluginService.installPath(second);

    const { host } = seedHostSession(harness.deps, { id: "host-tool-source" });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
      path: join(harness.config.dataDir, "tool-source-workspace"),
    });
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      providerId: "codex",
    });
    const quiet = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      providerId: "codex",
      title: "none",
    });
    const execution = await buildExecutionOptions(
      harness.deps,
      { model: "gpt-5" },
      { threadId: thread.id },
    );
    const startCommand = async (target: typeof thread) =>
      buildThreadStartCommand(harness.deps, {
        environment,
        execution,
        fork: null,
        permissionEscalation: "ask",
        input: textInput("hello"),
        projectId: project.id,
        providerId: "codex",
        requestId: encodeClientTurnRequestIdNumber({ value: 50 }),
        syncGeneratedTitle: false,
        thread: target,
      });

    const tools = (await startCommand(thread)).dynamicTools;
    expect(tools.filter((tool) => tool.name === "taken")).toHaveLength(1);
    expect(
      tools
        .filter((tool) => tool.mcpFallback !== undefined)
        .map((tool) => tool.name),
    ).toEqual(["aaa__one", "docs__echo", "docs__zeta"]);
    expect(tools.some((tool) => tool.namespace !== undefined)).toBe(false);

    const serverPlaced = await resolveServerPlacedRuntimeConfig(harness.deps, {
      model: "test-model",
      thread,
    });
    expect(serverPlaced.dynamicToolNamespaces).toEqual([
      { name: "aaa", description: "First by name." },
      { name: "docs", description: "The docs server." },
      { name: "empty", description: "No tools right now." },
    ]);
    expect(
      serverPlaced.dynamicTools
        .filter((tool) => tool.mcpFallback !== undefined)
        .map((tool) => [tool.name, tool.namespace?.name]),
    ).toEqual([
      ["aaa__one", "aaa"],
      ["docs__echo", "docs"],
      ["docs__zeta", "docs"],
    ]);
    expect(tools.find((tool) => tool.name === "docs__echo")).toEqual({
      name: "docs__echo",
      description: "Echo text.",
      inputSchema: { type: "object", properties: { text: { type: "string" } } },
      presentation: expect.any(Object),
      mcpFallback: { plugin: "tool-source" },
    });
    expect(tools.map((tool) => tool.name)).not.toContain("no_schema");

    const routed = harness.pluginService.findAgentTool("docs__echo", thread.id);
    expect(routed?.pluginId).toBe("tool-source");
    expect(harness.pluginService.findAgentTool("docs__echo")).toBeUndefined();
    await expect(
      harness.pluginService.invokeAgentTool({
        pluginId: "tool-source",
        record: routed!.record,
        input: { text: "hi" },
        ctx: {
          threadId: thread.id,
          projectId: project.id,
          callId: "call-tool-source",
          signal: new AbortController().signal,
        },
      }),
    ).resolves.toEqual({
      success: true,
      contentItems: [
        {
          type: "inputText",
          text: `docs__echo {"text":"hi"} ${thread.id}`,
        },
      ],
    });

    expect(
      (await startCommand(quiet)).dynamicTools.map((tool) => tool.name),
    ).not.toContain("docs__echo");
    expect(
      harness.pluginService.findAgentTool("docs__echo", quiet.id),
    ).toBeUndefined();

    await harness.pluginService.setEnabled("tool-source", false);
    await expect(
      harness.pluginService.invokeAgentTool({
        pluginId: "tool-source",
        record: routed!.record,
        input: {},
        ctx: {
          threadId: thread.id,
          projectId: project.id,
          callId: "call-tool-source",
          signal: new AbortController().signal,
        },
      }),
    ).resolves.toMatchObject({ success: false });
  });

  it("resolves provider environment per command, keeps the first plugin on conflicts and carries recordValue", async () => {
    const firstRoot = await writePlugin(pluginsDir, {
      name: "bb-plugin-env-first",
      serverSource: `
        export default function plugin(bb) {
          bb.providers.experimental_contributeEnv("codex", (context) => [
            {
              name: "PLUGIN_CONTEXT",
              value: context.threadId + ":" + context.projectId + ":" + context.hostId,
              reason: "Expose resolution context",
            },
            {
              name: "SHARED_TOKEN",
              value: "first",
              reason: "First registration wins",
            },
          ]);
        }
      `,
    });
    const secondRoot = await writePlugin(pluginsDir, {
      name: "bb-plugin-env-second",
      serverSource: `
        export default function plugin(bb) {
          bb.providers.experimental_contributeEnv("codex", () => [
            {
              name: "SHARED_TOKEN",
              value: "second",
              reason: "Conflicting registration",
            },
            {
              name: "PLUGIN_PROXY_URL",
              value: { serverPath: "/plugins/env-second/proxy" },
              reason: "Use the server auth proxy",
              recordValue: true,
            },
          ]);
        }
      `,
    });
    await harness.pluginService.installPath(firstRoot);
    await harness.pluginService.installPath(secondRoot);

    const { host } = seedHostSession(harness.deps, {
      id: "host-provider-env",
    });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
      path: join(harness.config.dataDir, "provider-env-workspace"),
    });
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      providerId: "codex",
    });
    const execution = await buildExecutionOptions(
      harness.deps,
      { model: "gpt-5" },
      { threadId: thread.id },
    );
    const command = await buildThreadStartCommand(harness.deps, {
      environment,
      execution,
      fork: null,
      permissionEscalation: "ask",
      input: textInput("hello"),
      projectId: project.id,
      providerId: "codex",
      requestId: encodeClientTurnRequestIdNumber({ value: 3 }),
      syncGeneratedTitle: false,
      thread,
    });

    expect(command.contributedEnv).toEqual([
      {
        name: "PLUGIN_CONTEXT",
        value: `${thread.id}:${project.id}:${host.id}`,
        reason: "Expose resolution context",
        source: { plugin: "env-first" },
        recordValue: false,
      },
      {
        name: "SHARED_TOKEN",
        value: "first",
        reason: "First registration wins",
        source: { plugin: "env-first" },
        recordValue: false,
      },
      {
        name: "PLUGIN_PROXY_URL",
        value: { serverPath: "/plugins/env-second/proxy" },
        reason: "Use the server auth proxy",
        source: { plugin: "env-second" },
        recordValue: true,
      },
      {
        name: "BB_THREAD_TOKEN",
        value: harness.deps.threadTokens.issue(thread.id),
        reason: "Proves bb CLI calls from this agent come from this thread",
        source: { core: "thread-token" },
        recordValue: false,
      },
    ]);
  });
});
