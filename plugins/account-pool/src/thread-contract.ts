import { defineService, event, method } from "@get-bb/plugin";
import {
  REQUIRED_PROVIDER_ROUTE_METADATA_KEY,
  requiredProviderRouteSchema,
} from "@get-bb/plugin/experimental";
import { z } from "zod";
import { providerSchema } from "./contracts.js";

export const THREAD_ACCOUNT_METADATA_KEY = "accountBinding";

export const threadAccountBindingSchema = z
  .object({ provider: providerSchema, accountId: z.string().uuid() })
  .strict();
export type ThreadAccountBinding = z.infer<typeof threadAccountBindingSchema>;

export const threadAccountMetadataSchema = z
  .object({
    [THREAD_ACCOUNT_METADATA_KEY]: threadAccountBindingSchema,
    [REQUIRED_PROVIDER_ROUTE_METADATA_KEY]: requiredProviderRouteSchema,
  })
  .strict();
export type ThreadAccountMetadata = z.infer<typeof threadAccountMetadataSchema>;

export const threadAccountServingSchema = z
  .object({
    provider: providerSchema,
    hostId: z.string().min(1),
    accountId: z.string().uuid().nullable(),
    requestedAccountId: z.string().uuid().nullable(),
    observedAt: z.number().int().nonnegative(),
    previousAccountId: z.string().uuid().nullable().default(null),
    switchedAt: z.number().int().nonnegative().nullable().default(null),
  })
  .strict();
export type ThreadAccountServing = z.infer<typeof threadAccountServingSchema>;

export const threadAccountRouteSchema = z
  .object({
    threadId: z.string().min(1),
    providerId: z.string().min(1),
    binding: threadAccountBindingSchema.nullable(),
    route: z.enum([
      "pool",
      "parent",
      "direct",
      "unconfirmed",
      "unavailable",
      "unsupported",
    ]),
    lastServed: threadAccountServingSchema.nullable(),
  })
  .strict();
export type ThreadAccountRoute = z.infer<typeof threadAccountRouteSchema>;

export const prepareThreadSchema = z
  .object({ accountId: z.string().uuid(), providerId: z.string().min(1) })
  .strict();
export const startAccountThreadSchema = z
  .object({
    accountId: z.string().uuid(),
    projectId: z.string().min(1),
    prompt: z.string().min(1),
    model: z.string().min(1).optional(),
    environmentId: z.string().min(1).optional(),
  })
  .strict();
export const switchThreadAccountSchema = z
  .object({ threadId: z.string().min(1), accountId: z.string().uuid() })
  .strict();

export const PoolThreads = defineService(
  "account-pool/threads",
  {
    prepare: method({
      input: prepareThreadSchema,
      output: threadAccountMetadataSchema,
      description:
        "Metadata that makes a new thread require this account. Pass it as pluginMetadata when you spawn the thread from Account Pooler's own page.",
    }),
    start: method({
      input: startAccountThreadSchema,
      output: z.object({ threadId: z.string().min(1) }).strict(),
      description: "Start a thread that only this account may serve.",
    }),
    switchAccount: method({
      input: switchThreadAccountSchema,
      output: threadAccountRouteSchema,
      description:
        "Move an idle thread to another account of the same provider. It keeps its history.",
    }),
    route: method({
      input: z.object({ threadId: z.string().min(1) }).strict(),
      output: threadAccountRouteSchema,
      description:
        "Which account a thread requires, how it is routed, and which account last served it.",
    }),
    routeChanged: event(z.object({ threadId: z.string() })),
  },
  {
    description:
      "Threads that require one Account Pooler account. A chosen account never fails over to another one.",
  },
);
