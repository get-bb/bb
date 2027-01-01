import { z } from "zod";

export const socketRpcTimeBoundsMs = [100, 250, 500, 1000, 3000] as const;
export const socketRpcUsageKeySchema = z.enum([
  "handshakes",
  "handshakes_refused",
  "socket_under_100ms",
  "socket_under_250ms",
  "socket_under_500ms",
  "socket_under_1000ms",
  "socket_under_3000ms",
  "socket_slower",
  "socket_errors",
  "socket_lost",
  "socket_timed_out",
  "http_fallbacks",
  "http_under_100ms",
  "http_under_250ms",
  "http_under_500ms",
  "http_under_1000ms",
  "http_under_3000ms",
  "http_slower",
  "http_errors",
]);
export type SocketRpcUsageKey = z.infer<typeof socketRpcUsageKeySchema>;
export const socketRpcUsageSchema = z.partialRecord(
  socketRpcUsageKeySchema,
  z.number().int().positive(),
);
export type SocketRpcUsage = z.infer<typeof socketRpcUsageSchema>;
export const socketRpcPath = "/ws/plugin-rpc-v1";
export const socketRpcConcurrency = 16;
export const socketRpcLimit = 262144;
export const socketRpcReplyLimit = 8 * 1024 * 1024;
export const socketRpcRequest = z
  .object({
    id: z.number().int().positive(),
    pluginId: z
      .string()
      .max(256)
      .regex(/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/),
    method: z
      .string()
      .max(512)
      .regex(/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/),
    body: z.string().max(socketRpcLimit),
  })
  .strict();
export const socketRpcResponse = z.union([
  z
    .object({
      ready: z.literal(true),
      leaseMs: z.number().positive().max(30000),
    })
    .strict(),
  z
    .object({ id: z.number().int().positive(), notDispatched: z.literal(true) })
    .strict(),
  z
    .object({
      id: z.number().int().positive(),
      status: z.number().int().min(200).max(599),
      body: z.string().max(socketRpcReplyLimit),
    })
    .strict(),
]);
