import { z } from "zod";

export const PROVIDER_FORK_VALUES = ["none", "tip", "checkpoint"] as const;

export const providerForkSchema = z.enum(PROVIDER_FORK_VALUES);

export type ProviderFork = (typeof PROVIDER_FORK_VALUES)[number];

const ompContentAnchor = z.object({
  digest: z.string().regex(/^[a-f0-9]{64}$/u),
  length: z.number().int().nonnegative(),
  images: z.number().int().nonnegative().default(0),
  inputPrefix: z
    .object({
      length: z.number().int().nonnegative(),
      images: z.number().int().nonnegative(),
    })
    .optional(),
});
const ompMessageAnchor = ompContentAnchor.extend({
  createdAt: z.number().int().nonnegative(),
  onDisk: ompContentAnchor.optional(),
});
export const ompMessageCheckpointSchema = z.discriminatedUnion("action", [
  ompMessageAnchor.extend({
    action: z.literal("through"),
    role: z.enum(["user", "assistant"]),
  }),
  ompMessageAnchor.extend({
    action: z.literal("before"),
    role: z.literal("user"),
  }),
  ompMessageAnchor.extend({
    action: z.literal("replace"),
    role: z.literal("assistant"),
    text: z.string().min(1),
  }),
]);
export type OmpMessageCheckpoint = z.infer<typeof ompMessageCheckpointSchema>;
