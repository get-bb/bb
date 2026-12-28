import { randomUUID } from "node:crypto";
import {
  Background,
  Cli,
  People,
  Server,
  Storage,
  Threads,
  type Person,
} from "@get-bb/plugin";
import {
  CliError,
  cliCommand,
  defineCli,
  definePlugin,
  type ServerContext,
  type SettingDescriptors,
} from "@get-bb/plugin/server";
import { ThreadWrites } from "@get-bb/plugin/tables";
import { z } from "zod";
import {
  addPushSubscriptionInputSchema,
  Notifications,
  clientChannelSchema,
  DEFAULT_EXPO_PUSH_URL,
  DEVICE_LABEL_MAX_LENGTH,
  EXPO_PUSH_TOKEN_MAX_LENGTH,
  NOTIFICATION_BODY_MAX_LENGTH,
  NOTIFICATION_TITLE_MAX_LENGTH,
  Outbound,
  sendNotificationInputSchema,
  threadLevelTag,
  type ClientNotification,
  type DeliveryChannel,
  type PushSubscriptionSummary,
} from "./contract.js";
import {
  createNotificationPreferences,
  describeNotificationSource,
  memberLevels,
  ownerLevels,
  NOTIFICATION_LEVEL_LABELS,
  notificationLevelSchema,
  ownNotificationLevelSchema,
  type ThreadNotifications,
} from "./preferences.js";
import {
  createPushSender,
  SendNotificationError,
  type CreatePushSenderArgs,
  type LastSendOutcome,
} from "./sender.js";
import { createFollowers } from "./followers.js";
import { createPresence } from "./presence.js";
import { storageOf } from "./scoped.js";
import { createPushSubscriptionStore } from "./subscriptions.js";

interface PushNotificationsPluginOptions {
  coalesceMs?: number;
  createId?: () => string;
  fetch?: CreatePushSenderArgs["fetch"];
  handoffMs?: number;
  now?: () => number;
  receiptMs?: number;
}

interface StatusView {
  enabled: true;
  subscriptionCount: number;
  mobileEnabled: boolean;
  webEnabled: boolean;
  desktopEnabled: boolean;
  activeDeviceFirst: boolean;
  activeChannels: DeliveryChannel[];
  defaultLevel: string;
  childLevel: string;
  relayUrl: string;
  lastSendOutcome: LastSendOutcome;
}

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

function formatSubscriptions(
  subscriptions: readonly PushSubscriptionSummary[],
): string {
  if (subscriptions.length === 0) return "No push devices registered";
  return [
    "ID\tDevice\tPlatform\tLast seen\tToken suffix",
    ...subscriptions.map((subscription) =>
      [
        subscription.id,
        subscription.deviceLabel,
        subscription.platform,
        new Date(subscription.lastSeenAt).toISOString(),
        subscription.tokenSuffix,
      ].join("\t"),
    ),
  ].join("\n");
}

function formatLastOutcome(outcome: LastSendOutcome): string {
  if (outcome.status === "never") return "Never";
  if (outcome.status === "sent") {
    return `Sent ${outcome.sentCount} at ${new Date(outcome.at).toISOString()}`;
  }
  return `Failed at ${new Date(outcome.at).toISOString()}: ${outcome.reason}`;
}

function formatStatus(status: StatusView): string {
  return [
    `Enabled: ${status.enabled}`,
    `Mobile: ${status.mobileEnabled}`,
    `Web: ${status.webEnabled}`,
    `Desktop: ${status.desktopEnabled}`,
    `Active device first: ${status.activeDeviceFirst}`,
    `In use now: ${status.activeChannels.length === 0 ? "none" : status.activeChannels.join(", ")}`,
    `Default level: ${status.defaultLevel}`,
    `Child thread level: ${status.childLevel}`,
    `Subscriptions: ${status.subscriptionCount}`,
    `Relay URL: ${status.relayUrl}`,
    `Last send: ${formatLastOutcome(status.lastSendOutcome)}`,
  ].join("\n");
}

function formatThreadNotifications(
  threadId: string,
  row: ThreadNotifications,
): string {
  return `Notifications for ${threadId}: ${row.effective} (${describeNotificationSource(row)})`;
}

function formatSent(channels: readonly DeliveryChannel[]): string {
  return `Sent to ${channels.join(", ")}`;
}

