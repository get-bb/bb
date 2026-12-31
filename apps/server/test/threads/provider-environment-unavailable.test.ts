import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getEnvironment, getQueuedThreadMessage, getThread } from "@bb/db";
import { threadSchema } from "@bb/domain";
import { describe, expect, it } from "vitest";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import {
  listQueuedThreadCommands,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedQueuedMessage,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const REFUSAL =
  'Plugin "pool" did not supply the environment for codex, so bb did not start the turn. Try again. If it keeps failing, check or disable the plugin.';
const POOLED_ENV = expect.arrayContaining([
  expect.objectContaining({ name: "POOL_TOKEN", value: "pooled" }),
]);

async function installFailsOncePlugin(harness: TestAppHarness) {
  const root = join(harness.config.dataDir, "bb-plugin-pool");
  await mkdir(root);
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "bb-plugin-pool",
      version: "0.1.0",
      bb: {
        name: "Pool",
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

describe("a plugin that fails to supply a provider's environment", () => {
  it("refuses a direct send, then accepts it, without exposing the plugin's error", async () => {
    await withTestHarness(async (harness) => {
      await installFailsOncePlugin(harness);
      const { thread } = seedStartedThread(harness);
      const send = () =>
        post(harness, `/threads/${thread.id}/send`, {
          input: textInput("hello"),
          mode: "auto",
        });

      const refused = await send();
      expect(refused.status).toBe(503);
      expect(await readJson(refused)).toEqual({
        code: "provider_environment_unavailable",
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
      await installFailsOncePlugin(harness);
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
      await installFailsOncePlugin(harness);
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
});
