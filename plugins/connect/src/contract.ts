import { defineService, event, method } from "@get-bb/plugin";
import type {
  DesktopSession,
  ListAccountServersResult,
} from "@bb/connect-client";
import { z } from "zod";
import type { MachineCode } from "./machine-code.js";
import type { ConnectStatus, ShareListing } from "./types.js";

const portInputSchema = z
  .object({
    port: z.number().int().min(1).max(65535),
    hostId: z.string().min(1).optional(),
  })
  .strict();

const shareListingSchema: z.ZodType<ShareListing> = z
  .object({
    hostId: z.string(),
    hostName: z.string(),
    port: z.number().int(),
    createdAt: z.number(),
    url: z.string(),
    unavailableReason: z.string().optional(),
  })
  .strict();

const connectStatusSchema: z.ZodType<ConnectStatus> = z
  .object({
    state: z.enum(["disconnected", "pairing", "connected", "reconnecting"]),
    paired: z.boolean(),
    enabled: z.boolean(),
    handle: z.string().nullable(),
    url: z.string().nullable(),
    dashboardUrl: z.string(),
    lastError: z.string().nullable(),
    nextRetryAt: z.number().nullable(),
    since: z.number(),
    remoteClients: z.number().int(),
    lastRemoteActivityAt: z.number().nullable(),
    shares: z.array(shareListingSchema),
  })
  .strict();

const listAccountServersResultSchema: z.ZodType<ListAccountServersResult> = z
  .object({
    servers: z.array(
      z
        .object({
          handle: z.string(),
          name: z.string(),
          live: z.boolean(),
          url: z.string(),
        })
        .strict(),
    ),
    selfHandle: z.string(),
  })
  .strict();

const desktopSessionSchema: z.ZodType<DesktopSession> = z
  .object({
    cookie: z
      .object({
        domain: z.string(),
        expiresAt: z.number().int(),
        name: z.string(),
        value: z.string(),
      })
      .strict(),
  })
  .strict();

const machineCodeSchema: z.ZodType<MachineCode> = z
  .object({
    code: z.string(),
    expiresAt: z.number(),
    serverUrl: z.string(),
  })
  .strict();

export const Connect = defineService("connect", {
  changed: event(connectStatusSchema, { alias: "connect" }),
  status: method({ output: connectStatusSchema, alias: "status" }),
  setRemoteAccess: method({
    input: z.object({ enabled: z.boolean() }).strict(),
    output: connectStatusSchema,
    alias: "setRemoteAccess",
  }),
  expose: method({
    input: portInputSchema,
    output: shareListingSchema,
    alias: "expose",
  }),
  unexpose: method({
    input: portInputSchema,
    output: z
      .object({
        removed: z.boolean(),
        hostId: z.string(),
        hostName: z.string(),
        port: z.number().int(),
      })
      .strict(),
    alias: "unexpose",
  }),
  unexposeAll: method({
    input: z.object({ hostId: z.string().min(1) }).strict(),
    output: z.object({ removed: z.number().int().nonnegative() }).strict(),
    alias: "unexposeAll",
  }),
  listShares: method({
    output: z.array(shareListingSchema),
    alias: "listShares",
  }),
  listAccountServers: method({
    output: listAccountServersResultSchema,
    alias: "listAccountServers",
  }),
  createDesktopSession: method({
    output: desktopSessionSchema,
    alias: "createDesktopSession",
  }),
  createMachineCode: method({
    output: machineCodeSchema,
    alias: "createMachineCode",
  }),
  lookupMachineCode: method({
    input: z.object({ code: z.string().min(1) }).strict(),
    output: z
      .object({ consumed: z.boolean(), machineId: z.string().nullable() })
      .strict(),
    alias: "lookupMachineCode",
  }),
  revokeMachine: method({
    input: z.object({ machineId: z.string().min(1) }),
    output: z.object({ ok: z.literal(true) }).strict(),
    alias: "revokeMachine",
  }),
});
