import { defineService, remote, state } from "@get-bb/plugin-sdk/next";
import { z } from "zod";
import {
  ownNotificationLevelSchema,
  threadNotificationInputsSchema,
} from "./preferences.js";

export const DEFAULT_EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
export const EXPO_PUSH_TOKEN_MAX_LENGTH = 512;
export const DEVICE_LABEL_MAX_LENGTH = 120;

export const pushPlatformSchema = z.enum(["ios", "android"]);

export const pushSubscriptionSchema = z
  .object({
    id: z.string().min(1),
    expoPushToken: z.string().min(1).max(EXPO_PUSH_TOKEN_MAX_LENGTH),
    platform: pushPlatformSchema,
    deviceLabel: z.string().min(1).max(DEVICE_LABEL_MAX_LENGTH),
    createdAt: z.number().int().nonnegative(),
    lastSeenAt: z.number().int().nonnegative(),
  })
  .strict();

export const pushSubscriptionSummarySchema = pushSubscriptionSchema
  .omit({ expoPushToken: true })
  .extend({ tokenSuffix: z.string().min(1).max(6) })
  .strict();

export const addPushSubscriptionInputSchema = z
  .object({
    expoPushToken: z.string().trim().min(1).max(EXPO_PUSH_TOKEN_MAX_LENGTH),
    platform: pushPlatformSchema,
    deviceLabel: z.string().trim().min(1).max(DEVICE_LABEL_MAX_LENGTH),
  })
  .strict();

export const removePushSubscriptionInputSchema = z
  .object({ id: z.string().min(1) })
  .strict();

export const clientChannelSchema = z.enum(["web", "desktop"]);
export const CLIENT_NOTIFICATION_CHANNEL = "notification";
export const clientNotificationSchema = z
  .object({
    id: z.string().min(1),
    title: z.string(),
    body: z.string(),
    threadId: z.string().nullable(),
    channels: z.array(clientChannelSchema),
  })
  .strict();
export type ClientNotification = z.infer<typeof clientNotificationSchema>;
export const CLIENT_NOTIFICATION_DISMISS_CHANNEL = "notification-dismiss";
export const clientNotificationDismissalSchema = z
  .object({ threadId: z.string().min(1) })
  .strict();
export type ClientNotificationDismissal = z.infer<
  typeof clientNotificationDismissalSchema
>;

export const NOTIFICATION_TITLE_MAX_LENGTH = 80;
export const NOTIFICATION_BODY_MAX_LENGTH = 180;
export const SEND_TEXT_MAX_LENGTH = 4_000;
export const deliveryChannelSchema = z.enum(["web", "desktop", "mobile"]);
export type DeliveryChannel = z.infer<typeof deliveryChannelSchema>;
export const sendNotificationInputSchema = z
  .object({
    title: z.string().trim().min(1).max(SEND_TEXT_MAX_LENGTH),
    body: z.string().trim().max(SEND_TEXT_MAX_LENGTH).default(""),
    threadId: z.string().trim().min(1).optional(),
  })
  .strict();
export const sendNotificationOutputSchema = z
  .object({
    ok: z.literal(true),
    channels: z.array(deliveryChannelSchema),
  })
  .strict();
export type SendNotificationInput = z.infer<typeof sendNotificationInputSchema>;
export type SendNotificationOutput = z.infer<
  typeof sendNotificationOutputSchema
>;

export const outbound = defineService(
  "push-notifications:outbound",
  {
    send: remote({
      method: "notifications.send",
      description:
        "Send a notification to every enabled channel: connected web and desktop clients and registered mobile devices. Title and body are cut to 80 and 180 characters. With threadId, a click opens that thread. Returns the channels it reached; an empty list means nothing was delivered.",
      input: sendNotificationInputSchema,
      output: sendNotificationOutputSchema,
    }),
  },
  {
    discoverable: true,
    description: "Notifications on bb's mobile, web and desktop channels.",
  },
);

export const THREAD_NOTIFICATIONS_LIST_MAX_IDS = 200;

export const PRESENCE_TOUCH_INTERVAL_MS = 30_000;

const emptyInputSchema = z.object({}).strict();
export const listPushSubscriptionsOutputSchema = z
  .object({ subscriptions: z.array(pushSubscriptionSummarySchema) })
  .strict();

export const notifications = defineService(
  "push-notifications:delivery",
  {
    acknowledge: remote({
      method: "notifications.received",
      input: z.object({ id: z.string().min(1) }).strict(),
      output: z.object({ ok: z.literal(true) }).strict(),
    }),
    touch: remote({
      method: "presence.touch",
      input: z.object({ channel: deliveryChannelSchema }).strict(),
      output: z.object({ ok: z.literal(true) }).strict(),
    }),
    test: remote({
      method: "notifications.test",
      input: z.object({ channel: clientChannelSchema }).strict(),
      output: z.object({ ok: z.literal(true) }).strict(),
    }),
    devices: remote({
      method: "pushSubscriptions.list",
      input: emptyInputSchema,
      output: listPushSubscriptionsOutputSchema,
    }),
    addDevice: remote({
      method: "pushSubscriptions.add",
      input: addPushSubscriptionInputSchema,
      output: z
        .object({ id: z.string().min(1), created: z.boolean() })
        .strict(),
    }),
    removeDevice: remote({
      method: "pushSubscriptions.remove",
      input: removePushSubscriptionInputSchema,
      output: z.object({ ok: z.literal(true) }).strict(),
    }),
    listLevels: remote({
      method: "threadNotifications.list",
      input: z
        .object({
          threadIds: z
            .array(z.string().min(1))
            .min(1)
            .max(THREAD_NOTIFICATIONS_LIST_MAX_IDS),
        })
        .strict(),
      output: z
        .object({
          threads: z.record(z.string(), threadNotificationInputsSchema),
        })
        .strict(),
    }),
    levels: state({
      keyed: true,
      method: "threadNotifications.keyed",
      input: z
        .object({
          keys: z
            .array(z.string().min(1))
            .min(1)
            .max(THREAD_NOTIFICATIONS_LIST_MAX_IDS),
        })
        .strict(),
      output: z.record(z.string(), threadNotificationInputsSchema),
      tagsForKey: (key: string) => [`thread:${key}`],
    }),
    setLevel: remote({
      method: "threadNotifications.set",
      input: z
        .object({
          threadId: z.string().min(1),
          level: ownNotificationLevelSchema,
        })
        .strict(),
      output: threadNotificationInputsSchema,
    }),
  },
  {
    events: {
      received: clientNotificationSchema,
      dismissed: clientNotificationDismissalSchema,
    },
    channels: {
      received: CLIENT_NOTIFICATION_CHANNEL,
      dismissed: CLIENT_NOTIFICATION_DISMISS_CHANNEL,
    },
  },
);
export const notificationQueries = {
  "threadNotifications.keyed": {
    ...notifications.methods.levels,
    keyTags: notifications.methods.levels.tagsForKey,
  },
  "threadNotifications.set": notifications.methods.setLevel,
};

export type PushSubscription = z.infer<typeof pushSubscriptionSchema>;
export type PushSubscriptionSummary = z.infer<
  typeof pushSubscriptionSummarySchema
>;
export type AddPushSubscriptionInput = z.infer<
  typeof addPushSubscriptionInputSchema
>;