export const provides = [Notifications, Outbound] as const;
export const inject = [
  Background,
  Cli,
  People,
  Server,
  Storage,
  Threads,
  ThreadWrites,
] as const;
export const settings = {
  mobileEnabled: {
    type: "boolean",
    live: true,
    label: "Mobile notifications",
    description: "Send push messages to your registered phones and tablets.",
    default: true,
  },
  webEnabled: {
    type: "boolean",
    live: true,
    label: "Web notifications",
    description:
      "Show system notifications while bb is open in a browser. Each browser needs notification permission.",
    default: true,
  },
  desktopEnabled: {
    type: "boolean",
    live: true,
    label: "Desktop notifications",
    description:
      "Show system notifications while the bb desktop app is running.",
    default: true,
  },
  activeDeviceFirst: {
    type: "boolean",
    live: true,
    label: "Notify the device you're using first",
    description:
      "While you're using bb on a phone, browser, or the desktop app, that kind of device is notified right away and the others 90 seconds later, only if the thread is still unread.",
    default: false,
  },
  defaultLevel: {
    type: "select",
    live: true,
    label: "Default notifications",
    description:
      "For threads you haven't set. Needs input only skips finished turns.",
    options: [...notificationLevelSchema.options],
    optionLabels: {
      all: NOTIFICATION_LEVEL_LABELS.all,
      "input-only": NOTIFICATION_LEVEL_LABELS["input-only"],
      muted: NOTIFICATION_LEVEL_LABELS.muted,
    },
    default: "all",
    schema: notificationLevelSchema,
  },
  childLevel: {
    type: "select",
    live: true,
    label: "Child thread notifications",
    description:
      "For child threads you haven't set. A thread's level also limits its child threads.",
    options: [...ownNotificationLevelSchema.options],
    optionLabels: {
      inherit: NOTIFICATION_LEVEL_LABELS.inherit,
      all: NOTIFICATION_LEVEL_LABELS.all,
      "input-only": NOTIFICATION_LEVEL_LABELS["input-only"],
      muted: NOTIFICATION_LEVEL_LABELS.muted,
    },
    default: "input-only",
    schema: ownNotificationLevelSchema,
  },
  expoPushUrl: {
    type: "string",
    live: true,
    label: "Expo push relay URL",
    description: "The Expo push relay endpoint used for mobile delivery.",
    default: DEFAULT_EXPO_PUSH_URL,
    schema: z.string().url(),
  },
} satisfies SettingDescriptors;

