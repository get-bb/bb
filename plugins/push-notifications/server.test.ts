import type {
  BbPluginApi,
  PluginThreadEventPayloads,
} from "@get-bb/plugin-sdk";
import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { makeThreadResponse } from "@get-bb/plugin/testing";
import { EnvHttpProxyAgent } from "undici";
import { describe, expect, it, vi } from "vitest";
import {
  CLIENT_NOTIFICATION_CHANNEL,
  clientNotificationSchema,
  listPushSubscriptionsOutputSchema,
} from "./contract.js";
import {
  parseStoredNotificationLevel,
  type NotificationLevel,
} from "./preferences.js";
import {
  createPushNotificationsApply,
  inject,
  provides,
  settings,
} from "./server.js";
import { definePlugin } from "@get-bb/plugin/server";
import type {
  ExpoAlertPushMessage,
  ExpoPushMessage,
  PushSenderFetch,
} from "./sender.js";

type ThreadResponse = PluginThreadEventPayloads["thread.idle"]["thread"];
type PendingInteraction =
  PluginThreadEventPayloads["interaction.pending"]["interaction"];

function createPushNotificationsPlugin(
  options: Parameters<typeof createPushNotificationsApply>[0],
) {
  return async (bb: BbPluginApi) => {
    await startPlugin(
      definePlugin({
        inject,
        provides,
        settings,
        apply: createPushNotificationsApply(options),
      }),
      { bb },
    );
  };
}

const COALESCE_MS = 10;
const HANDOFF_MS = 200;
const RECEIPT_MS = 100;
const EXPO_URL = "http://expo.test/push";
const EXPO_RECEIPT_DELAY_MS = 15 * 60 * 1_000;

interface FakeExpo {
  experienceIds: Map<string, string>;
  fetch: PushSenderFetch;
  receiptErrors: Map<string, string>;
  receiptRequests: { url: string; ids: string[] }[];
  unavailableReceipts: Set<string>;
  requests: ExpoPushMessage[][];
  ticketErrors: Map<string, string>;
  urls: string[];
}

function createFakeExpo(options: { includeDetails?: boolean } = {}): FakeExpo {
  const experienceIds = new Map<string, string>();
  const requests: ExpoPushMessage[][] = [];
  const receiptErrors = new Map<string, string>();
  const receiptRequests: FakeExpo["receiptRequests"] = [];
  const unavailableReceipts = new Set<string>();
  const ticketErrors = new Map<string, string>();
  const urls: string[] = [];
  const fetch: PushSenderFetch = async (url, init) => {
    expect(init.dispatcher).toBeInstanceOf(EnvHttpProxyAgent);
    if (url.endsWith("/getReceipts")) {
      const { ids } = JSON.parse(init.body) as { ids: string[] };
      receiptRequests.push({ url, ids });
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            data: Object.fromEntries(
              ids.flatMap((id) => {
                if (unavailableReceipts.has(id)) return [];
                const error = receiptErrors.get(id);
                return [
                  [
                    id,
                    error === undefined
                      ? { status: "ok" }
                      : { status: "error", details: { error } },
                  ],
                ];
              }),
            ),
          }),
      };
    }
    urls.push(url);
    const messages = JSON.parse(init.body) as ExpoPushMessage[];
    requests.push(messages);
    const groups = new Map<string, string[]>();
    for (const message of messages) {
      const experienceId = experienceIds.get(message.to) ?? "@bb/default";
      const tokens = groups.get(experienceId);
      if (tokens) {
        tokens.push(message.to);
      } else {
        groups.set(experienceId, [message.to]);
      }
    }
    if (groups.size > 1) {
      return {
        ok: false,
        status: 400,
        text: async () =>
          JSON.stringify({
            errors: [
              {
                code: "PUSH_TOO_MANY_EXPERIENCE_IDS",
                message:
                  "All push notification messages in a single request must be for the same project.",
                ...(options.includeDetails === false
                  ? {}
                  : { details: Object.fromEntries(groups) }),
              },
            ],
          }),
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          data: messages.map((message) => {
            const error = ticketErrors.get(message.to);
            return error === undefined
              ? { status: "ok", id: `ticket-${message.to}` }
              : { status: "error", details: { error } };
          }),
        }),
    };
  };
  return {
    experienceIds,
    fetch,
    receiptErrors,
    receiptRequests,
    requests,
    ticketErrors,
    unavailableReceipts,
    urls,
  };
}

function alertMessage(
  message: ExpoPushMessage | undefined,
): ExpoAlertPushMessage {
  if (message === undefined || !("title" in message)) {
    throw new Error("Expected an alert push message");
  }
  return message;
}

function pendingQuestion(threadId: string, prompt: string): PendingInteraction {
  return {
    id: `interaction-${threadId}`,
    threadId,
    status: "pending",
    statusReason: null,
    createdAt: 1,
    expiresAt: null,
    resolvedAt: null,
    turnId: `turn-${threadId}`,
    providerId: "codex",
    providerThreadId: `provider-${threadId}`,
    providerRequestId: `request-${threadId}`,
    origin: {
      kind: "provider",
      providerId: "codex",
      providerThreadId: `provider-${threadId}`,
      providerRequestId: `request-${threadId}`,
    },
    payload: {
      kind: "user_question",
      questions: [
        {
          id: "question-1",
          prompt,
          multiSelect: false,
          allowFreeText: true,
          required: true,
        },
      ],
    },
    resolution: null,
  };
}

interface SetupOptions {
  appUrl?: string | null;
  expo?: FakeExpo;
  fetch?: PushSenderFetch;
  now?: () => number;
}

async function setup(options: SetupOptions = {}) {
  const expo = options.expo ?? createFakeExpo();
  const threads = new Map<string, ThreadResponse>();
  const interactions = new Map<string, PendingInteraction[]>();
  const metadata = new Map<string, Record<string, unknown>>();
  let nextId = 1;
  const peopleListeners = new Set<() => void>();
  const written: {
    threadId: string;
    seq: number;
    type: "client/turn/requested";
    data: { initiator: "user"; senderUserId: string };
  }[] = [];
  const listAncestors = vi.fn(
    async ({ threadIds }: { threadIds: readonly string[] }) => ({
      threads: [...new Set(threadIds)].flatMap((threadId) => {
        if (!threads.has(threadId)) return [];
        const ancestorIds: string[] = [];
        let parentId = threads.get(threadId)?.parentThreadId ?? null;
        while (parentId !== null && threads.has(parentId)) {
          ancestorIds.push(parentId);
          parentId = threads.get(parentId)?.parentThreadId ?? null;
        }
        return [{ threadId, ancestorIds }];
      }),
    }),
  );
  const fake = createFakePluginHost({
    pluginId: "push-notifications",
    ...(options.appUrl === undefined ? {} : { appUrl: options.appUrl }),
    settings: { expoPushUrl: EXPO_URL },
    sdk: {
      subscribe: ({ event, callback }) => {
        const listener = () => (callback as (event: object) => void)({});
        if (event === "people:changed") peopleListeners.add(listener);
        return () => void peopleListeners.delete(listener);
      },
      threads: {
        get: async ({ threadId }) => {
          const thread = threads.get(threadId);
          if (!thread) throw new Error("Thread not found");
          return thread;
        },
        experimental_listAncestors: listAncestors,
        experimental_listDescendants: async ({
          threadIds,
          includeArchived = false,
          includeHidden = false,
        }) => ({
          threads: [...new Set(threadIds)].flatMap((threadId) => {
            if (!threads.has(threadId)) return [];
            const walked: ThreadResponse[] = [];
            for (let index = -1; index < walked.length; index += 1) {
              const parentId = index < 0 ? threadId : walked[index]?.id;
              for (const thread of threads.values()) {
                if (thread.parentThreadId === parentId) walked.push(thread);
              }
            }
            const descendantIds = walked
              .filter(
                (thread) =>
                  (includeArchived || thread.archivedAt === null) &&
                  (includeHidden || thread.visibility === "visible"),
              )
              .map((thread) => thread.id);
            return [{ threadId, descendantIds }];
          }),
        }),
        getPluginMetadata: async ({ threadId }) => {
          if (!threads.has(threadId)) throw new Error("Thread not found");
          return metadata.get(threadId) ?? {};
        },
        updatePluginMetadata: async ({ threadId, set, remove }) => {
          if (!threads.has(threadId)) throw new Error("Thread not found");
          const next = { ...(metadata.get(threadId) ?? {}), ...set };
          for (const key of remove ?? []) delete next[key];
          if (Object.keys(next).length === 0) metadata.delete(threadId);
          else metadata.set(threadId, next);
          return next;
        },
        experimental_listPluginMetadata: async ({ threadIds }) => ({
          threads: threadIds.flatMap((threadId) => {
            const value = metadata.get(threadId);
            return value === undefined ? [] : [{ threadId, metadata: value }];
          }),
        }),
        events: {
          list: async ({ threadId, afterSeq = 0 }) =>
            written.filter(
              (row) => row.threadId === threadId && row.seq > Number(afterSeq),
            ) as never,
        },
        interactions: {
          list: async ({ threadId }) => interactions.get(threadId) ?? [],
        },
      },
    },
  });
  await createPushNotificationsPlugin({
    coalesceMs: COALESCE_MS,
    handoffMs: HANDOFF_MS,
    receiptMs: RECEIPT_MS,
    createId: () => `subscription-${nextId++}`,
    fetch: options.fetch ?? expo.fetch,
    ...(options.now === undefined ? {} : { now: options.now }),
  })(fake.bb);

  async function addSubscription(
    expoPushToken = "ExponentPushToken[phone]",
    deviceLabel = "Phone",
    platform: "ios" | "android" = "ios",
  ) {
    return fake.harness.behavior.callRpc("pushSubscriptions.add", {
      expoPushToken,
      platform,
      deviceLabel,
    });
  }

  function setThread(overrides: Partial<ThreadResponse> = {}) {
    const thread = makeThreadResponse({
      id: `thread-${threads.size + 1}`,
      projectId: "project-1",
      status: "idle",
      title: "Fix the flaky test",
      latestAttentionAt: 100,
      ...overrides,
    });
    threads.set(thread.id, thread);
    return thread;
  }

  const service = fake.harness.behavior.runService("push-sender");

  async function stopService() {
    service.controller.abort();
    await service.done;
  }

  async function cleanup() {
    await stopService();
    await fake.harness.lifecycle.dispose();
  }

  function storedLevel(threadId: string): NotificationLevel | null {
    return parseStoredNotificationLevel(metadata.get(threadId) ?? {});
  }

  function moveThread(threadId: string, parentThreadId: string | null) {
    const thread = threads.get(threadId);
    if (!thread) throw new Error("Thread not found");
    threads.set(threadId, { ...thread, parentThreadId });
  }

  async function setLevel(threadId: string, level: string) {
    return fake.harness.behavior.callRpc("threadNotifications.set", {
      threadId,
      level,
    });
  }

  async function getLevel(threadId: string) {
    const result = await fake.harness.behavior.runCli([
      "thread",
      threadId,
      "--json",
    ]);
    const { threadId: _threadId, ...row } = JSON.parse(result.stdout);
    if (result.exitCode !== 0) throw new Error(row.error.message);
    return row;
  }

  async function listLevels(threadIds: readonly string[]) {
    return fake.harness.behavior.callRpc("threadNotifications.list", {
      threadIds,
    });
  }

  function signals(channel: string) {
    return fake.harness.realtimeSignals.filter(
      (signal) => signal.channel === channel,
    );
  }

  async function peopleChanged() {
    for (const listener of peopleListeners) listener();
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  return {
    ...fake,
    peopleChanged,
    written,
    addSubscription,
    cleanup,
    clientSignals: () => signals(CLIENT_NOTIFICATION_CHANNEL),
    expo,
    getLevel,
    interactions,
    listAncestors,
    listLevels,
    setLevel,
    setThread,
    stopService,
    storedLevel,
    moveThread,
    threads,
  };
}

async function waitForCoalesce(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, COALESCE_MS * 4));
}

