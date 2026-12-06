import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { SecretBox } from "./secrets.js";

export const SESSION_TOKEN_PREFIX = "bbgw_s_";

export const TOKEN_HEADER = "x-bb-mcp-token";

const claimsSchema = z.strictObject({
  v: z.literal(1),
  t: z.string().min(1).nullable(),
  e: z.number().int().positive(),
  n: z.string().min(1),
});

export interface Principal {
  tokenId: string;
  threadId: string | null;
}

export interface SessionTokens {
  mint(input: { threadId: string | null; ttlMs: number }): string;

  verify(token: string | null | undefined): Principal | null;
}

export function createSessionTokens(
  box: SecretBox,
  now: () => number = Date.now,
): SessionTokens {
  const key = box.deriveKey("bb-mcp-gateway/session-token");
  const sign = (payload: string): Buffer =>
    createHmac("sha256", key).update(payload).digest();
  return {
    mint({ threadId, ttlMs }) {
      const payload = Buffer.from(
        JSON.stringify({
          v: 1,
          t: threadId,
          e: now() + ttlMs,
          n: randomBytes(9).toString("base64url"),
        } satisfies z.infer<typeof claimsSchema>),
      ).toString("base64url");
      return `${SESSION_TOKEN_PREFIX}${payload}.${sign(payload).toString("base64url")}`;
    },
    verify(token) {
      if (
        typeof token !== "string" ||
        !token.startsWith(SESSION_TOKEN_PREFIX)
      ) {
        return null;
      }
      const [payload, signature, ...rest] = token
        .slice(SESSION_TOKEN_PREFIX.length)
        .split(".");
      if (payload === undefined || signature === undefined || rest.length > 0) {
        return null;
      }
      const presented = Buffer.from(signature, "base64url");
      const expected = sign(payload);
      if (
        presented.length !== expected.length ||
        !timingSafeEqual(presented, expected)
      ) {
        return null;
      }
      let json: unknown;
      try {
        json = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      } catch {
        return null;
      }
      const claims = claimsSchema.safeParse(json);
      if (!claims.success || claims.data.e <= now()) return null;
      return { tokenId: claims.data.n, threadId: claims.data.t };
    },
  };
}
