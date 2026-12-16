import { listQueuedThreadMessages } from "@bb/db";
import {
  IDEMPOTENCY_KEY_HEADER,
  sendMessageResponseSchema,
} from "@bb/server-contract";
import { installServiceReader } from "../helpers/service-reader.js";
import { ThreadDelivery } from "@get-bb/plugin/thread-delivery";
import { describe, expect, it, vi } from "vitest";
import { listQueuedThreadCommands } from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import {
  startTestServer,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

function seedIdleThread(harness: TestAppHarness, value: string) {
  const { host } = seedHostSession(harness.deps, {
    id: `host-send-idempotency-${value}`,
  });
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: `/tmp/send-idempotency-${value}`,
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: `/tmp/send-idempotency-${value}`,
    status: "ready",
  });
  const thread = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    status: "idle",
  });
  seedThreadRuntimeState(harness.deps, {
    environmentId: environment.id,
    providerThreadId: `provider-send-idempotency-${value}`,
    threadId: thread.id,
  });
  return thread;
}

async function sendFollowUp(
  harness: TestAppHarness,
  threadId: string,
  headers: Record<string, string>,
): Promise<Response> {
  return harness.app.request(`/api/v1/threads/${threadId}/send`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({
      input: textInput("Run the tests"),
      mode: "queue-if-active",
      model: "gpt-5",
      permissionMode: "full",
      reasoningLevel: "medium",
      serviceTier: "default",
    }),
  });
}

async function readSendResponse(response: Response) {
  expect(response.status).toBe(200);
  return sendMessageResponseSchema.parse(await readJson(response));
}

it("does not submit a second message when the installed sender loses an accepted reply", async () => {
  const server = await startTestServer();
  try {
    const known = seedIdleThread(server, "known");
    const lost = seedIdleThread(server, "lost");
    const pluginId = "single-delivery";
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const input = {
      input: textInput("Run the tests"),
      mode: "queue-if-active" as const,
      model: "gpt-5",
      permissionMode: "full" as const,
      reasoningLevel: "medium",
      serviceTier: "default",
    };
    const { client } = await installServiceReader(
      server,
      pluginId,
      ThreadDelivery,
      (c) => c.send(known.id, input),
    );
    const threads = server.pluginService.getApi(pluginId)!.sdk.threads;
    const delivered = await client.send(known.id, input);
    expect(delivered).toMatchObject({
      ok: true,
      delivery: "sent",
      messageSequence: expect.any(Number),
    });
    expect(
      listQueuedThreadCommands(server, "turn.submit", known.id),
    ).toHaveLength(1);
    const original = threads.send.bind(threads);
    const spy = vi
      .spyOn(threads, "send")
      .mockImplementationOnce(async (args) => {
        expect(await original(args)).toMatchObject({ delivery: "sent" });
        throw Error("Response lost");
      });
    await expect(client.send(lost.id, input)).rejects.toThrow("Response lost");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(
      listQueuedThreadCommands(server, "turn.submit", lost.id),
    ).toHaveLength(1);
    expect(listQueuedThreadMessages(server.db, lost.id)).toEqual([]);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await server.close();
  }
});

// #8730: the browser re-sent a Send whose response it lost. The thread was
// already running the first copy, so the re-send queued a second one that
// started another turn when the first finished.
describe("send idempotency", () => {
  it("answers a re-sent Send with the first response instead of queueing a copy", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedIdleThread(harness, "sequential");
      const headers = { [IDEMPOTENCY_KEY_HEADER]: "tap-1" };

      const first = await readSendResponse(
        await sendFollowUp(harness, thread.id, headers),
      );
      const resent = await readSendResponse(
        await sendFollowUp(harness, thread.id, headers),
      );

      expect(first).toMatchObject({ delivery: "sent" });
      expect(resent).toEqual(first);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(1);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);

      // A new tap carries a new key and still queues behind the running turn.
      const nextTap = await readSendResponse(
        await sendFollowUp(harness, thread.id, {
          [IDEMPOTENCY_KEY_HEADER]: "tap-2",
        }),
      );
      expect(nextTap).toMatchObject({ delivery: "queued" });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(1);
    });
  });

  it("holds a re-send that arrives while the first attempt is still running", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedIdleThread(harness, "concurrent");
      const headers = { [IDEMPOTENCY_KEY_HEADER]: "tap-1" };

      const [first, resent] = await Promise.all([
        sendFollowUp(harness, thread.id, headers).then(readSendResponse),
        sendFollowUp(harness, thread.id, headers).then(readSendResponse),
      ]);

      expect(first).toMatchObject({ delivery: "sent" });
      expect(resent).toEqual(first);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(1);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
    });
  });
});