async function waitForHandoff(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, HANDOFF_MS * 3));
}

describe("several people", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
  const wrote = (
    host: Awaited<ReturnType<typeof setup>>,
    threadId: string,
    senderUserId: string,
  ) =>
    host.written.push({
      threadId,
      seq: host.written.length + 1,
      type: "client/turn/requested",
      data: { initiator: "user", senderUserId },
    });
  const idle = (
    host: Awaited<ReturnType<typeof setup>>,
    thread: ThreadResponse,
  ) =>
    host.harness.behavior.emitThreadEvent("thread.idle", {
      thread,
      lastAssistantText: "Done",
    });

  it("tells each person about their own threads, on their own devices", async () => {
    const host = await setup();
    const people = host.harness.experimental_people;
    try {
      await host.addSubscription("ExponentPushToken[owner]", "Owner");
      const sam = people.add("Sam", { bb: "editor" });
      await host.peopleChanged();
      await people.as(sam, () =>
        host.addSubscription("ExponentPushToken[sam]", "Sam"),
      );
      await expect(
        people.as(sam, () =>
          host.harness.behavior.callRpc("pushSubscriptions.list", {}),
        ),
      ).resolves.toMatchObject({ subscriptions: [{ deviceLabel: "Sam" }] });
      await expect(
        host.harness.behavior.callRpc("pushSubscriptions.list", {}),
      ).resolves.toMatchObject({ subscriptions: [{ deviceLabel: "Owner" }] });

      const sent = () =>
        host.expo.requests
          .splice(0)
          .flat()
          .map((message) => message.to);
      const old = host.setThread();
      await idle(host, old);
      await settle();
      expect(sent()).toEqual(["ExponentPushToken[owner]"]);

      const started = host.setThread();
      wrote(host, started.id, sam.id);
      await idle(host, started);
      await settle();
      expect(sent()).toEqual(["ExponentPushToken[sam]"]);

      const child = host.setThread({ parentThreadId: started.id });
      await people.as(sam, () => host.setLevel(child.id, "all"));
      await idle(host, child);
      await settle();
      expect(sent()).toEqual(["ExponentPushToken[sam]"]);

      wrote(host, started.id, people.owner.id);
      await idle(host, started);
      await settle();
      expect(sent().sort()).toEqual([
        "ExponentPushToken[owner]",
        "ExponentPushToken[sam]",
      ]);

      await people.as(sam, () => host.setLevel(started.id, "muted"));
      expect(host.storedLevel(started.id)).toBeNull();
      await idle(host, started);
      await settle();
      expect(sent()).toEqual(["ExponentPushToken[owner]"]);
    } finally {
      await host.cleanup();
    }
  });
});

describe("push subscription RPC and CLI", () => {
  it("upserts by token, redacts lists, and reports stable RPC errors", async () => {
    const host = await setup();
    try {
      await expect(host.addSubscription()).resolves.toEqual({
        id: "subscription-1",
        created: true,
      });
      await expect(
        host.addSubscription("ExponentPushToken[phone]", "New phone name"),
      ).resolves.toEqual({ id: "subscription-1", created: false });

      const listed = await host.harness.behavior.callRpc(
        "pushSubscriptions.list",
        {},
      );
      expect(listed).toEqual({
        subscriptions: [
          expect.objectContaining({
            id: "subscription-1",
            deviceLabel: "New phone name",
            tokenSuffix: "phone]",
          }),
        ],
      });
      expect(JSON.stringify(listed)).not.toContain("ExponentPushToken");

      await expect(
        host.harness.behavior.callRpc("pushSubscriptions.add", {
          expoPushToken: "token",
          platform: "windows",
          deviceLabel: "PC",
        }),
      ).rejects.toMatchObject({ code: "invalid_input" });
      await expect(
        host.harness.behavior.callRpc("pushSubscriptions.remove", {
          id: "missing",
        }),
      ).rejects.toMatchObject({
        code: "handler_error",
        message: "Push subscription not found: missing",
      });
      await expect(
        host.harness.behavior.callRpc("pushSubscriptions.remove", {
          id: "subscription-1",
        }),
      ).resolves.toEqual({ ok: true });
    } finally {
      await host.cleanup();
    }
  });

  it("provides list, add, remove, and status commands", async () => {
    const host = await setup();
    try {
      await expect(
        host.harness.behavior.runCli([
          "add",
          "--platform",
          "ios",
          "--label",
          "Phone",
          "--token",
          "ExponentPushToken[phone]",
        ]),
      ).resolves.toMatchObject({
        exitCode: 0,
        stdout: "Registered push device subscription-1",
      });
      const list = await host.harness.behavior.runCli(["list", "--json"]);
      expect(JSON.parse(list.stdout)).toEqual({
        subscriptions: [
          expect.objectContaining({
            id: "subscription-1",
            tokenSuffix: "phone]",
          }),
        ],
      });
      expect(list.stdout).not.toContain("ExponentPushToken");
      const status = await host.harness.behavior.runCli(["status", "--json"]);
      expect(JSON.parse(status.stdout)).toEqual({
        enabled: true,
        mobileEnabled: true,
        webEnabled: true,
        desktopEnabled: true,
        activeDeviceFirst: false,
        activeChannels: [],
        defaultLevel: "all",
        childLevel: "input-only",
        subscriptionCount: 1,
        relayUrl: EXPO_URL,
        lastSendOutcome: { status: "never" },
      });
      await expect(
        host.harness.behavior.runCli(["remove", "subscription-1"]),
      ).resolves.toMatchObject({
        exitCode: 0,
        stdout: "Removed push device subscription-1",
      });
    } finally {
      await host.cleanup();
    }
  });

  it("documents limits in help, validates options, and reports errors as JSON", async () => {
    const host = await setup();
    try {
      const help = (await host.harness.behavior.runCli(["add", "--help"]))
        .stdout;
      expect(help).toContain("bb push-notifications add");
      expect(help).toContain("at most 512 characters");

      const badPlatform = await host.harness.behavior.runCli([
        "add",
        "--token",
        "ExponentPushToken[watch]",
        "--platform",
        "watchos",
        "--label",
        "Watch",
      ]);
      expect(badPlatform.exitCode).toBe(1);
      expect(badPlatform.stderr).toContain(
        "invalid value 'watchos' for --platform. Expected one of: ios, android",
      );

      const guessed = await host.harness.behavior.runCli([
        "add",
        "--expo-token",
        "ExponentPushToken[tablet]",
        "--os",
        "android",
        "--device",
        "Tablet",
        "--json",
      ]);
      expect(guessed.exitCode, guessed.stderr).toBe(0);
      expect(JSON.parse(guessed.stdout)).toEqual({
        id: "subscription-1",
        created: true,
      });

      const envelope = await host.harness.behavior.runCli([
        "remove",
        "missing",
        "--json",
      ]);
      expect(envelope.exitCode).toBe(1);
      expect(JSON.parse(envelope.stdout)).toMatchObject({
        ok: false,
        error: {
          code: "subscription_not_found",
          message: "Push subscription not found: missing",
        },
      });
      expect(envelope.stderr).toContain("Push subscription not found: missing");

      const badChannel = await host.harness.behavior.runCli(["test", "sms"]);
      expect(badChannel.exitCode).toBe(1);
      expect(badChannel.stderr).toContain("Use web or desktop");
    } finally {
      await host.cleanup();
    }
  });
});

