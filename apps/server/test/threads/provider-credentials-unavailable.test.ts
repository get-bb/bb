import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getEnvironment, getQueuedThreadMessage, getThread } from "@bb/db";
import { threadSchema, threadScope } from "@bb/domain";
import { describe, expect, it } from "vitest";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import {
  listQueuedThreadCommands,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  EMPTY_WORKSPACE_AGENT_CONTEXT,
  registerHostRpcResponder,
} from "../helpers/host-rpc.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedQueuedMessage,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const REFUSAL =
  'Plugin "credentials" could not supply the credentials for codex. Try again.';
const POOLED_ENV = expect.arrayContaining([
  expect.objectContaining({ name: "POOL_TOKEN", value: "pooled" }),
]);

async function installFailsOnceCredentialPlugin(harness: TestAppHarness) {
  const root = join(harness.config.dataDir, "bb-plugin-credentials");
  await mkdir(root);
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "bb-plugin-credentials",
      version: "0.1.0",
      bb: {
        name: "Credentials",
        description: "Fails its first thread request",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(
    join(root, "server.ts"),
    `export default function plugin(bb) {
      let requests = 0;
      bb.providers.experimental_contributeEnv("codex", ({ threadId }) => {
        if (threadId !== null && ++requests === 1) throw new Error("rejected secret-token");
        return [{ name: "POOL_TOKEN", value: "pooled", reason: "Replaces the local login" }];
      });
      bb.providers.experimental_contributeEnvHealth("codex", () => null);
    }`,
  );
  const entry = await harness.pluginService.installPath(root);
  expect(entry.status).toBe("running");
}

function seedWorkspace(harness: TestAppHarness) {
  const { host, session } = seedHostSession(harness.deps);
  const { project } = seedProjectWithSource(harness.deps, { hostId: host.id });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
  });
  return { environment, host, project, session };
}

function seedStartedThread(harness: TestAppHarness) {
  const workspace = seedWorkspace(harness);
  const thread = seedThread(harness.deps, {
    environmentId: workspace.environment.id,
    projectId: workspace.project.id,
  });
  seedThreadRuntimeState(harness.deps, {
    environmentId: workspace.environment.id,
    providerThreadId: "provider-thread-1",
    threadId: thread.id,
  });
  return { ...workspace, thread };
}

function post(harness: TestAppHarness, path: string, body: object) {
  return harness.app.request(`/api/v1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("a credential plugin that fails", () => {
  it("refuses a direct send, then accepts it, without exposing the plugin's error", async () => {
    await withTestHarness(async (harness) => {
      await installFailsOnceCredentialPlugin(harness);
      const { thread } = seedStartedThread(harness);
      const send = () =>
        post(harness, `/threads/${thread.id}/send`, {
          input: textInput("hello"),
          mode: "auto",
        });

      const refused = await send();
      expect(refused.status).toBe(503);
      expect(await readJson(refused)).toEqual({
        code: "provider_credentials_unavailable",
        message: REFUSAL,
        retryable: true,
      });
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toEqual([]);

      expect((await send()).status).toBe(200);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toMatchObject([{ resumeContext: { contributedEnv: POOLED_ENV } }]);
    });
  });

  it("keeps a queued message and sends it on the booked retry", async () => {
    await withTestHarness(async (harness) => {
      await installFailsOnceCredentialPlugin(harness);
      const { thread } = seedStartedThread(harness);
      const row = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("hello"),
        waitingOn: { kind: "thread-busy" },
      });

      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: thread.id,
      });
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toEqual([]);
      const failed = getQueuedThreadMessage(harness.db, row.id)!;
      expect(failed.failureReason).toBe(REFUSAL);

      await runQueuedMessageDispatch(harness.deps, {
        kind: "failed-retry",
        now: failed.nextAttemptAt!,
      });
      expect(getQueuedThreadMessage(harness.db, row.id)).toBeNull();
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toMatchObject([{ resumeContext: { contributedEnv: POOLED_ENV } }]);
    });
  });

  it("starts a new thread on a second message after its first turn was refused", async () => {
    await withTestHarness(async (harness) => {
      await installFailsOnceCredentialPlugin(harness);
      const { environment, project } = seedWorkspace(harness);
      const created = await post(harness, "/threads", {
        origin: "cli",
        projectId: project.id,
        providerId: "codex",
        model: "gpt-5",
        input: textInput("first"),
        environment: { type: "reuse", environmentId: environment.id },
      });
      expect(created.status).toBe(201);
      const { id } = threadSchema.parse(await readJson(created));
      await expect.poll(() => getThread(harness.db, id)?.status).toBe("error");
      expect(listQueuedThreadCommands(harness, "thread.start", id)).toEqual([]);
      expect(getEnvironment(harness.db, environment.id)?.status).toBe("ready");

      const resent = await post(harness, `/threads/${id}/send`, {
        input: textInput("second"),
        mode: "auto",
      });
      expect(resent.status, JSON.stringify(await resent.clone().json())).toBe(
        200,
      );
      const { command } = await waitForQueuedCommand(
        harness,
        (queued) =>
          queued.command.type === "thread.start" &&
          queued.command.threadId === id,
      );
      expect(command).toMatchObject({
        contributedEnv: POOLED_ENV,
        input: textInput("second"),
      });
    });
  });

  it("still clears a Goal", async () => {
    await withTestHarness(async (harness) => {
      await installFailsOnceCredentialPlugin(harness);
      const { environment, host, session, thread } = seedStartedThread(harness);
      const goalEvent = {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: threadScope(),
      };
      seedEvent(harness.deps, {
        ...goalEvent,
        sequence: 10,
        type: "thread/goal/updated",
        data: {
          providerThreadId: "provider-thread-1",
          objective: "Ship it",
          status: "active",
          tokenBudget: null,
          tokensUsed: 1,
          timeUsedSeconds: 1,
        },
      });
      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: ({ command }) => {
          if (command.type === "host.read_workspace_agent_context") {
            return { ok: true, result: EMPTY_WORKSPACE_AGENT_CONTEXT };
          }
          expect(command.type).toBe("thread.goal.clear");
          seedEvent(harness.deps, {
            ...goalEvent,
            sequence: 11,
            type: "thread/goal/cleared",
            data: { providerThreadId: "provider-thread-1" },
          });
          return { ok: true, result: { cleared: true } };
        },
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/goal/clear`,
        { method: "POST" },
      );
      expect(response.status).toBe(200);
    });
  });
});
