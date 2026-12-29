import { getOwnerUserId } from "@bb/db";
import type { PluginHookName } from "@get-bb/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  invokePluginInline,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-hook-registry.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { textInput } from "../helpers/prompt-input.js";
import { seedHostSession, seedProjectWithSource } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";
import { listQueuedThreadMessages } from "../helpers/message-queue.js";

describe("plugin-held first messages on archived threads", () => {
  it("leaves the queued message untouched when the plugin rechecks an archived thread", async () => {
    await withTestHarness(async (harness) => {
      const path = "/tmp/archived-plugin-queue";
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path,
      });
      const handler = vi.fn(
        () => ({ action: "wait", reason: "No slots" }) as const,
      );
      const hooks: {
        [Name in PluginHookName]: PluginHookRegistration<Name>[];
      } = {
        "message.dispatch": [{ pluginId: "fixture-gate", handler }],
        "thread.delete_finalize": [],
      };
      setPluginHookProvider({
        listHooks: (hook) => hooks[hook],
        invokeHook: (_pluginId, _label, run) => invokePluginInline(run),
        decisionTimeoutMs: 10_000,
        isLoadingPlugins: () => false,
      });

      try {
        const thread = await createThreadFromRequest(harness.deps, {
          createdByUserId: getOwnerUserId(harness.db),
          environment: {
            type: "host",
            hostId: host.id,
            workspace: { type: "unmanaged", path },
          },
          input: textInput("First dispatch"),
          origin: "sdk",
          projectId: project.id,
          providerId: "codex",
          startedOnBehalfOf: null,
        });
        const messages = () => listQueuedThreadMessages(harness.db, thread.id);
        const [held] = messages();
        if (!held) throw new Error("Expected a queued first message");
        expect(held).toMatchObject({
          state: "waiting",
          waitHolder: "plugin:fixture-gate",
        });
        expect(thread).toMatchObject({
          status: "pending",
          environmentId: null,
        });
        expect(handler).toHaveBeenCalledTimes(1);

        const threadUrl = `/api/v1/threads/${thread.id}`;
        const archived = await harness.app.request(`${threadUrl}/archive-all`, {
          method: "POST",
        });
        expect(archived.status).toBe(200);

        vi.setSystemTime(Date.now() + 2_000);
        await runQueuedMessageDispatch(harness.deps, {
          kind: "plugin-recheck",
        });
        const rowsAfterRecheck = messages();
        const afterRecheck = rowsAfterRecheck.map(
          ({ state, failureReason, nextAttemptAt }) => ({
            state,
            failureReason,
            retryBooked: nextAttemptAt !== null,
          }),
        );
        expect(handler).toHaveBeenCalledTimes(1);
        const afterArchive = await harness.app.request(threadUrl);
        expect(await afterArchive.json()).toMatchObject({
          status: "pending",
          archivedAt: expect.any(Number),
          runtime: { displayStatus: "pending" },
        });

        await runQueuedMessageDispatch(harness.deps, {
          kind: "failed-retry",
          now: Date.now() + 60_000,
        });
        expect(messages()).toEqual(rowsAfterRecheck);

        const stopped = await harness.app.request(`${threadUrl}/stop`, {
          method: "POST",
        });
        expect(stopped.status).toBe(200);
        expect(await stopped.json()).toMatchObject({ status: "pending" });
        const deleted = await harness.app.request(
          `${threadUrl}/queued-messages/${held.id}`,
          { method: "DELETE" },
        );
        expect(deleted.status).toBe(200);
        expect(messages()).toEqual([]);
        const afterDelete = await harness.app.request(threadUrl);
        expect(await afterDelete.json()).toMatchObject({ status: "pending" });

        expect(afterRecheck).toEqual([
          { state: "waiting", failureReason: null, retryBooked: false },
        ]);
      } finally {
        vi.useRealTimers();
        setPluginHookProvider(undefined);
      }
    });
  });
});
