import { listEvents } from "@bb/db/testing";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnRequestEventDataSchema,
} from "@bb/domain";
import type { PluginHookName } from "@get-bb/plugin-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../../src/services/plugins/plugin-hook-registry.js";
import { queueChildThreadTurnNotificationBestEffort } from "../../../src/services/threads/child-thread-notifications.js";
import { queueParentSystemMessage } from "../../../src/services/threads/parent-system-messages.js";
import { requestQueuedMessageDispatch } from "../../../src/services/threads/queued-message-dispatch.js";
import {
  claimNextQueuedThreadMessageGroup,
  createQueuedThreadMessage,
  listQueuedThreadMessages,
} from "../../helpers/message-queue.js";
import { textInput } from "../../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedQueuedMessage,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../../helpers/seed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";

const PLUGIN = "bb--threads";
const WORKSPACE = "/tmp/message-queue-provider-project";

describe("the message queue from the bundled plugin", () => {
  let harness: TestAppHarness;
  let addThread: (status: "idle" | "active") => string;

  beforeEach(async () => {
    harness = await createTestAppHarness({ threadsPlugin: false });
    const { host } = seedHostSession(harness.deps, { id: "host-queue" });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
      path: WORKSPACE,
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
      path: WORKSPACE,
    });
    addThread = (status) => {
      const thread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        status,
      });
      const providerThreadId = "provider-" + thread.id;
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId,
        threadId: thread.id,
      });
      if (status === "active")
        seedTurnStarted(harness.deps, {
          environmentId: environment.id,
          providerThreadId,
          threadId: thread.id,
          turnId: "turn-" + thread.id,
        });
      return thread.id;
    };
  });
  afterEach(async () => {
    setPluginHookProvider(undefined);
    await harness.cleanup();
  });

  const install = () =>
    harness.pluginService.install("builtin:threads", { kind: "root" });
  const turnOn = (on: boolean) => harness.pluginService.setEnabled(PLUGIN, on);
  const request = async (path: string, body?: unknown) => {
    const response = await harness.app.request("/api/v1" + path, {
      ...(body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
    return {
      status: response.status,
      body: (await response.json()) as unknown,
    };
  };
  const wait = (threadId: string, message: string) =>
    seedQueuedMessage(harness.deps, {
      content: textInput(message),
      threadId,
      waitingOn: { kind: "thread-busy" },
    });
  const listed = async (threadId: string) =>
    (
      (await request(`/threads/${threadId}/queued-messages`)).body as {
        id: string;
      }[]
    ).map(({ id }) => id);
  const sent = (threadId: string) =>
    listEvents(harness.db, { threadId })
      .filter(({ type }) => type === "client/turn/requested")
      .flatMap(
        ({ data }) => turnRequestEventDataSchema.parse(JSON.parse(data)).input,
      )
      .flatMap((part) => (part.type === "text" ? [part.text] : []));

  it("takes over the messages of an older bb, in order, with the claim that a crash left behind", async () => {
    const threadId = addThread("active");
    const ids = ["first", "second", "third"].map(
      (message) => wait(threadId, message).id,
    );
    expect(
      claimNextQueuedThreadMessageGroup(
        harness.db,
        harness.hub,
        threadId,
        () => true,
      ),
    ).toHaveLength(1);
    expect(await install()).toMatchObject({
      id: PLUGIN,
      status: "running",
      statusDetail: null,
    });
    expect(await listed(threadId)).toEqual(ids);
    expect((await request("/queued-messages")).body).toHaveLength(3);
  });

  it("keeps what waits while it is off, and lets a message through that need not wait", async () => {
    await install();
    const busy = addThread("active");
    const idle = addThread("idle");
    for (const message of ["one", "two"])
      expect(
        await request(`/threads/${busy}/queued-messages`, {
          input: textInput(message),
          model: "gpt-5",
          reasoningLevel: "medium",
          permissionMode: "full",
          serviceTier: "default",
        }),
      ).toMatchObject({ status: 201 });
    const ids = await listed(busy);
    expect(ids).toHaveLength(2);

    const notify = vi.spyOn(harness.hub, "notifyThread");
    await turnOn(false);
    expect(notify).toHaveBeenCalledWith(busy, ["queue-changed"]);
    expect(await listed(busy)).toEqual([]);
    expect((await request("/queued-messages")).body).toEqual([]);
    expect(await request(`/threads/${busy}`)).toMatchObject({
      status: 200,
      body: { id: busy, status: "active" },
    });
    for (const refused of [
      await request(`/threads/${busy}/send`, {
        input: textInput("has to wait"),
        mode: "queue-if-active",
      }),
      await request(`/threads/${busy}/queued-messages/${ids[0]}/send`, {
        mode: "auto",
      }),
    ])
      expect(refused).toMatchObject({
        status: 501,
        body: { code: "not_configured" },
      });
    expect(
      await request(`/threads/${idle}/send`, {
        input: textInput("goes at once"),
        mode: "queue-if-active",
      }),
    ).toMatchObject({ status: 200 });
    expect(sent(idle)).toContain("goes at once");
    expect(
      await queueParentSystemMessage(harness.deps, {
        input: textInput("a child finished"),
        parentThreadId: addThread("idle"),
        systemMessageKind: "child-completed",
        systemMessageSubject: null,
      }),
    ).toBe(true);
    const parent = addThread("idle");
    const alreadySent = sent(parent);
    await queueChildThreadTurnNotificationBestEffort(harness.deps, {
      childThread: { id: busy, projectId: "proj_child", title: "Child" },
      parentThreadId: parent,
      turnStatus: "failed",
      turnId: null,
    });
    expect(sent(parent)).toEqual(alreadySent);
    expect(listQueuedThreadMessages(harness.db, parent)).toEqual([]);

    notify.mockClear();
    await turnOn(true);
    expect(notify).toHaveBeenCalledWith(busy, ["queue-changed"]);
    expect(await listed(busy)).toEqual(ids);
  });

  it("sends what waited exactly once, also when it is turned off during a send", async () => {
    await install();
    const threadId = addThread("idle");
    const { id } = wait(threadId, "only once");
    let release = () => {};
    const entered = new Promise<void>((resolve) => {
      const registry: {
        [K in PluginHookName]: PluginHookRegistration<K>[];
      } = {
        "message.dispatch": [
          {
            pluginId: "slow",
            handler: async () => {
              resolve();
              await new Promise<void>((done) => (release = done));
              return { action: "proceed" } as const;
            },
          },
        ],
        "thread.delete_finalize": [],
      };
      setPluginHookProvider({
        listHooks: (hook) => registry[hook],
        invokeHook: async (_pluginId, _label, run) => ({
          ok: true,
          value: await run(),
        }),
        decisionTimeoutMs: 10_000,
        isLoadingPlugins: () => false,
      });
    });
    const wake = () =>
      requestQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId,
      });
    wake();
    await entered;
    await turnOn(false);
    release();
    setPluginHookProvider(undefined);
    await vi
      .waitFor(() =>
        expect(listQueuedThreadMessages(harness.db, threadId)).toHaveLength(0),
      )
      .catch(() => {});
    expect(sent(threadId)).not.toContain("only once");
    await turnOn(true);
    expect(await listed(threadId)).toEqual([id]);
    wake();
    await vi.waitFor(() => expect(sent(threadId)).toContain("only once"));
    expect(
      sent(threadId).filter((message) => message === "only once"),
    ).toHaveLength(1);
    expect(await listed(threadId)).toEqual([]);
  });

  it("does not repeat a turn that someone moved on from while it was off", async () => {
    await install();
    const threadId = addThread("idle");
    const requestId = encodeClientTurnRequestIdNumber({ value: 77 });
    seedEvent(harness.deps, {
      threadId,
      sequence: 90,
      type: "client/turn/requested",
      scope: threadScope(),
      data: {
        direction: "outbound",
        requestId,
        input: textInput("failed"),
        target: { kind: "new-turn" },
        execution: {
          model: "gpt-5",
          serviceTier: "default",
          reasoningLevel: "medium",
          permissionMode: "full",
          source: "client/turn/requested",
        },
        initiator: "user",
        senderThreadId: null,
        request: { method: "turn/start", params: {} },
        source: "tell",
      },
    });
    await turnOn(false);
    const retry = createQueuedThreadMessage(harness.db, harness.hub, {
      threadId,
      content: textInput("failed"),
      senderUserId: null,
      model: "gpt-5",
      reasoningLevel: "medium",
      permissionMode: "full",
      serviceTier: "default",
      waitingOn: { kind: "time" },
      sendAt: Date.now() + 60_000,
      payload: {
        kind: "retry",
        retryOfTurnRequestId: requestId,
        attempt: 2,
        reason: "It failed",
      },
      systemNotice: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(
      await request(`/threads/${threadId}/send`, {
        input: textInput("something else"),
        mode: "auto",
      }),
    ).toMatchObject({ status: 200 });
    await turnOn(true);
    expect(
      (await request(`/threads/${threadId}/queued-messages`)).body,
    ).toMatchObject([{ id: retry.id, waitingOn: { kind: "superseded" } }]);
  });
});
