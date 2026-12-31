import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ThreadEvent } from "@bb/domain";
import { createAgentRuntime } from "./runtime.js";
import {
  createScriptedEchoLaunch,
  createScriptedEchoRequestRecord,
  fullRuntimeOptions,
  scriptedEchoProcessEnv,
  waitForThreadAgentMessageText,
  withBridgeLaunch,
} from "./test/runtime-test-harness.js";
import { promptTextInput } from "./test/prompt-input.js";
import type { AgentRuntime } from "./types.js";

const echoExampleBridgePath = fileURLToPath(
  new URL(
    "../../../examples/plugins/echo-provider/src/provider-bridge.ts",
    import.meta.url,
  ),
);

describe("skills/configure handshake capability", () => {
  let workspacePath: string;
  const runtimes: AgentRuntime[] = [];

  beforeEach(() => {
    workspacePath = mkdtempSync(join(tmpdir(), "bb-skill-capability-"));
  });

  afterEach(async () => {
    await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
    rmSync(workspacePath, { recursive: true, force: true });
  });

  function stageSkillRoot(): string {
    const root = join(workspacePath, "skills");
    mkdirSync(join(root, "demo"), { recursive: true });
    writeFileSync(join(root, "demo", "SKILL.md"), "---\nname: demo\n---\n");
    return root;
  }

  it("starts a thread on a bridge that does not declare skills.configure, without sending the request", async () => {
    const events: ThreadEvent[] = [];
    const runtime = withBridgeLaunch(
      createAgentRuntime({
        workspacePath,
        skillRoots: [
          {
            id: "global-skills:builtin",
            path: stageSkillRoot(),
            skills: [{ name: "demo", description: "A demo skill." }],
          },
        ],
        onEvent: (event) => events.push(event),
        onToolCall: async () => ({ contentItems: [], success: true }),
      }),
      createScriptedEchoLaunch({
        pluginId: "echo-provider-example",
        modulePath: echoExampleBridgePath,
        capabilities: {
          supportsThreadArchive: false,
          supportsThreadRename: false,
          fork: "none",
        },
      }),
    );
    runtimes.push(runtime);

    await runtime.startThread({
      environmentId: "env-1",
      projectId: "p1",
      providerId: "echo-agent",
      threadId: "t1",
      options: fullRuntimeOptions,
    });
    await runtime.runTurn({
      additionalDirectories: [],
      additionalWorkspaceWriteRoots: [],
      clientRequestId: "creq_skcapab222",
      threadId: "t1",
      input: [promptTextInput({ text: "hello" })],
      options: fullRuntimeOptions,
    });
    await waitForThreadAgentMessageText({
      events,
      providerId: "echo-agent",
      runtime,
      text: "hello",
      threadId: "t1",
    });
    expect(runtime.hasThread("t1")).toBe(true);
  });

  it("rejects a relative skill root path", () => {
    expect(() =>
      createAgentRuntime({
        workspacePath,
        skillRoots: [{ id: "rel", path: "staged/skills", skills: [] }],
        onEvent: () => {},
        onToolCall: async () => ({ contentItems: [], success: true }),
      }),
    ).toThrow(/must use an absolute path: staged\/skills/);
  });

  it("selects a bridge by the session's skill snapshot without replacing sibling sessions", async () => {
    const events: ThreadEvent[] = [];
    const record = createScriptedEchoRequestRecord();
    const originalRoots = [
      { id: "original", path: stageSkillRoot(), skills: [] },
    ];
    const currentRoots = [
      {
        id: "current",
        path: join(workspacePath, "current-skills"),
        skills: [],
      },
    ];
    mkdirSync(currentRoots[0]!.path);
    const runtime = withBridgeLaunch(
      createAgentRuntime({
        workspacePath,
        env: record.env,
        skillRoots: originalRoots,
        onEvent: (event) => events.push(event),
        onToolCall: async () => ({ contentItems: [], success: true }),
      }),
      createScriptedEchoLaunch({ scripted: { identifyProcess: true } }),
    );
    runtimes.push(runtime);
    const startArgs = {
      environmentId: "env-1",
      projectId: "p1",
      providerId: "fake",
      options: fullRuntimeOptions,
    };
    const original = await runtime.startThread({
      ...startArgs,
      threadId: "original",
    });
    const currentArgs = { ...startArgs, skillRoots: currentRoots };
    const current = await runtime.startThread({
      ...currentArgs,
      threadId: "current",
    });
    const reused = await runtime.startThread({
      ...currentArgs,
      threadId: "reused",
    });

    expect(
      record
        .read()
        .filter((entry) => entry.method === "skills/configure")
        .map((entry) => entry.params),
    ).toEqual([{ roots: originalRoots }, { roots: currentRoots }]);
    expect(current.providerThreadId.split("-")[1]).not.toBe(
      original.providerThreadId.split("-")[1],
    );
    expect(reused.providerThreadId.split("-")[1]).toBe(
      current.providerThreadId.split("-")[1],
    );
    await runtime.runTurn({
      additionalDirectories: [],
      additionalWorkspaceWriteRoots: [],
      clientRequestId: "creq_skcapab223",
      threadId: "original",
      input: [promptTextInput({ text: "original session still works" })],
      options: fullRuntimeOptions,
    });
    await waitForThreadAgentMessageText({
      events,
      providerId: "fake",
      runtime,
      text: "original session still works",
      threadId: "original",
    });
  });

  async function startReconfigurableRuntime(args: {
    reconfiguresSkills: boolean;
  }) {
    const events: ThreadEvent[] = [];
    const record = createScriptedEchoRequestRecord();
    const originalRoots = [
      { id: "original", path: stageSkillRoot(), skills: [] },
    ];
    const currentRoots = [
      {
        id: "current",
        path: join(workspacePath, "current-skills"),
        skills: [],
      },
    ];
    mkdirSync(currentRoots[0]!.path);
    const env = {
      ...record.env,
      ...scriptedEchoProcessEnv({
        identifyProcess: true,
        reconfiguresSkills: args.reconfiguresSkills,
      }),
    };
    const runtime = withBridgeLaunch(
      createAgentRuntime({
        workspacePath,
        env,
        skillRoots: originalRoots,
        onEvent: (event) => events.push(event),
        onToolCall: async () => ({ contentItems: [], success: true }),
      }),
      createScriptedEchoLaunch(),
    );
    runtimes.push(runtime);
    const startArgs = {
      environmentId: "env-1",
      projectId: "p1",
      providerId: "fake",
      options: fullRuntimeOptions,
    };
    const existing = await runtime.startThread({
      ...startArgs,
      threadId: "existing",
    });
    const configureRequests = () =>
      record
        .read()
        .filter((entry) => entry.method === "skills/configure")
        .map((entry) => entry.params);
    const runExistingTurn = async (text: string) => {
      await runtime.runTurn({
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: [],
        clientRequestId: "creq_skrecfg222",
        threadId: "existing",
        input: [promptTextInput({ text })],
        options: fullRuntimeOptions,
      });
      await waitForThreadAgentMessageText({
        events,
        providerId: "fake",
        runtime,
        text,
        threadId: "existing",
      });
    };
    return {
      configureRequests,
      env,
      currentRoots,
      existing,
      originalRoots,
      runExistingTurn,
      runtime,
      startArgs,
    };
  }

  it("applies a changed catalog to the open sessions of a bridge that declares skills.reconfigure", async () => {
    const harness = await startReconfigurableRuntime({
      reconfiguresSkills: true,
    });

    await expect(
      harness.runtime.reconfigureSkillRoots({
        skillRoots: harness.currentRoots,
      }),
    ).resolves.toEqual({ appliedToEveryProvider: true });
    const added = await harness.runtime.startThread({
      ...harness.startArgs,
      skillRoots: harness.currentRoots,
      threadId: "added",
    });

    expect(harness.configureRequests()).toEqual([
      { roots: harness.originalRoots },
      { roots: harness.currentRoots },
    ]);
    expect(added.providerThreadId.split("-")[1]).toBe(
      harness.existing.providerThreadId.split("-")[1],
    );
    await harness.runExistingTurn("existing session kept its bridge");
  });

  it("keeps open sessions on their catalog when a sibling bridge cannot refresh", async () => {
    const harness = await startReconfigurableRuntime({
      reconfiguresSkills: true,
    });
    const { runtime, startArgs, originalRoots, currentRoots } = harness;
    const originalEnv = { ...harness.env };
    Object.assign(
      harness.env,
      scriptedEchoProcessEnv({ reconfiguresSkills: false }),
    );
    await runtime.startThread({
      ...startArgs,
      providerId: "static",
      threadId: "sibling",
    });
    Object.assign(harness.env, originalEnv);

    await expect(
      runtime.reconfigureSkillRoots({ skillRoots: currentRoots }),
    ).resolves.toEqual({ appliedToEveryProvider: false });
    expect(harness.configureRequests()).toEqual([
      { roots: originalRoots },
      { roots: originalRoots },
    ]);

    const reused = await runtime.startThread({
      ...startArgs,
      threadId: "default",
    });
    expect(reused.providerThreadId.split("-")[1]).toBe(
      harness.existing.providerThreadId.split("-")[1],
    );
    const added = await runtime.startThread({
      ...startArgs,
      skillRoots: currentRoots,
      threadId: "added",
    });
    expect(added.providerThreadId.split("-")[1]).not.toBe(
      harness.existing.providerThreadId.split("-")[1],
    );
    await harness.runExistingTurn("still on the original bridge");
  });

  it("leaves a bridge that cannot reconfigure skills on its catalog and reports it", async () => {
    const harness = await startReconfigurableRuntime({
      reconfiguresSkills: false,
    });

    await expect(
      harness.runtime.reconfigureSkillRoots({
        skillRoots: harness.currentRoots,
      }),
    ).resolves.toEqual({ appliedToEveryProvider: false });

    expect(harness.configureRequests()).toEqual([
      { roots: harness.originalRoots },
    ]);
    await harness.runExistingTurn("existing session still answers");
  });
});
