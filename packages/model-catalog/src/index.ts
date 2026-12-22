import { z } from "zod";

export const catalogPath = "/models/v1/catalog.json";
export const maxCatalogBytes = 4 * 1024 * 1024;
export const piVersion = z.string().regex(/^\d+\.\d+\.\d+$/u);
const id = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[\w.:@+~-]+(?:\/[\w.:@+~-]+)*$/u)
  .refine(
    (value) =>
      !value.split("/").some((segment) => segment === "." || segment === ".."),
  );
const rate = z.number().nonnegative();
const rates = z.object({
  input: rate,
  output: rate,
  cacheRead: rate,
  cacheWrite: rate,
});
const tokens = z.int().positive().max(100_000_000);

export const chatMetadata = z.object({
  id,
  name: z
    .string()
    .min(1)
    .max(256)
    .regex(/^\P{Cc}+$/u),
  reasoning: z.boolean(),
  input: z
    .array(z.enum(["text", "image"]))
    .min(1)
    .max(2),
  cost: rates.extend({
    tiers: z
      .array(rates.extend({ inputTokensAbove: z.int().nonnegative() }))
      .max(64)
      .optional(),
  }),
  contextWindow: tokens,
  maxTokens: tokens,
  thinkingLevelMap: z
    .partialRecord(
      z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
      z
        .string()
        .regex(/^[\w-]{1,32}$/u)
        .nullable(),
    )
    .optional(),
});
export type ChatMetadata = z.infer<typeof chatMetadata>;
const provider = z.string().regex(/^[a-z0-9-]{1,80}$/u);
const group = z.strictObject({
  provider,
  api: provider,
  models: z.array(chatMetadata.strict()).min(1),
});
export const catalogSchema = z
  .strictObject({
    version: z.literal(1),
    piVersion,
    groups: z.array(group).min(1),
    disabled: z.array(z.strictObject({ provider, id })),
  })
  .refine(({ groups }) => {
    const keys = new Set<string>();
    for (const group of groups)
      for (const model of group.models) {
        const key = group.provider + "/" + model.id;
        if (keys.has(key) || keys.size >= 10_000) return false;
        keys.add(key);
      }
    return true;
  }, "Duplicate or excessive chat models");
export type Catalog = z.infer<typeof catalogSchema>;

export async function boundedBytes(
  response: Response,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.ok || !response.body)
    throw new Error("Catalog request failed: " + response.status);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      throw new Error("Catalog size limit exceeded");
    }
    chunks.push(value);
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}
