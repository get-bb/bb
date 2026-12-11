import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { SecretBox } from "./secrets.js";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const SESSION_TOKEN_PREFIX = "bbgw_s_";

export const TOKEN_HEADER = "x-bb-mcp-token";

export const ROTATION_GRACE_MS = 60_000;

export const CLI_TOKEN_TTL_MAX_MS = 24 * 60 * 60_000;

const LAST_USED_EVERY_MS = 60_000;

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

export const MACHINE_ONLY_MIGRATIONS = [
  "CREATE TABLE machine_only (since INTEGER NOT NULL) STRICT",
];

export function machineOnlySince(db: Database, at: number): number {
  db.prepare(
    "INSERT INTO machine_only (since) SELECT ? WHERE NOT EXISTS (SELECT 1 FROM machine_only)",
  ).run(at);
  return z
    .object({ since: z.number() })
    .parse(db.prepare("SELECT since FROM machine_only").get()).since;
}

export const CLI_TOKEN_MIGRATIONS = [
  `CREATE TABLE cli_tokens (
    nonce TEXT PRIMARY KEY,
    name TEXT,
    thread_id TEXT,
    project_id TEXT,
    token_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_used_at INTEGER,
    revoked_at INTEGER
  ) STRICT`,
  "CREATE INDEX cli_tokens_thread ON cli_tokens (thread_id)",
  "CREATE TABLE cli_tokens_since (since INTEGER NOT NULL) STRICT",
];

const claimsSchema = z.strictObject({
  v: z.literal(2),
  t: z.string().min(1).nullable(),
  p: z.string().min(1).nullable(),
  h: z.string().min(1).nullable(),
  e: z.number().int().positive(),
  n: z.string().min(1),
});

type Claims = z.infer<typeof claimsSchema>;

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

export interface MintedToken {
  token: string;
  id: string;
  expiresAt: number;
}

export interface CliToken {
  id: string;
  name: string | null;
  threadId: string | null;
  projectId: string | null;
  createdAt: number;
  expiresAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export type RevokeOutcome = "revoked" | "already_revoked" | "not_found";

export interface SessionTokens {
  mint(
    input: TokenSubject & { ttlMs: number; name?: string | null },
  ): MintedToken;

  verify(token: string | null | undefined): Principal | null;

  listCli(): CliToken[];

  revokeCli(id: string): RevokeOutcome;

  revokeThread(threadId: string): void;

  mintedAt(tokenId: string): number | null;

