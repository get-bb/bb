import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import plugin from "./server.js";

const SOURCE = `export const meta = {
  name: "hostless-test",
  description: "Runs from a thread without a folder",
  phases: [{ title: "Ask" }],
};
phase("Ask");
return await agent("Say hi");`;

const HOSTLESS_CLI = {
  threadId: "thread-test",
  projectId: "project-test",
  cwd: "/w",
  experimental_hostId: "host_invoker",
};

function hostlessHost(files: Record<string, string> = {}) {
  return createFakePluginHost({
    pluginId: "workflows",
    agentSkillIds: ["workflows"],
    sdk: {
      threads: {
        get: async () =>
          ({
            id: "thread-test",
            projectId: "project-test",
            environmentId: null,
            providerId: "codex",
          }) as never,
        defaultExecutionOptions: async () => ({
          model: "gpt-test",
          reasoningLevel: "medium",
          permissionMode: "full",
          serviceTier: "default",
          source: "default",
        }),
        spawn: async () => ({ id: "child-1" }) as never,
        send: async () => ({ ok: true }),
        stop: async () => ({ ok: true }),
      },
      files: {
        read: async ({ path }: { path: string }) => {
          const content = files[path];
          if (content === undefined) throw new Error(`no file ${path}`);
          return {
            path,
            content,
            contentEncoding: "utf8",
            sizeBytes: content.length,
          } as never;
        },
      },
      providers: {
        list: async () => [
          {
            id: "codex",
            displayName: "Codex",
            logoUrl: null,
            available: true,
            capabilities: {
              supportsThreadArchive: true,
              supportsThreadRename: true,
              supportsServiceTier: true,
              supportsNativeUserQuestion: false,
              supportsFork: true,
              permissionModes: ["full"],
            },
            composerActions: [],
          },
        ],
        models: async () => ({
          providers: [],
          selectedOnlyModels: [],
          modelLoadError: null,
          models: [
            {
              id: "gpt-test",
              model: "gpt-test",
              displayName: "GPT Test",
              description: "test",
              supportedReasoningEfforts: [
                { reasoningEffort: "medium", description: "test" },
              ],
              defaultReasoningEffort: "medium",
              isDefault: true,
            },
          ],
        }),
      },
    },
  });
}

async function eventually(assertion: () => void): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (true) {
    try {
      assertion();
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

describe("workflows from an origin thread without an environment", () => {
  const harnesses: Array<ReturnType<typeof createFakePluginHost>["harness"]> =
    [];
  afterEach(async () => {
    await Promise.all(harnesses.map((harness) => harness.dispose()));
    harnesses.length = 0;
  });

  it("validates an inline script", async () => {
    const { bb, harness } = hostlessHost();
    harnesses.push(harness);
    await plugin(bb);

    const result = await harness.runCli(
      ["validate", "--script", SOURCE],
      HOSTLESS_CLI,
    );

    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      valid: true,
      origin: { kind: "script" },
    });
  });

  it("reads a relative --file on the machine the command runs on", async () => {
    const { bb, harness } = hostlessHost({ "/w/flows/a.js": SOURCE });
    harnesses.push(harness);
    await plugin(bb);

    const result = await harness.runCli(
      ["validate", "--file", "flows/a.js"],
      HOSTLESS_CLI,
    );

    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      valid: true,
      origin: { kind: "scriptPath", path: "/w/flows/a.js" },
    });
    expect(harness.sdk.callsTo("files.read")[0]?.[0]).toMatchObject({
      hostId: "host_invoker",
      path: "/w/flows/a.js",
    });
  });

  it("refuses --host when it would not choose where --file is read", async () => {
    const { bb, harness } = hostlessHost();
    harnesses.push(harness);
    await plugin(bb);

    const result = await harness.runCli(
      ["validate", "--script", SOURCE, "--host", "other"],
      HOSTLESS_CLI,
    );

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("--host only applies to --file");
  });

  it("refuses a named workflow with a message naming script", async () => {
    const { bb, harness } = hostlessHost();
    harnesses.push(harness);
    await plugin(bb);

    const result = await harness.callAgentTool("bb_workflow_run", {
      name: "review",
    });

    expect(JSON.stringify(result)).toContain(
      "pass the workflow inline as script",
    );
  });

  it("starts an inline script from the agent tool and places workers by project default", async () => {
    const { bb, harness } = hostlessHost();
    harnesses.push(harness);
    await plugin(bb);

    const started = await harness.callAgentTool("bb_workflow_run", {
      script: SOURCE,
    });
    expect(typeof started).toBe("string");
    expect(JSON.parse(started as string)).toMatchObject({ status: "queued" });

    const worker = harness.runService("workflow-worker");
    await eventually(() => {
      expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(1);
    });
    worker.controller.abort();
    await worker.done;
    expect(harness.sdk.callsTo("threads.spawn")[0]?.[0]).toMatchObject({
      projectId: "project-test",
      environment: { type: "project-default" },
    });
    expect(harness.sdk.callsTo("providers.models")[0]?.[0]).toMatchObject({
      projectId: "project-test",
    });
  });
});
