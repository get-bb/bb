import type { Threads } from "@get-bb/plugin-sdk/next";
import { randomUUID } from "node:crypto";
import type {
  BbPluginApi,
  ExperimentalPluginRpcCaller,
  PluginThreadEventPayloads,
} from "@get-bb/plugin-sdk";
import { EnvHttpProxyAgent, fetch as undiciFetch } from "undici";
import type { Dispatcher } from "undici";
import { z } from "zod";
import {
  notification as notificationChannel,
  dismissal,
  deliveryChannelSchema,
  NOTIFICATION_BODY_MAX_LENGTH,
  NOTIFICATION_TITLE_MAX_LENGTH,
  type ClientNotification,
  type ClientNotificationDismissal,
  type DeliveryChannel,
  type PushSubscription,
  type SendNotificationInput,
} from "./contract.js";
import { notificationPreviewText, truncate } from "./notification-text.js";
import {
  NOTIFICATION_KINDS_BY_LEVEL,
  type NotificationLevel,
  type PushNotificationKind,
} from "./preferences.js";
import type { Presence } from "./presence.js";
import type { PushSubscriptionStore } from "./subscriptions.js";

type ThreadResponse = PluginThreadEventPayloads["thread.idle"]["thread"];
type PendingInteraction =
  PluginThreadEventPayloads["interaction.pending"]["interaction"];

const EXPO_PUSH_BATCH_SIZE = 100;
const DEFAULT_COALESCE_MS = 2_000;
const DEFAULT_HANDOFF_MS = 90_000;
const DEFAULT_RECEIPT_MS = 5_000;
const EXPO_RECEIPT_BATCH_SIZE = 300;
const EXPO_RECEIPT_DELAY_MS = 15 * 60 * 1_000;
const EXPO_RECEIPT_RETENTION_MS = 24 * 60 * 60 * 1_000;
const EXPO_RECEIPT_KEY_PREFIX = "expo-receipt:";
const NETWORK_WARNING_INTERVAL_MS = 60 * 60 * 1_000;
const LAST_OUTCOME_KEY = "last-send-outcome";
const DELIVERED_THREAD_KEY_PREFIX = "delivered-thread:";
const FALLBACK_BODIES: Record<PushNotificationKind, string> = {
  "pending-interaction": "Waiting for your input",
  "thread-error": "The thread hit an error",
  "turn-finished": "Finished and waiting for you",
};
const PUSH_KIND_PRIORITY: readonly PushNotificationKind[] = [
  "pending-interaction",
  "thread-error",
  "turn-finished",
];

const expoPushTicketSchema = z.union([
  z.object({ status: z.literal("ok"), id: z.string().optional() }),
  z.object({
    status: z.literal("error"),
    message: z.string().optional(),
    details: z
      .object({ error: z.string().optional() })
      .passthrough()
      .optional(),
  }),
]);
const EXPO_TOO_MANY_EXPERIENCE_IDS_CODE = "PUSH_TOO_MANY_EXPERIENCE_IDS";

const expoPushErrorSchema = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
  details: z
    .record(z.string(), z.array(z.string()))
    .optional()
    .catch(undefined),
});
const expoPushResponseSchema = z.object({
  data: z.array(expoPushTicketSchema).optional(),
  errors: z.array(expoPushErrorSchema).optional(),
});
const expoPushReceiptResponseSchema = z.object({
  data: z.record(z.string(), expoPushTicketSchema),
});
const pendingExpoReceiptSchema = z
  .object({ subscriptionId: z.string(), sentAt: z.number() })
  .strict();

export const lastSendOutcomeSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("never") }).strict(),
  z
    .object({
      status: z.literal("sent"),
      at: z.number().int().nonnegative(),
      sentCount: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      status: z.literal("failed"),
      at: z.number().int().nonnegative(),
      reason: z.string().min(1),
    })
    .strict(),
]);

export type LastSendOutcome = z.infer<typeof lastSendOutcomeSchema>;

export const SENT_NOTIFICATION_KIND = "message";
export const DISMISS_NOTIFICATION_KIND = "dismiss";

interface PushNotificationData {
  kind: PushNotificationKind | typeof SENT_NOTIFICATION_KIND;
  projectId?: string;
  serverUrl?: string;
  subscriptionId: string;
  threadId?: string;
}