  forThread(input: TokenSubject & { threadId: string; ttlMs: number }): string;
}

const cliRowSchema = z.object({
  nonce: z.string(),
  name: z.string().nullable(),
  thread_id: z.string().nullable(),
  project_id: z.string().nullable(),
  token_hash: z.string(),
  created_at: z.number(),
  expires_at: z.number(),
  last_used_at: z.number().nullable(),
  revoked_at: z.number().nullable(),
});

type CliRow = z.infer<typeof cliRowSchema>;

const hashOf = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

function sameHash(stored: string, token: string): boolean {
  const presented = Buffer.from(hashOf(token), "hex");
  const expected = Buffer.from(stored, "hex");
  return (
    presented.length === expected.length && timingSafeEqual(presented, expected)
  );
}

function toCliToken(row: CliRow): CliToken {
  return {
    id: row.nonce,
    name: row.name,
    threadId: row.thread_id,
    projectId: row.project_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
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
  db?.prepare(
    "INSERT INTO cli_tokens_since (since) SELECT ? WHERE NOT EXISTS (SELECT 1 FROM cli_tokens_since)",
  ).run(now());
  const cliSince = (): number => {
    const row: unknown = db
      ?.prepare("SELECT since FROM cli_tokens_since LIMIT 1")
      .get();
    return row === undefined
      ? now()
      : z.object({ since: z.number() }).parse(row).since;
  };
  const cliRow = (nonce: string): CliRow | null => {
    const row: unknown = db
      ?.prepare("SELECT * FROM cli_tokens WHERE nonce = ?")
      .get(nonce);
    return row === undefined ? null : cliRowSchema.parse(row);
  };
  const touch = (nonce: string): void => {
    const at = now();
    db?.prepare(
      "UPDATE cli_tokens SET last_used_at = ? WHERE nonce = ? AND (last_used_at IS NULL OR last_used_at <= ?)",
    ).run(at, nonce, at - LAST_USED_EVERY_MS);
  };
  const key = box.deriveKey("bb-mcp-gateway/session-token");
  const sign = (payload: string): Buffer =>
    createHmac("sha256", key).update(payload).digest();
  const purpose = (threadId: string | null, nonce: string): string =>
    `session-token:${threadId ?? ""}:${nonce}`;
  const unboundPurpose = (nonce: string): string => `session-token:${nonce}`;
  const claimsOf = (token: string): Claims | null => {
    if (!token.startsWith(SESSION_TOKEN_PREFIX)) return null;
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
    return claims.success ? claims.data : null;
  };
  const nonceOf = (): string => {
    for (;;) {
      const nonce = randomBytes(9).toString("base64url");
      if (!nonce.startsWith("-")) return nonce;
    }
  };
  const create = (
    subject: TokenSubject,
    ttlMs: number,
  ): { token: string; nonce: string; expiresAt: number } => {
    const nonce = nonceOf();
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
      box.seal(minted.token, purpose(subject.threadId, minted.nonce)),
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
  const reopen = (
    database: Database,
    row: z.infer<typeof storedSchema>,
    subject: TokenSubject,
  ): string | null => {
    const bound = box.open(row.sealed, purpose(subject.threadId, row.nonce));
    const opened = bound ?? box.open(row.sealed, unboundPurpose(row.nonce));
    if (opened === null) return null;
    const claims = claimsOf(opened);
    if (
      claims === null ||
      claims.n !== row.nonce ||
      claims.t !== subject.threadId ||
      claims.p !== subject.projectId ||
      claims.h !== subject.hostId
    ) {
      return null;
    }
    if (bound === null) {
      database
        .prepare("UPDATE session_tokens SET sealed = ? WHERE nonce = ?")
        .run(box.seal(opened, purpose(subject.threadId, row.nonce)), row.nonce);
    }
    return opened;
  };
  return {
    mint({ ttlMs, name = null, ...subject }) {
      const minted = create(subject, ttlMs);
      if (db !== undefined) {
        const at = now();
        db.transaction(() => {
          db.prepare("DELETE FROM cli_tokens WHERE expires_at <= ?").run(at);
          db.prepare(
            `INSERT INTO cli_tokens (nonce, name, thread_id, project_id, token_hash, created_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            minted.nonce,
            name,
            subject.threadId,
            subject.projectId,
            hashOf(minted.token),
            at,
            minted.expiresAt,
          );
        })();
      }
      return {
        token: minted.token,
        id: minted.nonce,
        expiresAt: minted.expiresAt,
      };
    },
    listCli() {
      if (db === undefined) return [];
      return z
        .array(cliRowSchema)
        .parse(
          db
            .prepare(
              "SELECT * FROM cli_tokens WHERE expires_at > ? ORDER BY created_at, rowid",
            )
            .all(now()),
        )
        .map(toCliToken);
    },
    revokeCli(id) {
      const row = cliRow(id);
      if (row === null || row.expires_at <= now()) return "not_found";
      if (row.revoked_at !== null) return "already_revoked";
      db?.prepare(
        "UPDATE cli_tokens SET revoked_at = ? WHERE nonce = ? AND revoked_at IS NULL",
      ).run(now(), id);
      return "revoked";
    },
    mintedAt(tokenId) {
      const row: unknown = db
        ?.prepare("SELECT created_at FROM session_tokens WHERE nonce = ?")
        .get(tokenId);
      return row === undefined
        ? null
        : z.object({ created_at: z.number() }).parse(row).created_at;
    },
    revokeThread(threadId) {
      db?.prepare("DELETE FROM session_tokens WHERE thread_id = ?").run(
        threadId,
      );
      db?.prepare("DELETE FROM cli_tokens WHERE thread_id = ?").run(threadId);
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
        const opened = reopen(db, current, subject);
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
      if (typeof token !== "string") return null;
      const claims = claimsOf(token);
      if (claims === null || claims.e <= now()) return null;
      const manual = cliRow(claims.n);
      if (manual !== null) {
        if (manual.revoked_at !== null || !sameHash(manual.token_hash, token)) {
          return null;
        }
        touch(claims.n);
      } else if (claims.t !== null) {
        if (revoked(claims.n)) return null;
      } else if (
        db !== undefined &&
        claims.e > cliSince() + CLI_TOKEN_TTL_MAX_MS
      ) {
        return null;
      }
      return {
        tokenId: claims.n,
        threadId: claims.t,
        projectId: claims.p,
        hostId: claims.h,
      };
    },
  };
}
