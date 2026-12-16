import {
  seedThread,
  seedThreadRuntimeState,
  seedEvent,
} from "../../../apps/server/test/helpers/seed.js";
import { moveThreadStatus } from "../../../apps/server/test/helpers/thread-status.js";
import { createProjectFixture, createReadyHostThread } from "./fixtures.js";
import type { IntegrationHarness } from "./harness.js";

export async function rateLimitFixture(h: IntegrationHarness) {
  const project = await createProjectFixture(h, { name: "Retry" });
  const { thread: ready, environment } = await createReadyHostThread(h, {
    projectId: project.id,
    workspace: { type: "unmanaged", path: h.repoDir },
  });
  return (
    hours: number,
    options: { model?: string; prepare?(threadId: string): void } = {},
  ) => {
    const { id: threadId } = seedThread(h.server, {
      projectId: project.id,
      environmentId: environment.id,
      providerId: ready.providerId,
      status: "active",
    });
    const key = {
      threadId,
      environmentId: environment.id,
      providerThreadId: "session-" + threadId,
    };
    seedThreadRuntimeState(h.server, { ...key, model: options.model });
    options.prepare?.(threadId);
    const resetsAtMs = Date.now() + hours * 3_600_000;
    seedEvent(h.server, {
      ...key,
      scope: { kind: "thread" },
      sequence: 3,
      type: "provider/rateLimits/updated",
      data: {
        providerThreadId: key.providerThreadId,
        rateLimits: {
          providerId: ready.providerId,
          status: "blocked",
          kind: "subscription-window",
          windows: [
            {
              providerKey: "primary",
              label: null,
              status: "blocked",
              resetsAtMs,
            },
          ],
          reachedReason: null,
          overageStatus: null,
          overageReason: null,
        },
      },
    });
    seedEvent(h.server, {
      ...key,
      scope: { kind: "thread" },
      sequence: 4,
      type: "provider/error",
      data: {
        providerThreadId: key.providerThreadId,
        message: "Simulated provider limit",
        errorInfo: {
          category: "rate-limit",
          httpStatusCode: 429,
          providerCode: null,
        },
      },
    });
    if (!moveThreadStatus(h.server, { threadId, move: "run.failed" }).applied)
      throw Error("Expected failed thread");
    return { threadId, resetsAtMs };
  };
}