describe("push sender", () => {
  it("skips only quiet completions, not the next answer", async () => {
    const host = await setup();
    try {
      await host.addSubscription();
      const thread = host.setThread();
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: null,
        quiet: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(host.expo.requests).toHaveLength(0);
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "Action needed.",
      });
      await vi.waitFor(() => expect(host.expo.requests).toHaveLength(1));
      expect(host.expo.requests[0]?.[0]).toMatchObject({
        body: "Action needed.",
      });
    } finally {
      await host.cleanup();
    }
  });
  it("sends a root idle preview to each device and reads the relay setting at flush", async () => {
    const host = await setup();
    try {
      await host.addSubscription();
      await host.addSubscription("ExponentPushToken[tablet]", "Tablet");
      const thread = host.setThread();

      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "Done: the timer race is fixed.\nMore details.",
      });
      await host.harness.behavior.setSettings({
        expoPushUrl: "http://expo.test/changed",
      });

      await vi.waitFor(() => expect(host.expo.requests).toHaveLength(1));
      expect(host.expo.urls).toEqual(["http://expo.test/changed"]);
      expect(host.expo.requests[0]).toHaveLength(2);
      expect(host.expo.requests[0]?.[0]).toMatchObject({
        title: "Fix the flaky test",
        body: "Done: the timer race is fixed. More details.",
        data: {
          kind: "turn-finished",
          projectId: "project-1",
          threadId: thread.id,
        },
        sound: "default",
        channelId: "threads",
        priority: "high",
      });
      expect(host.expo.requests[0]?.[0]?.data).not.toHaveProperty("serverUrl");
      expect(
        host.expo.requests[0]?.map((message) => message.data.subscriptionId),
      ).toEqual(["subscription-1", "subscription-2"]);
      await vi.waitFor(async () => {
        const result = await host.harness.behavior.runCli(["status", "--json"]);
        expect(JSON.parse(result.stdout).lastSendOutcome).toMatchObject({
          status: "sent",
          sentCount: 2,
        });
      });
    } finally {
      await host.cleanup();
    }
  });

  it("sends the first paragraph as plain text with thread references named", async () => {
    const host = await setup();
    try {
      await host.addSubscription();
      host.setThread({ id: "thr_aedn9u3q8i", title: "Fix scroll jumps" });
      host.setThread({
        id: "thr_23456789ab",
        title:
          "Compare bb in-app terminal against Moshi, Termius, and Blink Shell",
      });
      const thread = host.setThread({ title: "Discord Dude" });

      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: [
          "## Summary",
          "",
          "@thread:thr_aedn9u3q8i fixed **[#4793](https://github.com/get-bb/bb/issues/4793)**",
          "as `9579549809`; thr_8quy6y32b5 and snake_case_name remain.",
          "Then see @thread:thr_23456789ab.",
          "",
          "Second paragraph.",
        ].join("\n"),
      });

      await vi.waitFor(() => expect(host.expo.requests).toHaveLength(1));
      expect(host.expo.requests[0]?.[0]).toMatchObject({
        title: "Discord Dude",
        body: "“Fix scroll jumps” fixed #4793 as 9579549809; thr_8quy6y32b5 and snake_case_name remain. Then see “Compare bb in-app terminal against Mosh…”.",
      });
    } finally {
      await host.cleanup();
    }
  });

  it("skips directives, tables, and raw JSON in the preview", async () => {
    const host = await setup();
    try {
      await host.addSubscription();
      const previews = {
        Directive: [
          '::page{id="2d98aecf" version="e4d24dd2" display="inline"}',
          "",
          "Pick one icon and press Ship.",
        ],
        Table: [
          "## Result",
          "",
          "| Step | Before | After |",
          "|---|---|---|",
          "| Template | Unset | Set |",
          "The deployment did not change.",
        ],
        Json: [
          "{",
          '  "ok": true,',
          '  "enrolled": 9',
          "}",
          "",
          "All nine people are enrolled.",
        ],
        "Directive only": ['::page{id="2d98aecf" version="e4d24dd2"}'],
      };
      for (const [title, lines] of Object.entries(previews)) {
        await host.harness.behavior.emitThreadEvent("thread.idle", {
          thread: host.setThread({ title }),
          lastAssistantText: lines.join("\n"),
        });
      }

      await vi.waitFor(() => expect(host.expo.requests).toHaveLength(4));
      const bodies = Object.fromEntries(
        host.expo.requests.map((request) => [
          alertMessage(request[0]).title,
          alertMessage(request[0]).body,
        ]),
      );
      expect(bodies).toEqual({
        Directive: "Pick one icon and press Ship.",
        Table: "The deployment did not change.",
        Json: "All nine people are enrolled.",
        "Directive only": "Finished and waiting for you",
      });
    } finally {
      await host.cleanup();
    }
  });

  it("includes the configured public server URL", async () => {
    const host = await setup({ appUrl: "https://bb.example.test" });
    try {
      await host.addSubscription();
      const thread = host.setThread();

      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "Done",
      });

      await vi.waitFor(() => expect(host.expo.requests).toHaveLength(1));
      expect(host.expo.requests[0]?.[0]?.data).toEqual({
        subscriptionId: "subscription-1",
        kind: "turn-finished",
        projectId: "project-1",
        serverUrl: "https://bb.example.test",
        threadId: thread.id,
      });
    } finally {
      await host.cleanup();
    }
  });

  it("drops child, read, hidden, archived, and stale-status events", async () => {
    let now = 1_000;
    const host = await setup({ now: () => now });
    try {
      await host.addSubscription();
      const child = host.setThread({ parentThreadId: "parent-1" });
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread: child,
        lastAssistantText: "Child done",
      });

      const read = host.setThread({ id: "thread-read" });
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread: read,
        lastAssistantText: "Read done",
      });
      host.threads.set(read.id, {
        ...read,
        latestAttentionAt: now + 1,
        lastReadAt: now + 1,
      });

      const stale = host.setThread({ id: "thread-stale" });
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread: stale,
        lastAssistantText: "Stale done",
      });
      host.threads.set(stale.id, { ...stale, status: "active" });

      const hidden = host.setThread({ id: "thread-hidden" });
      await host.harness.behavior.emitThreadEvent("thread.failed", {
        thread: hidden,
        error: "Failed",
      });
      host.threads.set(hidden.id, {
        ...hidden,
        status: "error",
        visibility: "hidden",
      });

      const archived = host.setThread({ id: "thread-archived" });
      await host.harness.behavior.emitThreadEvent("thread.failed", {
        thread: archived,
        error: "Failed",
      });
      host.threads.set(archived.id, {
        ...archived,
        status: "error",
        archivedAt: now,
      });
      now += 2;
      await waitForCoalesce();
      expect(host.expo.requests).toEqual([]);
      expect(host.clientSignals()).toEqual([]);
    } finally {
      await host.cleanup();
    }
  });

  it("coalesces interaction and idle events, prefers the interaction, and checks it again", async () => {
    const host = await setup();
    try {
      await host.addSubscription();
      const thread = host.setThread({ status: "active", title: "Release" });
      const interaction = pendingQuestion(
        thread.id,
        "Ship to staging or production?",
      );
      host.interactions.set(thread.id, [interaction]);

      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread: { ...thread, status: "idle" },
        lastAssistantText: "Done",
      });
      await host.harness.behavior.emitThreadEvent("interaction.pending", {
        thread,
        interaction,
      });

      await vi.waitFor(() => expect(host.expo.requests).toHaveLength(1));
      expect(host.expo.requests[0]).toEqual([
        expect.objectContaining({
          title: "Release",
          body: "Ship to staging or production?",
          data: expect.objectContaining({ kind: "pending-interaction" }),
        }),
      ]);

      const answered = host.setThread({ id: "thread-answered" });
      const answeredInteraction = pendingQuestion(answered.id, "Continue?");
      host.interactions.set(answered.id, [answeredInteraction]);
      await host.harness.behavior.emitThreadEvent("interaction.pending", {
        thread: answered,
        interaction: answeredInteraction,
      });
      host.interactions.set(answered.id, []);
      await waitForCoalesce();
      expect(host.expo.requests).toHaveLength(1);
    } finally {
      await host.cleanup();
    }
  });

  it("tells every device and client to remove a notified thread's notifications once it is read", async () => {
    const host = await setup({
      appUrl: "https://bb.example.com",
    });
    try {
      await host.addSubscription();
      await host.addSubscription(
        "ExponentPushToken[pixel]",
        "Pixel",
        "android",
      );
      const notified = host.setThread();
      const quiet = host.setThread();
      const dismissals = () =>
        host.harness.realtimeSignals.filter(
          (signal) => signal.channel === "notification-dismiss",
        );

      await host.harness.behavior.emitThreadEvent("experimental_thread.read", {
        thread: notified,
      });
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread: notified,
        lastAssistantText: "Done",
      });
      await vi.waitFor(() => expect(host.expo.requests).toHaveLength(1));

      const read = { ...notified, lastReadAt: 200 };
      await host.harness.behavior.emitThreadEvent("experimental_thread.read", {
        thread: read,
      });
      await vi.waitFor(() => expect(host.expo.requests).toHaveLength(2));
      expect(host.expo.requests[1]).toEqual(
        [
          ["ExponentPushToken[phone]", "subscription-1"],
          ["ExponentPushToken[pixel]", "subscription-2"],
        ].map(([to, subscriptionId]) => ({
          to,
          data: {
            kind: "dismiss",
            threadId: notified.id,
            subscriptionId,
            serverUrl: "https://bb.example.com",
          },
          _contentAvailable: true,
          priority: "normal",
        })),
      );
      expect(dismissals().map((signal) => signal.payload)).toEqual([
        { threadId: notified.id },
      ]);

      await host.harness.behavior.emitThreadEvent("experimental_thread.read", {
        thread: read,
      });
      await host.harness.behavior.emitThreadEvent("experimental_thread.read", {
        thread: { ...quiet, lastReadAt: 200 },
      });
      await waitForCoalesce();
      expect(host.expo.requests).toHaveLength(2);
      expect(dismissals()).toHaveLength(1);
    } finally {
      await host.cleanup();
    }
  });

  it("dismisses a thread notified only on web and desktop", async () => {
    const host = await setup();
    try {
      const thread = host.setThread();
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "Done",
      });
      await vi.waitFor(() => expect(host.clientSignals()).toHaveLength(1));

      await host.harness.behavior.emitThreadEvent("experimental_thread.read", {
        thread: { ...thread, lastReadAt: 200 },
      });
      await vi.waitFor(() =>
        expect(
          host.harness.realtimeSignals
            .filter((signal) => signal.channel === "notification-dismiss")
            .map((signal) => signal.payload),
        ).toEqual([{ threadId: thread.id }]),
      );
      expect(host.expo.requests).toHaveLength(0);
    } finally {
      await host.cleanup();
    }
  });

  it("batches devices and removes rows that Expo rejects as unregistered", async () => {
    const host = await setup();
    try {
      for (let index = 0; index < 101; index += 1) {
        await host.addSubscription(
          `ExponentPushToken[device-${index}]`,
          `Device ${index}`,
        );
      }
      host.expo.ticketErrors.set(
        "ExponentPushToken[device-100]",
        "DeviceNotRegistered",
      );
      const thread = host.setThread({ status: "error" });
      await host.harness.behavior.emitThreadEvent("thread.failed", {
        thread,
        error: "Provider exited with code 1\nStack",
      });

      await vi.waitFor(() => expect(host.expo.requests).toHaveLength(2));
      expect(host.expo.requests.map((batch) => batch.length)).toEqual([100, 1]);
      await vi.waitFor(async () => {
        const listed = listPushSubscriptionsOutputSchema.parse(
          await host.harness.behavior.callRpc("pushSubscriptions.list", {}),
        );
        expect(listed.subscriptions).toHaveLength(100);
      });
      expect(JSON.stringify(host.harness.logEntries)).not.toContain(
        "ExponentPushToken",
      );
    } finally {
      await host.cleanup();
    }
  });

  it("removes rows whose delivery receipt says the device is not registered, after a restart", async () => {
    let now = 1_000;
    const host = await setup({ now: () => now });
    let reloaded: Awaited<
      ReturnType<typeof host.harness.lifecycle.reload>
    > | null = null;
    try {
      await host.addSubscription("ExponentPushToken[phone]", "Phone");
      await host.addSubscription(
        "ExponentPushToken[old-install]",
        "Old install",
        "android",
      );
      host.expo.receiptErrors.set(
        "ticket-ExponentPushToken[phone]",
        "MessageRateExceeded",
      );
      host.expo.receiptErrors.set(
        "ticket-ExponentPushToken[old-install]",
        "DeviceNotRegistered",
      );
      const thread = host.setThread({ status: "error" });
      await host.harness.behavior.emitThreadEvent("thread.failed", {
        thread,
        error: "Provider failed",
      });
      await vi.waitFor(async () => {
        expect(await host.bb.storage.kv.list("expo-receipt:")).toHaveLength(2);
      });

      now += EXPO_RECEIPT_DELAY_MS - 1;
      await host.harness.behavior.runSchedule("expo-receipts");
      expect(host.expo.receiptRequests).toEqual([]);

      reloaded = await host.harness.lifecycle.reload(
        createPushNotificationsPlugin({
          fetch: host.expo.fetch,
          now: () => now,
        }),
      );
      const service = reloaded.harness.behavior.runService("push-sender");
      now += 1;
      const restarted = reloaded;
      await vi.waitFor(async () => {
        await restarted.harness.behavior.runSchedule("expo-receipts");
        const listed = listPushSubscriptionsOutputSchema.parse(
          await restarted.harness.behavior.callRpc(
            "pushSubscriptions.list",
            {},
          ),
        );
        expect(listed.subscriptions.map(({ id }) => id)).toEqual([
          "subscription-1",
        ]);
      });
      expect(host.expo.receiptRequests).toEqual([
        {
          url: "http://expo.test/getReceipts",
          ids: [
            "ticket-ExponentPushToken[old-install]",
            "ticket-ExponentPushToken[phone]",
          ],
        },
      ]);
      expect(await reloaded.bb.storage.kv.list("expo-receipt:")).toEqual([]);
      expect(
        reloaded.harness.logEntries.some(
          (entry) =>
            entry.level === "warn" &&
            entry.message ===
              "Expo push receipt reported MessageRateExceeded for subscription row subscription-1",
        ),
      ).toBe(true);
      expect(JSON.stringify(reloaded.harness.logEntries)).not.toContain(
        "ExponentPushToken",
      );
      service.controller.abort();
      await service.done;
    } finally {
      await reloaded?.harness.lifecycle.dispose();
      await host.cleanup();
    }
  });

  it("cancels a pending receipt request on reload without losing the ticket", async () => {
    const expo = createFakeExpo();
    let now = 1_000;
    let pending: AbortSignal | undefined;
    const host = await setup({
      now: () => now,
      fetch: async (url, init) => {
        if (!url.endsWith("/getReceipts")) return expo.fetch(url, init);
        pending = init.signal;
        if (!pending) throw new Error("Missing schedule signal");
        await new Promise<void>((resolve) =>
          pending?.addEventListener("abort", () => resolve(), { once: true }),
        );
        throw new Error("aborted");
      },
    });
    await host.addSubscription();
    const thread = host.setThread({ status: "error" });
    await host.harness.behavior.emitThreadEvent("thread.failed", {
      thread,
      error: "Provider failed",
    });
    await vi.waitFor(async () =>
      expect(await host.bb.storage.kv.list("expo-receipt:")).toHaveLength(1),
    );
    now += EXPO_RECEIPT_DELAY_MS;
    const check = host.harness.behavior.runSchedule("expo-receipts");
    await vi.waitFor(() => expect(pending?.aborted).toBe(false));
    const reloaded = await host.harness.lifecycle.reload(
      createPushNotificationsPlugin({ fetch: expo.fetch, now: () => now }),
    );
    try {
      expect(pending?.aborted).toBe(true);
      await check;
      expect(await reloaded.bb.storage.kv.list("expo-receipt:")).toHaveLength(
        1,
      );
    } finally {
      await reloaded.harness.lifecycle.dispose();
    }
  });

  it("keeps tickets whose receipts are not ready and drops them after a day", async () => {
    let now = 1_000;
    const host = await setup({ now: () => now });
    try {
      await host.addSubscription();
      host.expo.unavailableReceipts.add("ticket-ExponentPushToken[phone]");
      const thread = host.setThread({ status: "error" });
      await host.harness.behavior.emitThreadEvent("thread.failed", {
        thread,
        error: "Provider failed",
      });
      await vi.waitFor(async () => {
        expect(await host.bb.storage.kv.list("expo-receipt:")).toHaveLength(1);
      });

      now += EXPO_RECEIPT_DELAY_MS;
      await host.harness.behavior.runSchedule("expo-receipts");
      expect(host.expo.receiptRequests).toHaveLength(1);
      expect(await host.bb.storage.kv.list("expo-receipt:")).toHaveLength(1);

      now += 24 * 60 * 60 * 1_000;
      await host.harness.behavior.runSchedule("expo-receipts");
      expect(host.expo.receiptRequests).toHaveLength(1);
      expect(await host.bb.storage.kv.list("expo-receipt:")).toEqual([]);
    } finally {
      await host.cleanup();
    }
  });

  it("warns once per hour for network failures and logs only row ids", async () => {
    let now = 10_000;
    const host = await setup({
      now: () => now,
      fetch: async () => {
        throw new Error("ECONNREFUSED with ExponentPushToken[secret]");
      },
    });
    try {
      await host.addSubscription();
      const trigger = async (id: string) => {
        const thread = host.setThread({ id, status: "error" });
        await host.harness.behavior.emitThreadEvent("thread.failed", {
          thread,
          error: "Provider failed",
        });
        await waitForCoalesce();
      };

      await trigger("thread-first");
      now += 3_599_999;
      await trigger("thread-second");
      now += 1;
      await trigger("thread-third");

      const warnings = host.harness.logEntries.filter(
        (entry) =>
          entry.level === "warn" &&
          entry.message.startsWith("Expo push request failed"),
      );
      expect(warnings).toHaveLength(2);
      expect(warnings[0]?.message).toContain("subscription-1");
      expect(JSON.stringify(host.harness.logEntries)).not.toContain(
        "ExponentPushToken",
      );
    } finally {
      await host.cleanup();
    }
  });

  it("splits mixed-project batches on PUSH_TOO_MANY_EXPERIENCE_IDS and remembers project groups", async () => {
    const host = await setup();
    try {
      await host.addSubscription("ExponentPushToken[stable-1]", "Stable 1");
      await host.addSubscription("ExponentPushToken[stable-2]", "Stable 2");
      await host.addSubscription("ExponentPushToken[nightly-1]", "Nightly 1");
      host.expo.experienceIds.set("ExponentPushToken[stable-1]", "@bb/stable");
      host.expo.experienceIds.set("ExponentPushToken[stable-2]", "@bb/stable");
      host.expo.experienceIds.set(
        "ExponentPushToken[nightly-1]",
        "@bb/nightly",
      );

      const first = host.setThread({ id: "thread-mixed-1" });
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread: first,
        lastAssistantText: "Done",
      });
      await vi.waitFor(() => expect(host.expo.requests).toHaveLength(3));
      expect(
        host.expo.requests.map((batch) => batch.map((message) => message.to)),
      ).toEqual([
        [
          "ExponentPushToken[stable-1]",
          "ExponentPushToken[stable-2]",
          "ExponentPushToken[nightly-1]",
        ],
        ["ExponentPushToken[stable-1]", "ExponentPushToken[stable-2]"],
        ["ExponentPushToken[nightly-1]"],
      ]);
      await vi.waitFor(async () => {
        const result = await host.harness.behavior.runCli(["status", "--json"]);
        expect(JSON.parse(result.stdout).lastSendOutcome).toMatchObject({
          status: "sent",
          sentCount: 3,
        });
      });

      const second = host.setThread({ id: "thread-mixed-2" });
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread: second,
        lastAssistantText: "Done again",
      });
      await vi.waitFor(() => expect(host.expo.requests).toHaveLength(5));
      expect(
        host.expo.requests
          .slice(3)
          .map((batch) => batch.map((message) => message.to)),
      ).toEqual([
        ["ExponentPushToken[stable-1]", "ExponentPushToken[stable-2]"],
        ["ExponentPushToken[nightly-1]"],
      ]);
      expect(JSON.stringify(host.harness.logEntries)).not.toContain(
        "ExponentPushToken",
      );
    } finally {
      await host.cleanup();
    }
  });

  it("falls back to single-token sends when PUSH_TOO_MANY_EXPERIENCE_IDS omits details", async () => {
    const expo = createFakeExpo({ includeDetails: false });
    const host = await setup({ expo });
    try {
      await host.addSubscription("ExponentPushToken[stable-1]", "Stable 1");
      await host.addSubscription("ExponentPushToken[nightly-1]", "Nightly 1");
      expo.experienceIds.set("ExponentPushToken[stable-1]", "@bb/stable");
      expo.experienceIds.set("ExponentPushToken[nightly-1]", "@bb/nightly");

      const thread = host.setThread({ id: "thread-no-details" });
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "Done",
      });
      await vi.waitFor(() => expect(expo.requests).toHaveLength(3));
      expect(
        expo.requests.map((batch) => batch.map((message) => message.to)),
      ).toEqual([
        ["ExponentPushToken[stable-1]", "ExponentPushToken[nightly-1]"],
        ["ExponentPushToken[stable-1]"],
        ["ExponentPushToken[nightly-1]"],
      ]);
      await vi.waitFor(async () => {
        const result = await host.harness.behavior.runCli(["status", "--json"]);
        expect(JSON.parse(result.stdout).lastSendOutcome).toMatchObject({
          status: "sent",
          sentCount: 2,
        });
      });
    } finally {
      await host.cleanup();
    }
  });

  it("handles per-ticket errors after splitting mixed-project batches and stops on single-token rejection", async () => {
    const host = await setup();
    try {
      await host.addSubscription("ExponentPushToken[stable-1]", "Stable 1");
      await host.addSubscription("ExponentPushToken[nightly-gone]", "Gone");
      await host.addSubscription("ExponentPushToken[nightly-ok]", "Nightly OK");
      host.expo.experienceIds.set("ExponentPushToken[stable-1]", "@bb/stable");
      host.expo.experienceIds.set(
        "ExponentPushToken[nightly-gone]",
        "@bb/nightly",
      );
      host.expo.experienceIds.set(
        "ExponentPushToken[nightly-ok]",
        "@bb/nightly",
      );
      host.expo.ticketErrors.set(
        "ExponentPushToken[nightly-gone]",
        "DeviceNotRegistered",
      );

      const thread = host.setThread({ id: "thread-split-ticket-errors" });
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "Done",
      });
      await vi.waitFor(() => expect(host.expo.requests).toHaveLength(3));
      await vi.waitFor(async () => {
        const listed = listPushSubscriptionsOutputSchema.parse(
          await host.harness.behavior.callRpc("pushSubscriptions.list", {}),
        );
        expect(listed.subscriptions).toHaveLength(2);
      });
      await vi.waitFor(async () => {
        const result = await host.harness.behavior.runCli(["status", "--json"]);
        expect(JSON.parse(result.stdout).lastSendOutcome).toMatchObject({
          status: "sent",
          sentCount: 2,
        });
      });
    } finally {
      await host.cleanup();
    }

    const singleRejection = await setup({
      fetch: async () => ({
        ok: false,
        status: 400,
        text: async () =>
          JSON.stringify({
            errors: [{ code: "PUSH_TOO_MANY_EXPERIENCE_IDS" }],
          }),
      }),
    });
    try {
      await singleRejection.addSubscription(
        "ExponentPushToken[single]",
        "Single",
      );
      const thread = singleRejection.setThread({ id: "thread-single-reject" });
      await singleRejection.harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "Done",
      });
      await waitForCoalesce();
      await vi.waitFor(async () => {
        const result = await singleRejection.harness.behavior.runCli([
          "status",
          "--json",
        ]);
        expect(JSON.parse(result.stdout).lastSendOutcome).toMatchObject({
          status: "failed",
          reason: "relay rejected the request",
        });
      });
    } finally {
      await singleRejection.cleanup();
    }
  });
});

