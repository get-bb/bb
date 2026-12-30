import { z } from "zod";

export const socketReadPath = "/ws/reads-v1";
export const socketReadLimit = 16_384;
export const socketReadConcurrency = 4;
export const socketReadMethods = z.enum([
  "svc.connect.status",
  "svc.bb--git.status",
  "svc.bb--git.repos",
]);
export const socketReadRequest = z
  .object({
    id: z.number().int().positive(),
    method: socketReadMethods,
    body: z.string().max(socketReadLimit),
  })
  .strict();
export const socketReadResponse = z.union([
  z.object({ ready: z.literal(true) }).strict(),
  z
    .object({
      id: z.number().int().positive(),
      status: z.number().int().min(200).max(599),
      body: z.string(),
    })
    .strict(),
]);