export function createPushNotificationsApply(
  options: PushNotificationsPluginOptions = {},
) {
  return async function pushNotificationsPlugin(
    ctx: ServerContext<
      typeof inject,
      typeof provides,
      readonly [],
      typeof settings
    >,
  ): Promise<void> {
    function createPushesFor(person: Person) {
      const storage = person.isOwner
        ? ctx.storage
        : storageOf(ctx.storage, person.id);
      // The owner's pushes are the plugin's own work, as they always were.
      const as = <T>(run: () => Promise<T>): Promise<T> =>
        person.isOwner ? run() : ctx.people.actAs(person.id, run);
      const { interactions, relationships } = ctx.threads;
      const preferences = createNotificationPreferences({
        levels: person.isOwner
          ? ownerLevels(ctx.threads)
          : memberLevels(storage),
        relationships: {
          ancestors: ({ threadIds }: { threadIds: readonly string[] }) =>
            as(() => relationships.ancestors({ threadIds })),
          descendants: (threadId: string) =>
            as(() => relationships.descendants(threadId)),
        },
        getDefaults: async () => {
          const { defaultLevel, childLevel } = ctx.settings;
          return {
            defaultLevel: notificationLevelSchema.parse(defaultLevel),
            childLevel: ownNotificationLevelSchema.parse(childLevel),
          };
        },
        publish: (threadIds) =>
          delivery.refreshTags(threadIds.map(threadLevelTag)),
      });
      const presence = createPresence(options.now);
      const subscriptions = createPushSubscriptionStore(storage, ctx.log, {
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.createId === undefined
          ? {}
          : { createId: options.createId }),
      });
      const sender = createPushSender({
        notify: (message) => as(() => delivery.emit("received", message)),
        dismiss: (message) => as(() => delivery.emit("dismissed", message)),
        storage,
        logger: ctx.log,
        server: ctx.server,
        threads: {
          get: (input) => as(() => ctx.threads.get(input)),
          interactions: {
            list: (input) => as(() => interactions.list(input)),
          },
        },
        subscriptions,
        getDeliverySettings: async () => ({ ...ctx.settings }),
        presence,
        getExpoPushUrl: async () => ctx.settings.expoPushUrl,
        getNotificationLevel: (thread) => preferences.effectiveLevel(thread),
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        ...(options.coalesceMs === undefined
          ? {}
          : { coalesceMs: options.coalesceMs }),
        ...(options.handoffMs === undefined
          ? {}
          : { handoffMs: options.handoffMs }),
        ...(options.receiptMs === undefined
          ? {}
          : { receiptMs: options.receiptMs }),
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      return { person, preferences, presence, sender, storage, subscriptions };
    }
    type Pushes = ReturnType<typeof createPushesFor>;

    const owner = (await ctx.people.list()).find(({ isOwner }) => isOwner);
    if (owner === undefined) throw new Error("This bb has no owner");
    const ownerPushes = createPushesFor(owner);
    const others = new Map<string, Pushes>();
    let running = false;

    /** Starts for who joined, and forgets everything of who left. */
    async function followPeople(): Promise<void> {
      const people = await ctx.people.list({ removed: true });
      const present = new Set(
        (await ctx.people.list()).map((person) => person.id),
      );
      for (const person of people) {
        if (person.isOwner) continue;
        const known = others.get(person.id);
        if (present.has(person.id)) {
          if (known !== undefined) continue;
          const pushes = createPushesFor(person);
          others.set(person.id, pushes);
          if (running) await pushes.sender.start();
        } else if (known !== undefined) {
          others.delete(person.id);
          await known.sender.stop();
          for (const key of await known.storage.kv.list())
            await known.storage.kv.delete(key);
        }
      }
    }
    let following = followPeople();
    await following;

    const everyone = () => [ownerPushes, ...others.values()];
    const followers = createFollowers({
      kv: ctx.storage.kv,
      relationships: ctx.threads.relationships,
      owner: () => owner,
      alone: () => others.size === 0,
      onError: (error) =>
        ctx.log.warn(`could not save who wrote in a thread: ${String(error)}`),
    });

    /** The devices, levels and senders of whoever makes this call. */
    async function mine(): Promise<Pushes> {
      const me = await ctx.people.me();
      if (me === null || me.isOwner) return ownerPushes;
      await following;
      const pushes = others.get(me.id);
      if (pushes === undefined) throw new Error("This person isn't here");
      return pushes;
    }

    /** Runs for each person that a thread is for. */
    function tell(threadId: string, run: (pushes: Pushes) => void): void {
      if (others.size === 0) return run(ownerPushes);
      for (const pushes of everyone())
        void (async () => {
          const { person, preferences } = pushes;
          if (
            (await followers.follows(person, threadId)) ||
            (await preferences.get(threadId)).own !== "inherit"
          )
            run(pushes);
        })().catch((error: unknown) => {
          // Somebody who can't see the thread isn't told about it.
          if (pushes === ownerPushes)
            ctx.log.warn(
              `could not tell about thread ${threadId}: ${String(error)}`,
            );
        });
    }

    async function status(): Promise<StatusView> {
      const { presence, sender, subscriptions } = await mine();
      const [
        {
          expoPushUrl,
          mobileEnabled,
          webEnabled,
          desktopEnabled,
          activeDeviceFirst,
          defaultLevel,
          childLevel,
        },
        rows,
      ] = [ctx.settings, await subscriptions.list()];
      return {
        enabled: true,
        subscriptionCount: rows.length,
        mobileEnabled,
        webEnabled,
        desktopEnabled,
        activeDeviceFirst,
        activeChannels: presence.activeChannels(),
        defaultLevel,
        childLevel,
        relayUrl: expoPushUrl,
        lastSendOutcome: sender.getLastOutcome(),
      };
    }

    async function sendTest(channel: "web" | "desktop") {
      const config = ctx.settings;
      if (!(channel === "web" ? config.webEnabled : config.desktopEnabled)) {
        throw new Error(`${channel} notifications are disabled`);
      }
      await delivery.emit("received", {
        id: randomUUID(),
        title: "bb notifications are working",
        body: "You’ll be notified when a thread needs your attention.",
        threadId: null,
        channels: [channel],
      } satisfies ClientNotification);
      return { ok: true as const };
    }

    ctx.provide(Outbound, {
      async send(input, call) {
        return {
          ok: true as const,
          channels: await (await mine()).sender.send(input, call.plugin),
        };
      },
    });
    const delivery = ctx.provide(Notifications, {
      test: ({ channel }) => sendTest(channel),
      acknowledge: async ({ id }) => {
        (await mine()).sender.receive(id);
        return { ok: true as const };
      },
      touch: async ({ channel }) => {
        (await mine()).presence.touch(channel);
        return { ok: true as const };
      },
      devices: async () => ({
        subscriptions: await (await mine()).subscriptions.listSummaries(),
      }),
      addDevice: async (input) => (await mine()).subscriptions.add(input),
      removeDevice: async ({ id }) => {
        if (!(await (await mine()).subscriptions.remove(id))) {
          throw new Error(`Push subscription not found: ${id}`);
        }
        return { ok: true as const };
      },
      levels: async ({ keys }) => {
        const rows = await (await mine()).preferences.list(keys);
        return Object.fromEntries(
          keys.map((key) => [
            key,
            rows[key] ?? { own: "inherit" as const, ancestorCap: null },
          ]),
        );
      },
      listLevels: async ({ threadIds }) => ({
        threads: await (await mine()).preferences.list(threadIds),
      }),
      setLevel: async ({ threadId, level }) =>
        (await mine()).preferences.set(threadId, level),
    });

    ctx.cli.register(
      defineCli({
        name: "push-notifications",
        access: "everyone",
        summary: "Manage mobile, web, and desktop notifications",
        description:
          "Mobile devices receive Expo push messages; web and desktop clients receive system notifications while they are open.",
        commands: {
          test: cliCommand({
            summary:
              "Send a test to connected web or desktop clients with permission",
            positionals: [
              {
                name: "channel",
                description: "Client type to notify: web or desktop",
                required: true,
              },
            ],
            options: { json: JSON_OPTION },
            async run(input) {
              const channel = clientChannelSchema.safeParse(
                input.positionals.channel,
              );
              if (!channel.success) {
                throw new CliError("Use web or desktop", {
                  code: "invalid_channel",
                  hint: "Mobile devices are tested from the phone itself; this command only reaches web and desktop clients.",
                });
              }
              try {
                await sendTest(channel.data);
              } catch (error) {
                throw new CliError(
                  error instanceof Error ? error.message : String(error),
                  {
                    code: "channel_disabled",
                    hint: `Turn it on with \`bb plugin config push-notifications set ${channel.data}Enabled true\`.`,
                  },
                );
              }
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify({ ok: true, channel: channel.data })
                  : `Test sent to connected ${channel.data} clients with notification permission`,
              };
            },
          }),
          send: cliCommand({
            summary: "Send a notification to every enabled channel",
            description: `Uses the same delivery as thread notifications: connected web and desktop clients with permission, and every registered mobile device. The title is cut to ${NOTIFICATION_TITLE_MAX_LENGTH} characters and the body to ${NOTIFICATION_BODY_MAX_LENGTH}. With --thread, a click opens that thread; otherwise it opens bb.`,
            options: {
              title: {
                type: "string",
                required: true,
                placeholder: "text",
                description: "Notification title",
              },
              body: {
                type: "string",
                placeholder: "text",
                description: "Notification text under the title",
              },
              thread: {
                type: "string",
                placeholder: "thread-id",
                description: "Thread to open when the notification is clicked",
              },
              json: JSON_OPTION,
            },
            async run(input) {
              const parsed = sendNotificationInputSchema.safeParse({
                title: input.options.title,
                ...(input.options.body === undefined
                  ? {}
                  : { body: input.options.body }),
                ...(input.options.thread === undefined
                  ? {}
                  : { threadId: input.options.thread }),
              });
              if (!parsed.success) {
                throw new CliError(
                  parsed.error.issues
                    .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
                    .join("; "),
                  { code: "invalid_notification" },
                );
              }
              let channels: DeliveryChannel[];
              try {
                channels = await (await mine()).sender.send(parsed.data, "bb");
              } catch (error) {
                if (!(error instanceof SendNotificationError)) throw error;
                throw new CliError(
                  error.message,
                  error.code === "thread_not_found"
                    ? { code: error.code }
                    : {
                        code: error.code,
                        hint: "Check the push-sender service in `bb plugin list`.",
                      },
                );
              }
              if (channels.length === 0) {
                throw new CliError("No channel received the notification", {
                  code: "not_delivered",
                  hint: "Run `bb push-notifications status` to see which channels are on, how many devices are registered, and the last mobile send.",
                });
              }
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify({ ok: true, channels })
                  : formatSent(channels),
              };
            },
          }),
          list: cliCommand({
            summary: "List registered push devices",
            options: { json: JSON_OPTION },
            async run(input) {
              const rows = await (await mine()).subscriptions.listSummaries();
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify({ subscriptions: rows })
                  : formatSubscriptions(rows),
              };
            },
          }),
          add: cliCommand({
            summary: "Register or refresh an Expo push device",
            options: {
              token: {
                type: "string",
                required: true,
                placeholder: "expo-push-token",
                aliases: ["expo-token", "push-token", "expo-push-token"],
                description: `Expo push token the device reported, at most ${EXPO_PUSH_TOKEN_MAX_LENGTH} characters`,
              },
              platform: {
                type: "enum",
                required: true,
                values: ["ios", "android"],
                aliases: ["os"],
                description: "Device operating system",
              },
              label: {
                type: "string",
                required: true,
                placeholder: "device-label",
                aliases: ["device-label", "device", "name"],
                description: `Name shown for the device, at most ${DEVICE_LABEL_MAX_LENGTH} characters`,
              },
              json: JSON_OPTION,
            },
            async run(input) {
              const parsed = addPushSubscriptionInputSchema.safeParse({
                expoPushToken: input.options.token,
                platform: input.options.platform,
                deviceLabel: input.options.label,
              });
              if (!parsed.success) {
                throw new CliError(
                  parsed.error.issues.map((issue) => issue.message).join("; "),
                  { code: "invalid_device" },
                );
              }
              const result = await (await mine()).subscriptions.add(parsed.data);
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify(result)
                  : `${result.created ? "Registered" : "Refreshed"} push device ${result.id}`,
              };
            },
          }),
          remove: cliCommand({
            summary: "Remove a registered push device",
            positionals: [
              {
                name: "id",
                description:
                  "Subscription id, as `bb push-notifications list` prints it",
                required: true,
              },
            ],
            options: { json: JSON_OPTION },
            async run(input) {
              const id = input.positionals.id;
              if (!(await (await mine()).subscriptions.remove(id))) {
                throw new CliError(`Push subscription not found: ${id}`, {
                  code: "subscription_not_found",
                  hint: "Run `bb push-notifications list` for the registered ids.",
                });
              }
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify({ id, removed: true })
                  : `Removed push device ${id}`,
              };
            },
          }),
          thread: cliCommand({
            summary: "Show or set a thread's notification level",
            description:
              "Without --level, prints the resolved level and where it comes from. A thread uses its own level, else childLevel if it has a parent, else defaultLevel; every ancestor's own level caps it.",
            positionals: [
              {
                name: "thread",
                description: "Thread id",
                required: true,
              },
            ],
            options: {
              level: {
                type: "enum",
                values: ownNotificationLevelSchema.options,
                description:
                  "Set the thread's own level; inherit clears it so the parent or default applies",
              },
              json: JSON_OPTION,
            },
            async run(input) {
              const threadId = input.positionals.thread;
              let row: ThreadNotifications;
              try {
                const { preferences } = await mine();
                if (input.options.level !== undefined) {
                  await preferences.set(threadId, input.options.level);
                }
                row = await preferences.get(threadId);
              } catch (error) {
                throw new CliError(
                  error instanceof Error ? error.message : String(error),
                  { code: "thread_not_found" },
                );
              }
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify({ threadId, ...row })
                  : formatThreadNotifications(threadId, row),
              };
            },
          }),
          status: cliCommand({
            summary: "Show push delivery status",
            options: { json: JSON_OPTION },
            async run(input) {
              const view = await status();
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify(view)
                  : formatStatus(view),
              };
            },
          }),
        },
      }),
    );

    ctx.on("threads/interactionPending", (payload) => {
      tell(payload.thread.id, ({ sender }) =>
        sender.onInteractionPending(payload),
      );
    });
    ctx.on("threads/idle", (payload) => {
      tell(payload.thread.id, ({ sender }) => sender.onThreadIdle(payload));
    });
    ctx.on("threads/failed", (payload) => {
      tell(payload.thread.id, ({ sender }) => sender.onThreadFailed(payload));
    });
    ctx.on("threads/read", (payload) => {
      ownerPushes.sender.onThreadRead(payload);
    });
    ctx.on("threads/deleted", ({ thread }) => followers.forget(thread.id));
    ctx.on("thread-writes/messageSent", followers.wrote);
    ctx.on("people/changed", () => {
      following = following.then(followPeople);
      return following;
    });
    ctx.on("threads/parentChanged", ({ thread }) =>
      ownerPushes.preferences.publishSubtree(thread.id),
    );
    ctx.on("threads/unarchived", ({ thread }) =>
      ownerPushes.preferences.publishSubtree(thread.id),
    );
    ctx.background.schedule("expo-receipts", "*/5 * * * *", async (run) => {
      for (const { sender } of everyone())
        await sender.checkExpoReceipts(run.signal);
    });
    ctx.background.service("push-sender", async (run) => {
      run.effect(() => () => {
        running = false;
        return Promise.all(everyone().map(({ sender }) => sender.stop())).then(
          () => undefined,
        );
      });
      running = true;
      for (const { sender } of everyone()) await sender.start();
      await run.sleep();
    });
  };
}

export default definePlugin({
  inject,
  provides,
  settings,
  apply: createPushNotificationsApply(),
});