describe("web and desktop delivery", () => {
  it("delivers without mobile subscriptions and applies channel changes immediately", async () => {
    const host = await setup();
    try {
      const thread = host.setThread();
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "Done",
      });
      await waitForCoalesce();
      expect(host.clientSignals()).toEqual([
        {
          channel: "notification",
          payload: expect.objectContaining({
            title: thread.title,
            body: "Done",
            threadId: thread.id,
            channels: ["web", "desktop"],
          }),
        },
      ]);
      await host.addSubscription();
      await host.harness.behavior.setSettings({
        mobileEnabled: false,
        webEnabled: false,
      });
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "Desktop only",
      });
      await waitForCoalesce();
      expect(host.clientSignals().at(-1)?.payload).toMatchObject({
        channels: ["desktop"],
      });
      expect(host.expo.requests).toHaveLength(0);
      await host.harness.behavior.setSettings({ desktopEnabled: false });
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "Disabled",
      });
      await waitForCoalesce();
      expect(host.clientSignals()).toHaveLength(2);
    } finally {
      await host.cleanup();
    }
  });

  it("routes CLI and RPC tests only to the selected enabled channel", async () => {
    const host = await setup();
    try {
      expect(await host.harness.behavior.runCli(["test", "web"])).toMatchObject(
        { exitCode: 0 },
      );
      expect(host.clientSignals().at(-1)?.payload).toMatchObject({
        channels: ["web"],
        threadId: null,
      });
      await host.harness.behavior.callRpc("notifications.test", {
        channel: "desktop",
      });
      expect(host.clientSignals().at(-1)?.payload).toMatchObject({
        channels: ["desktop"],
      });
      await host.harness.behavior.setSettings({ desktopEnabled: false });
      expect(
        await host.harness.behavior.runCli(["test", "desktop"]),
      ).toMatchObject({ exitCode: 1 });
      await expect(
        host.harness.behavior.callRpc("notifications.test", {
          channel: "desktop",
        }),
      ).rejects.toThrow("disabled");
      await expect(
        host.harness.behavior.callRpc("notifications.test", { channel: "ios" }),
      ).rejects.toMatchObject({ code: "invalid_input" });
      expect(host.clientSignals()).toHaveLength(2);
    } finally {
      await host.cleanup();
    }
  });
});

