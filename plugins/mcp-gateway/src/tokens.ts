import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { SecretBox } from "./secrets.js";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const SESSION_TOKEN_PREFIX = "bbgw_s_";

export const TOKEN_HEADER = "x-bb-mcp-token";

export const ROTATION_GRACE_MS = 60_000;

export const TOKEN_MIGRATIONS = [
  `CREATE TABLE session_tokens (
    nonce TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    project_id TEXT,
    host_id TEXT,
    sealed TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER
  ) STRICT`,
  "CREATE INDEX session_tokens_thread ON session_tokens (thread_id, created_at)",
];

const claimsSchema = z.strictObject({
  v: z.literal(2),
  t: z.string().min(1).nullable(),
  p: z.string().min(1).nullable(),
  h: z.string().min(1).nullable(),
  e: z.number().int().positive(),
  n: z.string().min(1),
});

export interface Principal {
  tokenId: string;
  threadId: string | null;
  projectId: string | null;
  hostId: string | null;
}

export interface TokenSubject {
  threadId: string | null;
  projectId: string | null;
  hostId: string | null;
}

export interface SessionTokens {
  mint(input: TokenSubject & { ttlMs: number }): string;

  verify(token: string | null | undefined): Principal | null;

  revokeThread(threadId: string): void;

  forThread(input: TokenSubject & { threadId: string; ttlMs: number }): string;
}

const storedSchema = z.object({
  nonce: z.string(),
  host_id: z.string().nullable(),
  project_id: z.string().nullable(),
  sealed: z.string(),
  expires_at: z.number(),
});

export function createSessionTokens(
  box: SecretBox,
  options: { db?: Database; now?: () => number } = {},
): SessionTokens {
  const now = options.now ?? Date.now;
  const { db } = options;
  const key = box.deriveKey("bb-mcp-gateway/session-token");
  const sign = (payload: string): Buffer =>
    createHmac("sha256", key).update(payload).digest();
  const purpose = (nonce: string): string => `session-token:${nonce}`;
  const create = (
    subject: TokenSubject,
    ttlMs: number,
  ): { token: string; nonce: string; expiresAt: number } => {
    const nonce = randomBytes(9).toString("base64url");
    const expiresAt = now() + ttlMs;
    const payload = Buffer.from(
      JSON.stringify({
        v: 2,
        t: subject.threadId,
        p: subject.projectId,
        h: subject.hostId,
        e: expiresAt,
        n: nonce,
      } satisfies z.infer<typeof claimsSchema>),
    ).toString("base64url");
    return {
      token: `${SESSION_TOKEN_PREFIX}${payload}.${sign(payload).toString("base64url")}`,
      nonce,
      expiresAt,
    };
  };
  const store = (
    minted: ReturnType<typeof create>,
    subject: TokenSubject,
    at: number,
    revokeAt: number | null,
  ): void => {
    db?.prepare(
      `INSERT INTO session_tokens (nonce, thread_id, project_id, host_id, sealed, created_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      minted.nonce,
      subject.threadId,
      subject.projectId,
      subject.hostId,
      box.seal(minted.token, purpose(minted.nonce)),
      at,
      minted.expiresAt,
      revokeAt,
    );
  };
  const revoked = (nonce: string): boolean => {
    if (db === undefined) return false;
    const row: unknown = db
      .prepare("SELECT revoked_at FROM session_tokens WHERE nonce = ?")
      .get(nonce);
    if (row === undefined) return true;
    const { revoked_at: revokedAt } = z
      .object({ revoked_at: z.number().nullable() })
      .parse(row);
    return revokedAt !== null && revokedAt <= now();
  };
  return {
    mint({ ttlMs, ...subject }) {
      const minted = create(subject, ttlMs);
      if (subject.threadId !== null && db !== undefined) {
        const at = now();
        db.transaction(() => {
          db.prepare("DELETE FROM session_tokens WHERE expires_at <= ?").run(
            at,
          );
          store(minted, subject, at, minted.expiresAt);
        })();
      }
      return minted.token;
    },
    revokeThread(threadId) {
      db?.prepare("DELETE FROM session_tokens WHERE thread_id = ?").run(
        threadId,
      );
    },
    forThread({ ttlMs, ...subject }) {
      if (db === undefined) return create(subject, ttlMs).token;
      const found: unknown = db
        .prepare(
          `SELECT nonce, host_id, project_id, sealed, expires_at FROM session_tokens
           WHERE thread_id = ? AND revoked_at IS NULL
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get(subject.threadId);
      const current = found === undefined ? null : storedSchema.parse(found);
      if (
        current !== null &&
        current.host_id === subject.hostId &&
        current.project_id === subject.projectId &&
        current.expires_at - now() > ttlMs / 2
      ) {
        const opened = box.open(current.sealed, purpose(current.nonce));
        if (opened !== null) return opened;
      }
      const minted = create(subject, ttlMs);
      const at = now();
      db.transaction(() => {
        db.prepare("DELETE FROM session_tokens WHERE expires_at <= ?").run(at);
        db.prepare(
          "UPDATE session_tokens SET revoked_at = ? WHERE thread_id = ? AND revoked_at IS NULL",
        ).run(at + ROTATION_GRACE_MS, subject.threadId);
        store(minted, subject, at, null);
      })();
      return minted.token;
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
      if (claims.data.t !== null && revoked(claims.data.n)) return null;
      return {
        tokenId: claims.data.n,
        threadId: claims.data.t,
        projectId: claims.data.p,
        hostId: claims.data.h,
      };
    },
  };
}
