import { getPendingInteraction } from "@bb/db";
import { threadScope } from "@bb/domain";
import { expect, it } from "vitest";
import { ingestThreadEvents } from "../../src/internal/events.js";
import {
  disconnectImportedDaemonSessions,
  handleHostSessionOpened,
  settleRemovedHostWork,
} from "../../src/internal/session-owner-side-effects.js";
import { runThreadLifecycle } from "../../src/services/threads/lifecycle/finish.js";
import { createUserQuestionPayload } from "../helpers/pending-interactions.js";
import {
  seedSession,
  seedThreadFixture,
  seedTurnStarted,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it.each(["replacement", "snapshot", "exit", "connection loss", "removal"])(
  "respects interaction ownership on %s",
  async (cause) => {
    await withTestHarness(async (harness) => {
      const { deps, db } = harness;
      const { host, environment, session, thread } = seedThreadFixture(
        harness,
        {
          thread: { status: "active" },
        },
      );
      const threadId = thread.id;
      const service = deps.pendingInteractions;
      const turn = {
        threadId,
        turnId: "turn-a",
        providerThreadId: "runtime-a",
      };
      seedTurnStarted(deps, turn);
      const question = service.registerPendingInteraction({
        interaction: {
          ...turn,
          providerId: thread.providerId,
          providerRequestId: "choice",
          payload: createUserQuestionPayload(),
        },
      });
      if (question.outcome === "rejected") throw new Error(question.reason);

      const answer = service.requestPluginInteraction({
        threadId,
        pluginId: "review",
        owner: { pluginId: "review" },
        rendererId: "feedback",
        title: "Review",
        payload: {},
        presentation: {
          label: { pending: "Review", completed: "Reviewed" },
          icon: { glyph: "Toolbox" },
        },
        describeSubmission: null,
        timeoutMs: 10_000,
      });
      const form = service
        .listPendingThreadInteractions(threadId)
        .find((item) => item.origin?.kind === "plugin");
      if (!form) throw new Error("Missing review form");

      switch (cause) {
        case "replacement":
          await handleHostSessionOpened(deps, {
            hostId: host.id,
            previousSession: session,
            openedSession: seedSession(deps, host.id, { instanceId: "next" }),
            activeThreads: [],
            openThreadWork: [],
            turnCommandThreadIds: [],
            undeliveredEventThreadIds: [],
          });
          break;
        case "snapshot":
          disconnectImportedDaemonSessions(deps, { sessions: [session] });
          break;
        case "exit":
          await ingestThreadEvents(deps, {
            sourceHostId: host.id,
            logFields: {},
            receivedAt: Date.now(),
            entries: [
              {
                environmentId: environment.id,
                eventIndex: 0,
                envelope: {
                  threadId,
                  event: {
                    threadId,
                    type: "system/error",
                    scope: threadScope(),
                    code: "provider_process_exited",
                    message: "Runtime unavailable",
                  },
                },
              },
            ],
          });
          break;
        case "connection loss":
          await runThreadLifecycle(deps, threadId, {
            type: "daemon.lost",
            reason: "host-connection-lost",
            resuming: false,
          });
          break;
        case "removal":
          settleRemovedHostWork(deps, { hostId: host.id });
          break;
      }

      expect(getPendingInteraction(db, question.interaction.id)?.status).toBe(
        "interrupted",
      );
      if (cause === "removal") {
        await expect(answer).resolves.toMatchObject({ outcome: "cancelled" });
        return;
      }
      expect(getPendingInteraction(db, form.id)?.status).toBe("pending");
      await service.respondToPluginInteraction({
        threadId,
        interactionId: form.id,
        value: { ok: true },
      });
      await expect(answer).resolves.toMatchObject({
        outcome: "submitted",
        value: { ok: true },
      });
    });
  },
);