describe("active device first", () => {
  type Host = Awaited<ReturnType<typeof setup>>;

  async function setupActive(options: SetupOptions = {}) {
    const host = await setup(options);
    await host.harness.behavior.setSettings({ activeDeviceFirst: true });
    await host.addSubscription();
    return host;
  }

  async function touch(host: Host, channel: string) {
    await host.harness.behavior.callRpc("presence.touch", { channel });
  }

  async function finishTurn(host: Host, thread: ThreadResponse, text: string) {
    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread,
      lastAssistantText: text,
    });
    await waitForCoalesce();
  }

  async function confirmLatest(host: Host) {
    const { id } = clientNotificationSchema.parse(
      host.clientSignals().at(-1)?.payload,
    );
    await host.harness.behavior.callRpc("notifications.received", { id });
  }

  function phoneAlerts(host: Host) {
    return host.expo.requests
      .flat()
      .filter((message) => "title" in message)
      .map((message) => alertMessage(message).body);
  }

  function clientDeliveries(host: Host) {
    return host.clientSignals().map((signal) => {
      const { body, channels } = clientNotificationSchema.parse(signal.payload);
      return [body, channels];
    });
  }

  it("notifies the device in use now and the others later only while unread", async () => {
    const host = await setupActive();
    try {
      const thread = host.setThread();
      await touch(host, "desktop");
      await finishTurn(host, thread, "Done");
      await confirmLatest(host);
      expect(clientDeliveries(host)).toEqual([["Done", ["desktop"]]]);
      expect(phoneAlerts(host)).toEqual([]);
      await waitForHandoff();
      expect(clientDeliveries(host)).toEqual([
        ["Done", ["desktop"]],
        ["Done", ["web"]],
      ]);
      expect(phoneAlerts(host)).toEqual(["Done"]);

      await finishTurn(host, thread, "Read on desktop");
      await confirmLatest(host);
      host.threads.set(thread.id, { ...thread, lastReadAt: Date.now() });
      await waitForHandoff();
      expect(clientDeliveries(host)).toHaveLength(3);
      expect(phoneAlerts(host)).toEqual(["Done"]);
    } finally {
      await host.cleanup();
    }
  });

  it("notifies the other devices at once when no open client confirms delivery", async () => {
    const host = await setupActive();
    try {
      const thread = host.setThread();
      await touch(host, "desktop");
      await finishTurn(host, thread, "Window closed");
      await new Promise((resolve) => setTimeout(resolve, RECEIPT_MS * 2));
      expect(clientDeliveries(host)).toEqual([
        ["Window closed", ["desktop"]],
        ["Window closed", ["web"]],
      ]);
      expect(phoneAlerts(host)).toEqual(["Window closed"]);
    } finally {
      await host.cleanup();
    }
  });

  it("skips the fallback for a thread read or muted while waiting for a receipt", async () => {
    const host = await setupActive();
    try {
      const thread = host.setThread();
      await touch(host, "desktop");
      await finishTurn(host, thread, "Muted while waiting");
      await host.setLevel(thread.id, "muted");
      await new Promise((resolve) => setTimeout(resolve, RECEIPT_MS * 2));
      await host.setLevel(thread.id, "inherit");
      await finishTurn(host, thread, "Read while waiting");
      await host.harness.behavior.emitThreadEvent("experimental_thread.read", {
        thread,
      });
      await new Promise((resolve) => setTimeout(resolve, RECEIPT_MS * 2));
      expect(clientDeliveries(host)).toEqual([
        ["Muted while waiting", ["desktop"]],
        ["Read while waiting", ["desktop"]],
      ]);
      expect(phoneAlerts(host)).toEqual([]);
    } finally {
      await host.cleanup();
    }
  });

  it("sends a held notification only while it is current, unread, and allowed", async () => {
    const host = await setupActive();
    try {
      const thread = host.setThread();
      await touch(host, "web");
      await finishTurn(host, thread, "First");
      await confirmLatest(host);
      await finishTurn(host, thread, "Second");
      await confirmLatest(host);
      await waitForHandoff();
      expect(phoneAlerts(host)).toEqual(["Second"]);

      await finishTurn(host, thread, "Read");
      await confirmLatest(host);
      await host.harness.behavior.emitThreadEvent("experimental_thread.read", {
        thread,
      });
      await finishTurn(host, thread, "Muted");
      await confirmLatest(host);
      await host.setLevel(thread.id, "muted");
      await waitForHandoff();
      expect(phoneAlerts(host)).toEqual(["Second"]);
      expect(clientDeliveries(host).map(([body]) => body)).toEqual([
        "First",
        "Second",
        "Second",
        "Read",
        "Muted",
      ]);
    } finally {
      await host.cleanup();
    }
  });

  it("notifies everywhere at once when the device in use goes quiet, can't be reached, or the setting is off", async () => {
    let clock = 1_000_000;
    const host = await setup({ now: () => clock });
    try {
      await host.harness.behavior.setSettings({ activeDeviceFirst: true });
      const thread = host.setThread();
      await touch(host, "desktop");
      clock += 121_000;
      await expect(
        host.harness.behavior.runCli(["status", "--json"]),
      ).resolves.toMatchObject({
        stdout: expect.stringContaining('"activeChannels":[]'),
      });
      await finishTurn(host, thread, "Stale presence");
      await touch(host, "mobile");
      await finishTurn(host, thread, "No phone registered");
      await host.addSubscription();
      await touch(host, "desktop");
      await host.harness.behavior.setSettings({ activeDeviceFirst: false });
      await finishTurn(host, thread, "Setting off");
      expect(clientDeliveries(host)).toEqual([
        ["Stale presence", ["web", "desktop"]],
        ["No phone registered", ["web", "desktop"]],
        ["Setting off", ["web", "desktop"]],
      ]);
      expect(phoneAlerts(host)).toEqual(["Setting off"]);
    } finally {
      await host.cleanup();
    }
  });
});

