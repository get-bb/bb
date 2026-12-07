import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getThread, listQueuedThreadMessages } from "@bb/db";
import { listEvents } from "@bb/db/testing";
import { threadSchema } from "@bb/domain";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { toThreadQueuedMessage } from "../../src/services/threads/thread-queued-messages.js";
import { buildTurnFailedEvent } from "../../src/services/threads/turn-failed.js";
import { retryFailedTurn } from "../../src/services/threads/turn-retry.js";
import {
  forgetQueuedCommand,
  reportQueuedCommandError,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

const getStateTimeout = "pi did not answer get_state in time";

it.each([
  {
    providerId: "pi",
    model: "anthropic/claude-sonnet-4-6",
    detail: getStateTimeout,
    shouldRetry: true,
  },
  {
    providerId: "pi",
    model: "anthropic/claude-sonnet-4-6",
    detail: "pi extension did not report ready in time",
    shouldRetry: false,
  },
  {
    providerId: "codex",
    model: "gpt-5",
    detail: getStateTimeout,
    shouldRetry: false,
  },
])(
  "handles $providerId startup refusal: $detail",
  async ({ providerId, model, detail, shouldRetry }) => {
    const scratchDir = await mkdtemp(join(tmpdir(), "bb-startup-retry-"));
    try {
      await withTestHarness(async (harness) => {
        const { host } = seedHostSession(harness.deps);
        const workspace = join(scratchDir, "workspace");
        await mkdir(workspace);
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
          path: workspace,
        });
        const environment = seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
          path: workspace,
          status: "ready",
        });
        const text = "First prompt";
        const response = await harness.app.request("/api/v1/threads", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            origin: "app",
            projectId: project.id,
            providerId,
            model,
            input: [{ type: "text", text }],
            environment: { type: "reuse", environmentId: environment.id },
          }),
        });
        expect(response.status).toBe(201);
        const { id: threadId } = threadSchema.parse(await response.json());
        const isThreadStart = ({
          command,
        }: Awaited<ReturnType<typeof waitForQueuedCommand>>) =>
          command.type === "thread.start" && command.threadId === threadId;
        const start = await waitForQueuedCommand(harness, isThreadStart);
        if (start.command.type !== "thread.start")
          throw new Error("Expected thread.start");
        await reportQueuedCommandError(harness, start, {
          errorCode: "command_failed",
          errorMessage: detail,
        });
        expect(getThread(harness.db, threadId)?.status).toBe("error");
        const events = listEvents(harness.db, { threadId });
        expect(
          events
            .filter((event) => event.type === "system/error")
            .map((row) => JSON.parse(row.data)),
        ).toContainEqual({
          code: "thread_command_failed",
          message: "Command thread.start failed",
          detail,
        });
        const failure = buildTurnFailedEvent(harness.db, threadId);
        if (failure === null) throw new Error("Expected a turn.failed payload");
        expect(failure).toMatchObject({
          requestId: start.command.requestId,
          inputAccepted: false,
        });

        const retry = createFakePluginHost({
          pluginId: "provider-retry",
          sdk: {
            threads: {
              retry: async (request) => {
                const thread = getThread(harness.db, request.threadId);
                if (thread === null)
                  throw new Error("Retry must target the same thread");
                return retryFailedTurn(harness.deps, {
                  thread,
                  request: {
                    turnRequestId: request.turnRequestId ?? null,
                    sendAt: request.sendAt ?? null,
                    reason: request.reason ?? "Retry",
                  },
                });
              },
            },
          },
        });
        try {
          const { default: providerRetryPlugin } = (await import(
            new URL(
              "../../../../plugins/provider-retry/server.ts",
              import.meta.url,
            ).href
          )) as { default: (bb: BbPluginApi) => Promise<void> };
          await providerRetryPlugin(retry.bb);
          const result = await retry.harness.behavior.emitThreadEvent(
            "turn.failed",
            failure,
          );
          expect(result.errors).toEqual([]);
          const diagnostic = await retry.harness.behavior.callRpc(
            "decision.get",
            { threadId },
          );
          expect(diagnostic).toMatchObject({
            requestId: start.command.requestId,
            availability: { kind: "not-routed" },
            decision: shouldRetry
              ? { kind: "retry", reason: "Provider unavailable" }
              : { kind: "decline", reason: "not-retryable" },
          });
          const queued = listQueuedThreadMessages(harness.db, threadId);
          if (!shouldRetry) {
            expect(queued).toEqual([]);
            return;
          }
          expect(queued).toHaveLength(1);
          const [row] = queued;
          if (row?.sendAt == null)
            throw new Error("Expected a scheduled retry");
          expect(toThreadQueuedMessage(row).payload).toMatchObject({
            kind: "retry",
            retryOfTurnRequestId: start.command.requestId,
            attempt: 2,
          });
          await runQueuedMessageDispatch(harness.deps, {
            kind: "time-reached",
            now: row.sendAt + 1,
          });
          const restarted = await waitForQueuedCommand(harness, isThreadStart);
          try {
            expect(restarted.command).toMatchObject({
              type: "thread.start",
              threadId,
              input: [{ type: "text", text }],
            });
          } finally {
            forgetQueuedCommand(restarted);
          }
        } finally {
          await retry.harness.dispose();
        }
      });
    } finally {
      await rm(scratchDir, { recursive: true, force: true });
    }
  },
);
