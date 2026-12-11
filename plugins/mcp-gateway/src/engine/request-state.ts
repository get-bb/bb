import { createHash } from "node:crypto";
import { z } from "zod";
import type { SecretBox } from "../secrets.js";

const stateSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("relay"), upstream: z.string().nullable() }),
  z.strictObject({
    kind: z.literal("park"),
    id: z.string(),
    boot: z.string(),
  }),
  z.strictObject({ kind: z.literal("resend") }),
]);
export type GatewayState = z.infer<typeof stateSchema>;

const envelopeSchema = z.strictObject({
  v: z.literal(1),
  caller: z.string(),
  digest: z.string(),
  expires: z.number(),
  state: stateSchema,
});

const PURPOSE = "request-state";

export function requestDigest(method: string, params: unknown): string {
  return createHash("sha256")
    .update(method)
    .update("\n")
    .update(canonicalJson(params))
    .digest("base64url");
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export interface RequestStateCodec {
  seal(input: {
    caller: string;
    digest: string;
    ttlMs: number;
    state: GatewayState;
  }): string;

  open(input: {
    sealed: string;
    caller: string;
    digest: string;
  }): GatewayState | null;
}

export function createRequestStateCodec(
  box: SecretBox,
  now: () => number = Date.now,
): RequestStateCodec {
  return {
    seal({ caller, digest, ttlMs, state }) {
      return box.seal(
        JSON.stringify({
          v: 1,
          caller,
          digest,
          expires: now() + ttlMs,
          state,
        } satisfies z.infer<typeof envelopeSchema>),
        PURPOSE,
      );
    },
    open({ sealed, caller, digest }) {
      const opened = box.open(sealed, PURPOSE);
      if (opened === null) return null;
      let json: unknown;
      try {
        json = JSON.parse(opened);
      } catch {
        return null;
      }
      const envelope = envelopeSchema.safeParse(json);
      if (
        !envelope.success ||
        envelope.data.caller !== caller ||
        envelope.data.digest !== digest ||
        envelope.data.expires <= now()
      ) {
        return null;
      }
      return envelope.data.state;
    },
  };
}