describe("sending notifications", () => {
  it("publishes only notifications.send for other plugins to discover", async () => {
    const host = await setup();
    try {
      const published =
        host.harness.registrations.experimental_publishedRpcMethods;
      expect(published.map((entry) => entry.method)).toEqual([
        "notifications.send",
      ]);
      expect(published[0]?.inputSchema).toMatchObject({
        required: ["title"],
        additionalProperties: false,
      });
    } finally {
      await host.cleanup();
    }
  });

  it("delivers a threadless message from another plugin to every channel", async () => {
    const host = await setup({ appUrl: "https://bb.example.test" });
    try {
      await host.addSubscription();
      const result = await host.harness.behavior.callRpc(
        "notifications.send",
        { title: `  ${"Urgent ".repeat(20)}`, body: "Production is down" },
        { experimental_caller: { kind: "plugin", pluginId: "attention" } },
      );

      expect(result).toEqual({
        ok: true,
        channels: ["web", "desktop", "mobile"],
      });
      expect(host.clientSignals()).toEqual([
        {
          channel: "notification",
          payload: expect.objectContaining({
            title: expect.stringMatching(/^Urgent .*…$/u),
            body: "Production is down",
            threadId: null,
            channels: ["web", "desktop"],
          }),
        },
      ]);
      expect(host.expo.requests).toHaveLength(1);
      const message = alertMessage(host.expo.requests[0]?.[0]);
      expect(message.title).toHaveLength(80);
      expect(message).toMatchObject({
        to: "ExponentPushToken[phone]",
        body: "Production is down",
        channelId: "threads",
      });
      expect(message?.data).toEqual({
        subscriptionId: "subscription-1",
        kind: "message",
        serverUrl: "https://bb.example.test",
      });
      expect(
        host.harness.logEntries.some((entry) =>
          entry.message.includes("from plugin attention"),
        ),
      ).toBe(true);
      const status = await host.harness.behavior.runCli(["status", "--json"]);
      expect(JSON.parse(status.stdout).lastSendOutcome).toMatchObject({
        status: "sent",
        sentCount: 1,
      });
    } finally {
      await host.cleanup();
    }
  });

  it("reports only the channels that are on and the relay accepted", async () => {
    const host = await setup();
    try {
      await host.addSubscription();
      await host.harness.behavior.setSettings({ webEnabled: false });
      host.expo.ticketErrors.set(
        "ExponentPushToken[phone]",
        "MessageRateExceeded",
      );
      await expect(
        host.harness.behavior.callRpc("notifications.send", { title: "One" }),
      ).resolves.toEqual({ ok: true, channels: ["desktop"] });
      expect(host.expo.requests).toHaveLength(1);
      expect(host.clientSignals().at(-1)?.payload).toMatchObject({
        body: "",
        channels: ["desktop"],
      });

      host.expo.ticketErrors.clear();
      await host.harness.behavior.setSettings({
        desktopEnabled: false,
        mobileEnabled: false,
      });
      await expect(
        host.harness.behavior.callRpc("notifications.send", { title: "Two" }),
      ).resolves.toEqual({ ok: true, channels: [] });
      expect(host.expo.requests).toHaveLength(1);
      expect(host.clientSignals()).toHaveLength(1);

      const cli = await host.harness.behavior.runCli([
        "send",
        "--title",
        "Three",
        "--json",
      ]);
      expect(cli.exitCode).toBe(1);
      expect(JSON.parse(cli.stdout)).toMatchObject({
        ok: false,
        error: { code: "not_delivered" },
      });

      await host.harness.behavior.setSettings({ mobileEnabled: true });
      await expect(
        host.harness.behavior.runCli(["send", "--title", "Four", "--json"]),
      ).resolves.toMatchObject({
        exitCode: 0,
        stdout: JSON.stringify({ ok: true, channels: ["mobile"] }),
      });
      expect(host.expo.requests.at(-1)?.[0]?.data).toEqual({
        subscriptionId: "subscription-1",
        kind: "message",
      });
    } finally {
      await host.cleanup();
    }
  });

  it("opens the given thread and rejects unknown or deleted ones", async () => {
    const host = await setup();
    try {
      await host.addSubscription();
      const thread = host.setThread({ projectId: "project-7" });
      const deleted = host.setThread({ deletedAt: 5 });

      const cli = await host.harness.behavior.runCli([
        "send",
        "--title",
        "Review ready",
        "--body",
        "PR #12 needs you",
        "--thread",
        thread.id,
      ]);
      expect(cli).toMatchObject({
        exitCode: 0,
        stdout: "Sent to web, desktop, mobile",
      });
      expect(host.clientSignals().at(-1)?.payload).toMatchObject({
        title: "Review ready",
        threadId: thread.id,
      });
      expect(host.expo.requests[0]?.[0]?.data).toEqual({
        subscriptionId: "subscription-1",
        kind: "message",
        projectId: "project-7",
        threadId: thread.id,
      });

      for (const threadId of ["thread-missing", deleted.id]) {
        await expect(
          host.harness.behavior.callRpc("notifications.send", {
            title: "Lost",
            threadId,
          }),
        ).rejects.toMatchObject({
          code: "handler_error",
          message: `Thread not found: ${threadId}`,
        });
      }
      const missing = await host.harness.behavior.runCli([
        "send",
        "--title",
        "Lost",
        "--thread",
        "thread-missing",
        "--json",
      ]);
      expect(JSON.parse(missing.stdout)).toMatchObject({
        error: { code: "thread_not_found" },
      });
      expect(host.clientSignals()).toHaveLength(1);
      expect(host.expo.requests).toHaveLength(1);
    } finally {
      await host.cleanup();
    }
  });

  it("rejects blank titles and sends nothing once the sender stops", async () => {
    const host = await setup();
    try {
      await expect(
        host.harness.behavior.callRpc("notifications.send", { title: "   " }),
      ).rejects.toMatchObject({ code: "invalid_input" });
      const blank = await host.harness.behavior.runCli([
        "send",
        "--title",
        " ",
      ]);
      expect(blank.exitCode).toBe(1);

      await host.stopService();
      await expect(
        host.harness.behavior.callRpc("notifications.send", { title: "Late" }),
      ).rejects.toThrow("Push notifications are not running");
      expect(host.clientSignals()).toHaveLength(0);
    } finally {
      await host.cleanup();
    }
  });
});

