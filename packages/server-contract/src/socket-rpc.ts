import { z } from "zod";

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