interface DismissNotificationData {
  kind: typeof DISMISS_NOTIFICATION_KIND;
  serverUrl?: string;
  subscriptionId: string;
  threadId: string;
}

export class SendNotificationError extends Error {
  readonly code: "thread_not_found" | "sender_stopped";

  constructor(code: SendNotificationError["code"], message: string) {
    super(message);
    this.name = "SendNotificationError";
    this.code = code;
  }
}

interface OutgoingNotification {
  title: string;
  body: string;
  kind: PushNotificationData["kind"];
  thread: { id: string; projectId: string } | null;
}

interface PreparedNotification {
  message: Omit<ClientNotification, "channels">;
  kind: OutgoingNotification["kind"];
  thread: OutgoingNotification["thread"];
}

interface ThreadNotification extends PreparedNotification {
  kind: PushNotificationKind;
}

interface DeliverySettings {
  mobileEnabled: boolean;
  webEnabled: boolean;
  desktopEnabled: boolean;
  activeDeviceFirst: boolean;
}

export interface ExpoAlertPushMessage {
  to: string;
  title: string;
  body: string;
  data: PushNotificationData;
  sound: "default";
  channelId: "threads";
  priority: "high";
}

export interface ExpoBackgroundPushMessage {
  to: string;
  data: DismissNotificationData;
  _contentAvailable: true;
  priority: "normal";
}

export type ExpoPushMessage = ExpoAlertPushMessage | ExpoBackgroundPushMessage;