describe("thread notification levels", () => {
  it("answers keyed reads and tells every client which threads changed", async () => {
    const host = await setup();
    try {
      const parent = host.setThread({ id: "parent" });
      const child = host.setThread({
        id: "child",
        parentThreadId: parent.id,
      });
      await host.setLevel(parent.id, "muted");
      await expect(
        host.harness.behavior.callRpc("threadNotifications.keyed", {
          keys: [child.id],
        }),
      ).resolves.toEqual({
        child: {
          own: "inherit",
          ancestorCap: { level: "muted", threadId: "parent" },
        },
      });
      expect(host.harness.experimental_rpcInvalidations.flat()).toEqual(
        expect.arrayContaining(["thread:parent", "thread:child"]),
      );
    } finally {
      await host.cleanup();
    }
  });

  it.each([
    {
      name: "unset worker under an unset parent gets the child default",
      grandparent: "inherit",
      parent: "inherit",
      worker: "inherit",
      childLevel: "input-only",
      expected: {
        parent: { effective: "input-only", source: "child-default" },
        worker: { effective: "input-only", source: "child-default" },
      },
    },
    {
      name: "a worker's own all beats the child default",
      grandparent: "inherit",
      parent: "inherit",
      worker: "all",
      childLevel: "input-only",
      expected: {
        parent: { effective: "input-only", source: "child-default" },
        worker: { effective: "all", source: "self" },
      },
    },
    {
      name: "a parent set to all does not raise an unset worker",
      grandparent: "inherit",
      parent: "all",
      worker: "inherit",
      childLevel: "input-only",
      expected: {
        parent: { effective: "all", source: "self" },
        worker: { effective: "input-only", source: "child-default" },
      },
    },
    {
      name: "a muted parent mutes an unset worker",
      grandparent: "inherit",
      parent: "muted",
      worker: "inherit",
      childLevel: "input-only",
      expected: {
        parent: { effective: "muted", source: "self" },
        worker: { effective: "muted", source: "parent" },
      },
    },
    {
      name: "a muted grandparent caps a parent set to all and its workers",
      grandparent: "muted",
      parent: "all",
      worker: "inherit",
      childLevel: "input-only",
      expected: {
        parent: { effective: "muted", source: "parent" },
        worker: { effective: "muted", source: "ancestor" },
      },
    },
    {
      name: "a muted grandparent caps a worker set to all",
      grandparent: "muted",
      parent: "inherit",
      worker: "all",
      childLevel: "all",
      expected: {
        parent: { effective: "muted", source: "parent" },
        worker: { effective: "muted", source: "ancestor" },
      },
    },
  ])("$name", async ({ grandparent, parent, worker, childLevel, expected }) => {
    const host = await setup();
    try {
      await host.harness.behavior.setSettings({ childLevel });
      const root = host.setThread({ id: "root" });
      const middle = host.setThread({ id: "middle", parentThreadId: root.id });
      const leaf = host.setThread({ id: "leaf", parentThreadId: middle.id });
      await host.setLevel(leaf.id, worker);
      await host.setLevel(middle.id, parent);
      await host.setLevel(root.id, grandparent);
      await expect(host.getLevel(middle.id)).resolves.toEqual({
        own: parent,
        ...expected.parent,
      });
      await expect(host.getLevel(leaf.id)).resolves.toEqual({
        own: worker,
        ...expected.worker,
      });
    } finally {
      await host.cleanup();
    }
  });

  it("stores only each thread's own level and resolves limits from the current tree", async () => {
    const host = await setup();
    try {
      const root = host.setThread({ id: "root" });
      const child = host.setThread({ id: "child", parentThreadId: root.id });
      const grandchild = host.setThread({
        id: "grandchild",
        parentThreadId: child.id,
      });
      const other = host.setThread({ id: "other" });

      await host.setLevel(root.id, "muted");
      expect(host.storedLevel(root.id)).toBe("muted");
      expect(host.storedLevel(child.id)).toBeNull();
      expect(host.storedLevel(grandchild.id)).toBeNull();
      expect(host.storedLevel(other.id)).toBeNull();
      await expect(host.getLevel(grandchild.id)).resolves.toEqual({
        own: "inherit",
        effective: "muted",
        source: "ancestor",
      });

      await host.setLevel(child.id, "all");
      expect(host.storedLevel(child.id)).toBe("all");
      await expect(host.getLevel(child.id)).resolves.toEqual({
        own: "all",
        effective: "muted",
        source: "parent",
      });
      await expect(host.getLevel(grandchild.id)).resolves.toEqual({
        own: "inherit",
        effective: "muted",
        source: "ancestor",
      });

      await host.setLevel(root.id, "inherit");
      expect(host.storedLevel(root.id)).toBeNull();
      await expect(host.getLevel(child.id)).resolves.toEqual({
        own: "all",
        effective: "all",
        source: "self",
      });
      await expect(host.getLevel(grandchild.id)).resolves.toEqual({
        own: "inherit",
        effective: "input-only",
        source: "child-default",
      });

      await host.setLevel(child.id, "inherit");
      expect(host.storedLevel(child.id)).toBeNull();

      await host.harness.behavior.setSettings({ defaultLevel: "muted" });
      await expect(host.getLevel(root.id)).resolves.toEqual({
        own: "inherit",
        effective: "muted",
        source: "global",
      });
      await host.harness.behavior.setSettings({ childLevel: "inherit" });
      await expect(host.getLevel(grandchild.id)).resolves.toEqual({
        own: "inherit",
        effective: "muted",
        source: "global",
      });

      await expect(host.getLevel("missing")).rejects.toThrow(
        "Thread not found",
      );
      await expect(host.setLevel("missing", "muted")).rejects.toThrow(
        "Thread not found",
      );
    } finally {
      await host.cleanup();
    }
  });

  it("follows a thread nested under a new parent or released from an archived one", async () => {
    const host = await setup();
    try {
      const muted = host.setThread({ id: "muted" });
      const loud = host.setThread({ id: "loud" });
      const worker = host.setThread({ id: "worker", parentThreadId: muted.id });
      const subWorker = host.setThread({
        id: "sub-worker",
        parentThreadId: worker.id,
        status: "active",
      });
      await host.setLevel(muted.id, "muted");
      await host.setLevel(loud.id, "all");
      await expect(host.getLevel(subWorker.id)).resolves.toMatchObject({
        effective: "muted",
        source: "ancestor",
      });

      host.moveThread(worker.id, loud.id);
      await expect(host.getLevel(subWorker.id)).resolves.toEqual({
        own: "inherit",
        effective: "input-only",
        source: "child-default",
      });
      const question = pendingQuestion(subWorker.id, "Ship it?");
      host.interactions.set(subWorker.id, [question]);
      await host.harness.behavior.emitThreadEvent("interaction.pending", {
        thread: host.threads.get(subWorker.id)!,
        interaction: question,
      });
      await waitForCoalesce();
      expect(host.clientSignals().map((signal) => signal.payload)).toEqual([
        expect.objectContaining({ threadId: subWorker.id, body: "Ship it?" }),
      ]);

      host.moveThread(worker.id, muted.id);
      await expect(host.getLevel(subWorker.id)).resolves.toMatchObject({
        effective: "muted",
        source: "ancestor",
      });
      host.moveThread(worker.id, null);
      await expect(host.getLevel(worker.id)).resolves.toEqual({
        own: "inherit",
        effective: "all",
        source: "global",
      });
      await expect(host.getLevel(subWorker.id)).resolves.toEqual({
        own: "inherit",
        effective: "input-only",
        source: "child-default",
      });
    } finally {
      await host.cleanup();
    }
  });

  it("publishes a moved thread's subtree when its parent changes", async () => {
    const host = await setup();
    try {
      const muted = host.setThread({ id: "muted" });
      const worker = host.setThread({ id: "worker" });
      const subWorker = host.setThread({
        id: "sub-worker",
        parentThreadId: worker.id,
      });
      host.setThread({ id: "other" });
      await host.setLevel(muted.id, "muted");

      host.moveThread(worker.id, muted.id);
      await host.harness.behavior.emitThreadEvent(
        "experimental_thread.parentChanged",
        { thread: host.threads.get(worker.id)!, previousParentThreadId: null },
      );
      const capped = {
        own: "inherit",
        ancestorCap: { level: "muted", threadId: muted.id },
      };
      await expect(host.listLevels([worker.id, subWorker.id])).resolves.toEqual(
        { threads: { [worker.id]: capped, [subWorker.id]: capped } },
      );
    } finally {
      await host.cleanup();
    }
  });

  it("publishes only live, visible descendants and republishes a thread when it is unarchived", async () => {
    const host = await setup();
    try {
      const root = host.setThread({ id: "root" });
      const archived = host.setThread({
        id: "archived",
        parentThreadId: root.id,
        archivedAt: 1,
      });
      const worker = host.setThread({
        id: "worker",
        parentThreadId: archived.id,
      });
      host.setThread({
        id: "hidden",
        parentThreadId: root.id,
        visibility: "hidden",
      });
      const capped = {
        own: "inherit",
        ancestorCap: { level: "muted", threadId: root.id },
      };

      await host.setLevel(root.id, "muted");
      await expect(host.listLevels([root.id, worker.id])).resolves.toEqual({
        threads: {
          [root.id]: { own: "muted", ancestorCap: null },
          [worker.id]: capped,
        },
      });

      const unarchived = { ...archived, archivedAt: null };
      host.threads.set(archived.id, unarchived);
      await host.harness.behavior.emitThreadEvent("thread.unarchived", {
        thread: unarchived,
      });
      await expect(host.listLevels([archived.id, worker.id])).resolves.toEqual({
        threads: { [archived.id]: capped, [worker.id]: capped },
      });
    } finally {
      await host.cleanup();
    }
  });

  it("lists resolved levels in one call and publishes the written thread's subtree", async () => {
    const host = await setup();
    try {
      const root = host.setThread({ id: "root" });
      host.setThread({ id: "child", parentThreadId: root.id });
      host.setThread({ id: "other" });

      await host.setLevel(root.id, "muted");
      const capped = {
        own: "inherit",
        ancestorCap: { level: "muted", threadId: root.id },
      };
      await expect(
        host.listLevels(["root", "child", "other"]),
      ).resolves.toEqual({
        threads: { root: { own: "muted", ancestorCap: null }, child: capped },
      });
      await host.setLevel(root.id, "inherit");
      await expect(
        host.listLevels(["root", "child", "other"]),
      ).resolves.toEqual({ threads: {} });
    } finally {
      await host.cleanup();
    }
  });

  it("lists the requested threads' rows, archived ones included", async () => {
    const host = await setup();
    try {
      const archived = host.setThread({ id: "archived", archivedAt: 1 });
      const plain = host.setThread({ id: "plain" });
      host.setThread({ id: "unrequested" });
      await host.setLevel(archived.id, "muted");
      await host.setLevel("unrequested", "all");
      await expect(
        host.listLevels([archived.id, plain.id, "missing"]),
      ).resolves.toEqual({
        threads: { archived: { own: "muted", ancestorCap: null } },
      });
      await expect(host.listLevels([])).rejects.toMatchObject({
        code: "invalid_input",
      });
    } finally {
      await host.cleanup();
    }
  });

  it("prints and sets levels from the CLI", async () => {
    const host = await setup();
    try {
      const root = host.setThread({ id: "root" });
      const child = host.setThread({ id: "child", parentThreadId: root.id });
      const grandchild = host.setThread({
        id: "grandchild",
        parentThreadId: child.id,
      });
      await expect(
        host.harness.behavior.runCli(["thread", root.id]),
      ).resolves.toMatchObject({
        exitCode: 0,
        stdout: "Notifications for root: all (default)",
      });
      await expect(
        host.harness.behavior.runCli(["thread", root.id, "--level", "muted"]),
      ).resolves.toMatchObject({
        exitCode: 0,
        stdout: "Notifications for root: muted (set on this thread)",
      });
      await expect(
        host.harness.behavior.runCli(["thread", child.id, "--level", "all"]),
      ).resolves.toMatchObject({
        exitCode: 0,
        stdout: "Notifications for child: muted (limited by parent)",
      });
      await expect(
        host.harness.behavior.runCli(["thread", grandchild.id]),
      ).resolves.toMatchObject({
        exitCode: 0,
        stdout: "Notifications for grandchild: muted (limited by an ancestor)",
      });
      const inherited = await host.harness.behavior.runCli([
        "thread",
        child.id,
        "--json",
      ]);
      expect(JSON.parse(inherited.stdout)).toEqual({
        threadId: "child",
        own: "all",
        effective: "muted",
        source: "parent",
      });
      const invalid = await host.harness.behavior.runCli([
        "thread",
        child.id,
        "--level",
        "loud",
      ]);
      expect(invalid.exitCode).toBe(1);
      expect(invalid.stderr).toContain("invalid value 'loud' for --level");
      const missing = await host.harness.behavior.runCli([
        "thread",
        "missing",
        "--json",
      ]);
      expect(missing.exitCode).toBe(1);
      expect(JSON.parse(missing.stdout)).toMatchObject({
        ok: false,
        error: { code: "thread_not_found" },
      });
    } finally {
      await host.cleanup();
    }
  });

  it("applies the resolved level at send time", async () => {
    const host = await setup();
    try {
      const muted = host.setThread({ id: "muted", status: "active" });
      await host.setLevel(muted.id, "muted");
      const mutedQuestion = pendingQuestion(muted.id, "Continue?");
      host.interactions.set(muted.id, [mutedQuestion]);
      await host.harness.behavior.emitThreadEvent("interaction.pending", {
        thread: muted,
        interaction: mutedQuestion,
      });

      const quiet = host.setThread({ id: "quiet" });
      await host.setLevel(quiet.id, "input-only");
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread: quiet,
        lastAssistantText: "Finished quietly",
      });
      await waitForCoalesce();
      expect(host.clientSignals()).toEqual([]);

      host.threads.set(quiet.id, { ...quiet, status: "active" });
      const quietQuestion = pendingQuestion(quiet.id, "Deploy now?");
      host.interactions.set(quiet.id, [quietQuestion]);
      await host.harness.behavior.emitThreadEvent("interaction.pending", {
        thread: quiet,
        interaction: quietQuestion,
      });
      await waitForCoalesce();
      expect(host.clientSignals().map((signal) => signal.payload)).toEqual([
        expect.objectContaining({ threadId: quiet.id, body: "Deploy now?" }),
      ]);

      const failing = host.setThread({ id: "failing", status: "error" });
      await host.setLevel(failing.id, "input-only");
      await host.harness.behavior.emitThreadEvent("thread.failed", {
        thread: failing,
        error: "Provider crashed",
      });

      const inheritedQuiet = host.setThread({
        id: "inherited-quiet",
        parentThreadId: quiet.id,
        status: "active",
      });
      const inheritedQuestion = pendingQuestion(inheritedQuiet.id, "Merge?");
      host.interactions.set(inheritedQuiet.id, [inheritedQuestion]);
      await host.harness.behavior.emitThreadEvent("interaction.pending", {
        thread: inheritedQuiet,
        interaction: inheritedQuestion,
      });
      await waitForCoalesce();
      expect(host.clientSignals().map((signal) => signal.payload)).toEqual([
        expect.objectContaining({ threadId: quiet.id }),
        expect.objectContaining({
          threadId: failing.id,
          body: "Provider crashed",
        }),
        expect.objectContaining({
          threadId: inheritedQuiet.id,
          body: "Merge?",
        }),
      ]);

      await host.harness.behavior.setSettings({ defaultLevel: "input-only" });
      const plain = host.setThread({ id: "plain" });
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread: plain,
        lastAssistantText: "Done",
      });
      await waitForCoalesce();
      expect(host.clientSignals()).toHaveLength(3);
    } finally {
      await host.cleanup();
    }
  });

  it("notifies only chosen trees under a muted default, their workers no louder than the child level", async () => {
    const host = await setup();
    try {
      await host.harness.behavior.setSettings({ defaultLevel: "muted" });
      const plain = host.setThread({ id: "plain" });
      const chosen = host.setThread({ id: "chosen" });
      await host.setLevel(chosen.id, "all");
      const chosenWorker = host.setThread({
        id: "chosen-worker",
        parentThreadId: chosen.id,
      });
      for (const thread of [plain, chosen, chosenWorker]) {
        await host.harness.behavior.emitThreadEvent("thread.idle", {
          thread,
          lastAssistantText: `${thread.id} done`,
        });
      }
      await waitForCoalesce();
      expect(host.clientSignals().map((signal) => signal.payload)).toEqual([
        expect.objectContaining({ threadId: chosen.id }),
      ]);

      const plainWorker = host.setThread({
        id: "plain-worker",
        parentThreadId: plain.id,
      });
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread: plainWorker,
        lastAssistantText: "Worker done",
      });
      await waitForCoalesce();
      expect(host.clientSignals()).toHaveLength(1);

      await host.harness.behavior.setSettings({ childLevel: "all" });
      await host.harness.behavior.emitThreadEvent("thread.idle", {
        thread: plainWorker,
        lastAssistantText: "Worker done again",
      });
      await waitForCoalesce();
      expect(host.clientSignals().at(-1)?.payload).toMatchObject({
        threadId: plainWorker.id,
        body: "Worker done again",
      });
    } finally {
      await host.cleanup();
    }
  });
});