export type PushSenderFetch = (
  url: string,
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: string;
    dispatcher: Dispatcher;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

interface PendingThreadPush {
  bodies: Map<PushNotificationKind, string>;
  eventAt: number;
  kinds: Set<PushNotificationKind>;
  timer: ReturnType<typeof setTimeout>;
}

interface Delivery {
  message: ExpoPushMessage;
  subscription: PushSubscription;
}

interface BatchResult {
  sentCount: number;
  failure: string | null;
}

interface PendingExpoReceipt {
  ticketId: string;
  subscriptionId: string;
}

export interface PushSender {
  checkExpoReceipts(signal: AbortSignal): Promise<void>;
  getLastOutcome(): LastSendOutcome;
  onInteractionPending(
    payload: PluginThreadEventPayloads["interaction.pending"],
  ): void;
  onThreadFailed(payload: PluginThreadEventPayloads["thread.failed"]): void;
  onThreadIdle(payload: PluginThreadEventPayloads["thread.idle"]): void;
  onThreadRead(
    payload: PluginThreadEventPayloads["experimental_thread.read"],
  ): void;
  receive(id: string): void;
  send(
    input: SendNotificationInput,
    caller: ExperimentalPluginRpcCaller,
  ): Promise<DeliveryChannel[]>;
  settle(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface CreatePushSenderArgs {
  realtime: import("@get-bb/plugin-sdk/next/realtime").Realtime;
  threads: Threads;
  bb: BbPluginApi;
  subscriptions: PushSubscriptionStore;
  getExpoPushUrl(): Promise<string>;
  getNotificationLevel(thread: {
    id: string;
    parentThreadId: string | null;
  }): Promise<NotificationLevel>;
  getDeliverySettings(): Promise<DeliverySettings>;
  presence: Presence;
  fetch?: PushSenderFetch;
  coalesceMs?: number;
  handoffMs?: number;
  receiptMs?: number;
  now?: () => number;
}

function firstLine(text: string): string {
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return "";
}

function threadDisplayTitle(thread: ThreadResponse): string {
  const title = thread.title?.trim();
  if (title) return title;
  const fallback = thread.titleFallback?.trim();
  if (fallback) return fallback;
  return `Thread ${thread.id.slice(0, 8)}`;
}

function describePendingInteraction(interaction: PendingInteraction): string {
  const payload = interaction.payload;
  if (payload.kind === "user_question") {
    const prompt = firstLine(payload.questions[0]?.prompt ?? "");
    return prompt || "The agent has a question for you";
  }
  if (payload.kind === "approval") {
    const subject = payload.subject;
    if (subject.kind === "command") {
      return `Approve command: ${firstLine(subject.command)}`;
    }
    if (subject.kind === "file_change") return "Approve file changes";
    if (subject.kind === "permission_grant") {
      return subject.toolName
        ? `Grant permissions to ${subject.toolName}`
        : "Grant additional permissions";
    }
    return "Review the plan before the agent continues";
  }
  if ("title" in payload) return payload.title;
  return "Waiting for your input";
}

function pickKind(
  kinds: ReadonlySet<PushNotificationKind>,
): PushNotificationKind | null {
  for (const kind of PUSH_KIND_PRIORITY) {
    if (kinds.has(kind)) return kind;
  }
  return null;
}

function enabledChannels(config: DeliverySettings): DeliveryChannel[] {
  return deliveryChannelSchema.options.filter(
    (channel) => config[`${channel}Enabled`],
  );
}

function isLive(thread: ThreadResponse): boolean {
  return (
    thread.deletedAt === null &&
    thread.archivedAt === null &&
    thread.visibility === "visible"
  );
}

function needsAttention(thread: ThreadResponse, eventAt: number): boolean {
  const lastReadAt = thread.lastReadAt ?? 0;
  return (
    isLive(thread) &&
    (lastReadAt < thread.latestAttentionAt || lastReadAt < eventAt)
  );
}

function describeCaller(caller: ExperimentalPluginRpcCaller): string {
  return caller.kind === "plugin" ? `plugin ${caller.pluginId}` : "a client";
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

function splitBatchByExperience(
  batch: readonly Delivery[],
  errors: readonly z.infer<typeof expoPushErrorSchema>[],
): { subBatches: Delivery[][]; experienceIds: Map<string, string> } {
  const experienceIds = new Map<string, string>();
  for (const error of errors) {
    if (error.code !== EXPO_TOO_MANY_EXPERIENCE_IDS_CODE) continue;
    for (const [experienceId, tokens] of Object.entries(error.details ?? {})) {
      for (const token of tokens) experienceIds.set(token, experienceId);
    }
  }
  const grouped = new Map<string, Delivery[]>();
  const unassigned: Delivery[] = [];
  for (const delivery of batch) {
    const experienceId = experienceIds.get(delivery.subscription.expoPushToken);
    if (experienceId === undefined) {
      unassigned.push(delivery);
      continue;
    }
    const group = grouped.get(experienceId);
    if (group) {
      group.push(delivery);
    } else {
      grouped.set(experienceId, [delivery]);
    }
  }
  const subBatches = [...grouped.values()];
  if (unassigned.length > 0 && subBatches.length > 0) {
    subBatches.push(unassigned);
  }
  if (subBatches.length > 1) {
    return { subBatches, experienceIds };
  }
  return {
    subBatches: batch.map((delivery) => [delivery]),
    experienceIds,
  };
}

export function createPushSender(args: CreatePushSenderArgs): PushSender {
  const {
    bb,
    subscriptions,
    coalesceMs = DEFAULT_COALESCE_MS,
    handoffMs = DEFAULT_HANDOFF_MS,
    receiptMs = DEFAULT_RECEIPT_MS,
    now = Date.now,
  } = args;
  const fetchImpl = args.fetch ?? undiciFetch;
  const pending = new Map<string, PendingThreadPush>();
  const generations = new Map<string, number>();
  const holds = new Map<string, ReturnType<typeof setTimeout>>();
  const receipts = new Map<string, (received: boolean) => void>();
  const experienceIdsByToken = new Map<string, string>();
  let nextGeneration = 0;
  const inFlight = new Set<Promise<void>>();
  let dispatcher: EnvHttpProxyAgent | null = null;
  let lastNetworkWarningAt = Number.NEGATIVE_INFINITY;
  let lastOutcome: LastSendOutcome = { status: "never" };
  let running = false;

  async function setLastOutcome(outcome: LastSendOutcome): Promise<void> {
    lastOutcome = outcome;
    await bb.storage.kv.set(LAST_OUTCOME_KEY, outcome);
  }

  function track(work: Promise<void>, description: string): void {
    const tracked = work.catch((error: unknown) => {
      bb.log.error(
        `${description} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    inFlight.add(tracked);
    void tracked.finally(() => inFlight.delete(tracked));
  }

  function cancel(threadId: string): void {
    const entry = pending.get(threadId);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(threadId);
  }

  function schedule(
    threadId: string,
    kind: PushNotificationKind,
    body: string,
  ): void {
    if (!running) return;
    release(threadId);
    const eventAt = now();
    const existing = pending.get(threadId);
    if (existing) {
      existing.kinds.add(kind);
      existing.bodies.set(kind, body);
      existing.eventAt = Math.max(existing.eventAt, eventAt);
      return;
    }
    const timer = setTimeout(() => {
      const entry = pending.get(threadId);
      pending.delete(threadId);
      if (!entry || !running) return;
      track(
        flushThread(threadId, entry),
        `Push notification flush for thread ${threadId}`,
      );
    }, coalesceMs);
    timer.unref?.();
    pending.set(threadId, {
      bodies: new Map([[kind, body]]),
      eventAt,
      kinds: new Set([kind]),
      timer,
    });
  }

  async function resolvePush(
    thread: ThreadResponse,
    entry: PendingThreadPush,
    allowedKinds: ReadonlySet<PushNotificationKind>,
  ): Promise<{ kind: PushNotificationKind; body: string } | null> {
    const kinds = new Set(
      [...entry.kinds].filter((kind) => allowedKinds.has(kind)),
    );
    if (kinds.size === 0) return null;
    let interaction: PendingInteraction | null = null;
    if (kinds.has("pending-interaction")) {
      const interactions = await args.threads
        .byId(thread.id)
        .interactions.list();
      interaction =
        interactions.find((candidate) => candidate.status === "pending") ??
        null;
      if (!interaction) kinds.delete("pending-interaction");
    }
    if (kinds.has("turn-finished") && thread.status !== "idle") {
      kinds.delete("turn-finished");
    }
    if (kinds.has("thread-error") && thread.status !== "error") {
      kinds.delete("thread-error");
    }
    const kind = pickKind(kinds);
    if (kind === null) return null;
    if (kind === "pending-interaction") {
      return {
        kind,
        body: interaction ? describePendingInteraction(interaction) : "",
      };
    }
    return { kind, body: entry.bodies.get(kind) ?? "" };
  }

  async function referencedThreadTitle(
    threadId: string,
  ): Promise<string | null> {
    try {
      return threadDisplayTitle(await args.threads.byId(threadId).get());
    } catch {
      return null;
    }
  }

  async function flushThread(
    threadId: string,
    entry: PendingThreadPush,
  ): Promise<void> {
    let thread: ThreadResponse;
    try {
      thread = await args.threads.byId(threadId).get();
    } catch {
      return;
    }
    if (!needsAttention(thread, entry.eventAt)) return;
    const level = await args.getNotificationLevel(thread);
    const resolved = await resolvePush(
      thread,
      entry,
      NOTIFICATION_KINDS_BY_LEVEL[level],
    );
    if (resolved === null) return;
    const preview = await notificationPreviewText(
      resolved.body,
      referencedThreadTitle,
    );
    await route(
      thread.id,
      {
        ...prepare({
          title: threadDisplayTitle(thread),
          body: preview || FALLBACK_BODIES[resolved.kind],
          kind: resolved.kind,
          thread,
        }),
        kind: resolved.kind,
      },
      entry.eventAt,
    );
  }

  function prepare(notification: OutgoingNotification): PreparedNotification {
    return {
      message: {
        id: randomUUID(),
        title: truncate(notification.title, NOTIFICATION_TITLE_MAX_LENGTH),
        body: truncate(notification.body, NOTIFICATION_BODY_MAX_LENGTH),
        threadId: notification.thread?.id ?? null,
      },
      kind: notification.kind,
      thread: notification.thread,
    };
  }

  function release(threadId: string): void {
    generations.delete(threadId);
    clearTimeout(holds.get(threadId));
    holds.delete(threadId);
  }

  function isCurrent(threadId: string, generation: number): boolean {
    return running && generations.get(threadId) === generation;
  }

  function finish(threadId: string, generation: number): void {
    if (generations.get(threadId) === generation) generations.delete(threadId);
  }

  function waitForReceipt(id: string): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => settleReceipt(false), receiptMs);
      timer.unref?.();
      function settleReceipt(received: boolean): void {
        clearTimeout(timer);
        receipts.delete(id);
        resolve(received);
      }
      receipts.set(id, settleReceipt);
    });
  }

  async function route(
    threadId: string,
    notification: ThreadNotification,
    eventAt: number,
  ): Promise<void> {
    release(threadId);
    const generation = ++nextGeneration;
    generations.set(threadId, generation);
    const config = await args.getDeliverySettings();
    if (!isCurrent(threadId, generation)) return;
    const enabled = enabledChannels(config);
    const active = new Set(
      config.activeDeviceFirst ? args.presence.activeChannels() : [],
    );
    const first = enabled.filter((channel) => active.has(channel));
    const rest = enabled.filter((channel) => !active.has(channel));
    if (first.length === 0 || rest.length === 0) {
      finish(threadId, generation);
      await deliver(notification, enabled);
      return;
    }
    const startedAt = now();
    const receipt = first.some((channel) => channel !== "mobile")
      ? waitForReceipt(notification.message.id)
      : null;
    const delivered = await deliver(notification, first);
    const reached =
      delivered.includes("mobile") || (receipt !== null && (await receipt));
    if (!isCurrent(threadId, generation)) return;
    if (!reached) {
      await sendHeld(threadId, generation, notification, eventAt, rest);
      return;
    }
    const timer = setTimeout(
      () => {
        holds.delete(threadId);
        track(
          sendHeld(threadId, generation, notification, eventAt, rest),
          `Push notification handoff for thread ${threadId}`,
        );
      },
      Math.max(0, handoffMs - (now() - startedAt)),
    );
    timer.unref?.();
    holds.set(threadId, timer);
  }

  async function unreadSince(
    threadId: string,
    eventAt: number,
  ): Promise<ThreadResponse | null> {
    const thread = await args.threads
      .byId(threadId)
      .get()
      .catch(() => null);
    return thread !== null &&
      isLive(thread) &&
      (thread.lastReadAt ?? 0) < eventAt
      ? thread
      : null;
  }

  async function sendHeld(
    threadId: string,
    generation: number,
    notification: ThreadNotification,
    eventAt: number,
    channels: readonly DeliveryChannel[],
  ): Promise<void> {
    const thread = await unreadSince(threadId, eventAt);
    if (!isCurrent(threadId, generation)) return;
    if (thread === null) {
      finish(threadId, generation);
      return;
    }
    const [config, level] = await Promise.all([
      args.getDeliverySettings(),
      args.getNotificationLevel(thread),
    ]);
    if (!isCurrent(threadId, generation)) return;
    finish(threadId, generation);
    if (!NOTIFICATION_KINDS_BY_LEVEL[level].has(notification.kind)) return;
    const enabled = enabledChannels(config);
    await deliver(
      notification,
      channels.filter((channel) => enabled.includes(channel)),
    );
    if (running && (await unreadSince(threadId, eventAt)) === null) {
      await dismissThread(threadId);
    }
  }

  function batchesFor(deliveries: readonly Delivery[]): Delivery[][] {
    const groups = new Map<string, Delivery[]>();
    for (const delivery of deliveries) {
      const key =
        experienceIdsByToken.get(delivery.subscription.expoPushToken) ?? "";
      const group = groups.get(key);
      if (group) {
        group.push(delivery);
      } else {
        groups.set(key, [delivery]);
      }
    }
    const batches: Delivery[][] = [];
    for (const group of groups.values()) {
      batches.push(...chunks(group, EXPO_PUSH_BATCH_SIZE));
    }
    return batches;
  }

  async function deliver(
    notification: PreparedNotification,
    deliveryChannels: readonly DeliveryChannel[],
  ): Promise<DeliveryChannel[]> {
    const { title, body } = notification.message;
    const channels = deliveryChannels.filter(
      (channel): channel is ClientNotification["channels"][number] =>
        channel !== "mobile",
    );
    if (channels.length > 0) {
      await args.realtime.publish(notificationChannel, {
        ...notification.message,
        channels,
      } satisfies ClientNotification);
    }
    const rows = deliveryChannels.includes("mobile")
      ? await subscriptions.list()
      : [];
    if (
      notification.thread !== null &&
      (channels.length > 0 || rows.length > 0)
    ) {
      await bb.storage.kv.set(
        `${DELIVERED_THREAD_KEY_PREFIX}${notification.thread.id}`,
        true,
      );
    }
    if (rows.length === 0) return channels;
    const serverUrl = bb.server.experimental_appUrl;
    const data = {
      kind: notification.kind,
      ...(notification.thread === null
        ? {}
        : {
            projectId: notification.thread.projectId,
            threadId: notification.thread.id,
          }),
      ...(serverUrl === null ? {} : { serverUrl }),
    };
    const deliveries: Delivery[] = rows.map((subscription) => ({
      subscription,
      message: {
        to: subscription.expoPushToken,
        title,
        body,
        data: { ...data, subscriptionId: subscription.id },
        sound: "default",
        channelId: "threads",
        priority: "high",
      },
    }));
    let sentCount = 0;
    let failure: string | null = null;
    for (const batch of batchesFor(deliveries)) {
      const result = await sendBatch(batch);
      sentCount += result.sentCount;
      failure ??= result.failure;
    }
    await setLastOutcome(
      failure === null
        ? { status: "sent", at: now(), sentCount }
        : { status: "failed", at: now(), reason: failure },
    );
    return sentCount > 0 ? [...channels, "mobile"] : channels;
  }

  async function dismissThread(threadId: string): Promise<void> {
    const key = `${DELIVERED_THREAD_KEY_PREFIX}${threadId}`;
    if ((await bb.storage.kv.get<unknown>(key)) === undefined) return;
    await bb.storage.kv.delete(key);
    await args.realtime.publish(dismissal, {
      threadId,
    } satisfies ClientNotificationDismissal);
    const rows = await subscriptions.list();
    const serverUrl = bb.server.experimental_appUrl;
    const deliveries: Delivery[] = rows.map((subscription) => ({
      subscription,
      message: {
        to: subscription.expoPushToken,
        data: {
          kind: DISMISS_NOTIFICATION_KIND,
          threadId,
          subscriptionId: subscription.id,
          ...(serverUrl === null ? {} : { serverUrl }),
        },
        _contentAvailable: true,
        priority: "normal",
      },
    }));
    for (const batch of batchesFor(deliveries)) {
      await sendBatch(batch);
    }
  }

  async function send(
    input: SendNotificationInput,
    caller: ExperimentalPluginRpcCaller,
  ): Promise<DeliveryChannel[]> {
    if (!running) {
      throw new SendNotificationError(
        "sender_stopped",
        "Push notifications are not running",
      );
    }
    let thread: OutgoingNotification["thread"] = null;
    if (input.threadId !== undefined) {
      const threadId = input.threadId;
      const found = await args.threads
        .byId(threadId)
        .get()
        .catch(() => null);
      if (found === null || found.deletedAt !== null) {
        throw new SendNotificationError(
          "thread_not_found",
          `Thread not found: ${threadId}`,
        );
      }
      thread = { id: found.id, projectId: found.projectId };
    }
    const delivery = args.getDeliverySettings().then((config) =>
      deliver(
        prepare({
          title: input.title,
          body: input.body,
          kind: SENT_NOTIFICATION_KIND,
          thread,
        }),
        enabledChannels(config),
      ),
    );
    const tracked = delivery.then(
      () => undefined,
      () => undefined,
    );
    inFlight.add(tracked);
    void tracked.finally(() => inFlight.delete(tracked));
    const channels = await delivery;
    bb.log.info(
      `Sent a notification from ${describeCaller(caller)} to ${channels.length === 0 ? "no channel" : channels.join(", ")}`,
    );
    return channels;
  }

  function warnNetworkFailure(message: string): void {
    const warningAt = now();
    if (warningAt - lastNetworkWarningAt < NETWORK_WARNING_INTERVAL_MS) return;
    lastNetworkWarningAt = warningAt;
    bb.log.warn(message);
  }

  async function sendBatch(batch: readonly Delivery[]): Promise<BatchResult> {
    const activeDispatcher = dispatcher;
    if (activeDispatcher === null) {
      return { sentCount: 0, failure: "sender is stopped" };
    }
    let responseText: string;
    let status: number;
    try {
      const response = await fetchImpl(await args.getExpoPushUrl(), {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify(batch.map((delivery) => delivery.message)),
        dispatcher: activeDispatcher,
      });
      status = response.status;
      responseText = await response.text();
    } catch {
      warnNetworkFailure(
        `Expo push request failed for subscription rows ${batch.map((delivery) => delivery.subscription.id).join(", ")}`,
      );
      return { sentCount: 0, failure: "network request failed" };
    }
    const parsed = expoPushResponseSchema.safeParse(
      (() => {
        try {
          return JSON.parse(responseText) as unknown;
        } catch {
          return null;
        }
      })(),
    );
    if (!parsed.success) {
      bb.log.warn(
        `Expo push response was not understood for ${batch.length} subscription rows with status ${status}`,
      );
      return { sentCount: 0, failure: "relay returned an invalid response" };
    }
    if (parsed.data.errors && parsed.data.errors.length > 0) {
      if (
        batch.length > 1 &&
        parsed.data.errors.some(
          (error) => error.code === EXPO_TOO_MANY_EXPERIENCE_IDS_CODE,
        )
      ) {
        const { subBatches, experienceIds } = splitBatchByExperience(
          batch,
          parsed.data.errors,
        );
        for (const [token, experienceId] of experienceIds) {
          experienceIdsByToken.set(token, experienceId);
        }
        let sentCount = 0;
        let failure: string | null = null;
        for (const subBatch of subBatches) {
          const result = await sendBatch(subBatch);
          sentCount += result.sentCount;
          failure ??= result.failure;
        }
        return { sentCount, failure };
      }
      const codes = parsed.data.errors.map((error) => error.code ?? "unknown");
      bb.log.warn(
        `Expo push request was rejected with codes ${codes.join(", ")}`,
      );
      return { sentCount: 0, failure: "relay rejected the request" };
    }
    if (parsed.data.data === undefined) {
      bb.log.warn(
        `Expo push response returned no tickets with status ${status}`,
      );
      return { sentCount: 0, failure: "relay returned no tickets" };
    }
    let sentCount = 0;
    let ticketFailure = false;
    const sentAt = now();
    for (const [index, ticket] of parsed.data.data.entries()) {
      const delivery = batch[index];
      if (!delivery) continue;
      if (ticket.status === "ok") {
        sentCount += 1;
        if (ticket.id !== undefined) {
          await bb.storage.kv.set(`${EXPO_RECEIPT_KEY_PREFIX}${ticket.id}`, {
            subscriptionId: delivery.subscription.id,
            sentAt,
          });
        }
        continue;
      }
      const errorCode = ticket.details?.error ?? "unknown";
      if (errorCode === "DeviceNotRegistered") {
        experienceIdsByToken.delete(delivery.subscription.expoPushToken);
        await subscriptions.remove(delivery.subscription.id);
        bb.log.info(
          `Removed push subscription row ${delivery.subscription.id}: device is not registered`,
        );
        continue;
      }
      ticketFailure = true;
      bb.log.warn(
        `Expo push ticket reported ${errorCode} for subscription row ${delivery.subscription.id}`,
      );
    }
    return {
      sentCount,
      failure: ticketFailure ? "relay rejected one or more tickets" : null,
    };
  }

  async function dueExpoReceipts(): Promise<PendingExpoReceipt[]> {
    const checkedAt = now();
    const due: PendingExpoReceipt[] = [];
    for (const key of await bb.storage.kv.list(EXPO_RECEIPT_KEY_PREFIX)) {
      const parsed = pendingExpoReceiptSchema.safeParse(
        await bb.storage.kv.get<unknown>(key),
      );
      if (
        !parsed.success ||
        checkedAt - parsed.data.sentAt >= EXPO_RECEIPT_RETENTION_MS
      ) {
        await bb.storage.kv.delete(key);
        continue;
      }
      if (checkedAt - parsed.data.sentAt < EXPO_RECEIPT_DELAY_MS) continue;
      due.push({
        ticketId: key.slice(EXPO_RECEIPT_KEY_PREFIX.length),
        subscriptionId: parsed.data.subscriptionId,
      });
    }
    return due;
  }

  async function sweepExpoReceipts(signal: AbortSignal): Promise<void> {
    if (!running) return;
    const due = await dueExpoReceipts();
    if (due.length === 0) return;
    const receiptsUrl = new URL(
      "getReceipts",
      await args.getExpoPushUrl(),
    ).toString();
    for (const batch of chunks(due, EXPO_RECEIPT_BATCH_SIZE)) {
      if (signal.aborted) return;
      const activeDispatcher = running ? dispatcher : null;
      if (activeDispatcher === null) return;
      let responseText: string;
      try {
        const response = await fetchImpl(receiptsUrl, {
          signal,
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            ids: batch.map((pending) => pending.ticketId),
          }),
          dispatcher: activeDispatcher,
        });
        responseText = await response.text();
      } catch {
        if (signal.aborted) return;
        warnNetworkFailure(
          `Expo push receipt request failed for ${due.length} tickets`,
        );
        return;
      }
      const parsed = expoPushReceiptResponseSchema.safeParse(
        (() => {
          try {
            return JSON.parse(responseText) as unknown;
          } catch {
            return null;
          }
        })(),
      );
      if (!parsed.success) {
        bb.log.warn(
          `Expo push receipt response was not understood for ${batch.length} tickets`,
        );
        continue;
      }
      for (const pending of batch) {
        if (signal.aborted) return;
        const receipt = parsed.data.data[pending.ticketId];
        if (receipt === undefined) continue;
        if (receipt.status === "error") {
          const errorCode = receipt.details?.error ?? "unknown";
          if (errorCode === "DeviceNotRegistered") {
            const subscription = (await subscriptions.list()).find(
              (row) => row.id === pending.subscriptionId,
            );
            if (subscription !== undefined) {
              experienceIdsByToken.delete(subscription.expoPushToken);
              await subscriptions.remove(subscription.id);
              bb.log.info(
                `Removed push subscription row ${subscription.id}: device is not registered`,
              );
            }
          } else {
            bb.log.warn(
              `Expo push receipt reported ${errorCode} for subscription row ${pending.subscriptionId}`,
            );
          }
        }
        await bb.storage.kv.delete(
          `${EXPO_RECEIPT_KEY_PREFIX}${pending.ticketId}`,
        );
      }
    }
  }

  async function settle(): Promise<void> {
    while (inFlight.size > 0) {
      await Promise.allSettled([...inFlight]);
    }
  }

  return {
    checkExpoReceipts(signal) {
      const check = sweepExpoReceipts(signal);
      const tracked = check.then(
        () => undefined,
        () => undefined,
      );
      inFlight.add(tracked);
      void tracked.finally(() => inFlight.delete(tracked));
      return check;
    },
    getLastOutcome: () => lastOutcome,
    onInteractionPending(payload) {
      schedule(
        payload.thread.id,
        "pending-interaction",
        describePendingInteraction(payload.interaction),
      );
    },
    onThreadFailed({ thread, error }) {
      schedule(thread.id, "thread-error", firstLine(error ?? ""));
    },
    onThreadIdle({ thread, lastAssistantText }) {
      if (thread.visibility !== "visible") return;
      schedule(thread.id, "turn-finished", lastAssistantText ?? "");
    },
    onThreadRead({ thread }) {
      if (!running) return;
      release(thread.id);
      track(
        dismissThread(thread.id),
        `Push notification dismissal for thread ${thread.id}`,
      );
    },
    receive(id) {
      receipts.get(id)?.(true);
    },
    send,
    settle,
    async start() {
      if (running) return;
      const stored = lastSendOutcomeSchema.safeParse(
        await bb.storage.kv.get<unknown>(LAST_OUTCOME_KEY),
      );
      if (stored.success) lastOutcome = stored.data;
      dispatcher = new EnvHttpProxyAgent();
      running = true;
    },
    async stop() {
      if (!running) return;
      running = false;
      for (const threadId of [...pending.keys()]) cancel(threadId);
      for (const threadId of [...generations.keys()]) release(threadId);
      for (const settleReceipt of [...receipts.values()]) settleReceipt(false);
      await settle();
      const activeDispatcher = dispatcher;
      dispatcher = null;
      await activeDispatcher?.close();
    },
  };
}
