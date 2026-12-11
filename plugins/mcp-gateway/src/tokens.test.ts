import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createSecretBox } from "./secrets.js";
import {
  CLI_TOKEN_MIGRATIONS,
  CLI_TOKEN_TTL_MAX_MS,
  ROTATION_GRACE_MS,
  SESSION_TOKEN_PREFIX,
  TOKEN_MIGRATIONS,
  createSessionTokens,
} from "./tokens.js";

const SUBJECT = { threadId: "thr_1", projectId: "proj_1", hostId: "host_1" };

function database(): Database.Database {
  const db = new Database(":memory:");
  for (const statement of [...TOKEN_MIGRATIONS, ...CLI_TOKEN_MIGRATIONS]) {
    db.exec(statement);
  }
  return db;
}

describe("session tokens", () => {
  it("names the thread, project and machine it was minted for", () => {
    const tokens = createSessionTokens(createSecretBox(randomBytes(32)));
    const { token } = tokens.mint({ ...SUBJECT, ttlMs: 600_000 });
    expect(token.startsWith(SESSION_TOKEN_PREFIX)).toBe(true);
    expect(tokens.verify(token)).toMatchObject(SUBJECT);
    expect(
      tokens.verify(
        tokens.mint({
          threadId: null,
          projectId: null,
          hostId: null,
          ttlMs: 60_000,
        }).token,
      ),
    ).toMatchObject({ threadId: null, projectId: null, hostId: null });
  });

  it("refuses expired, altered and foreign tokens", () => {
    let now = 1_000;
    const box = createSecretBox(randomBytes(32));
    const tokens = createSessionTokens(box, { now: () => now });
    const { token } = tokens.mint({ ...SUBJECT, ttlMs: 500 });
    now = 1_500;
    expect(tokens.verify(token)).toBeNull();
    now = 1_000;

    const [payload = "", signature = ""] = token
      .slice(SESSION_TOKEN_PREFIX.length)
      .split(".");
    const claims = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    for (const change of [{ t: "thr_2" }, { p: "proj_2" }, { h: "host_2" }]) {
      const forged = Buffer.from(
        JSON.stringify({ ...claims, ...change }),
      ).toString("base64url");
      expect(
        tokens.verify(`${SESSION_TOKEN_PREFIX}${forged}.${signature}`),
      ).toBeNull();
    }

    const other = createSessionTokens(createSecretBox(randomBytes(32)), {
      now: () => now,
    });
    expect(other.verify(token)).toBeNull();
    for (const junk of [
      null,
      undefined,
      "",
      "bbgw_s_",
      "bbgw_s_a.b.c",
      "Bearer x",
    ]) {
      expect(tokens.verify(junk)).toBeNull();
    }
  });

  it("gives a thread the same token after a restart", () => {
    const box = createSecretBox(randomBytes(32));
    const db = database();
    const before = createSessionTokens(box, { db }).forThread({
      ...SUBJECT,
      ttlMs: 60_000,
    });
    const after = createSessionTokens(box, { db });
    expect(after.forThread({ ...SUBJECT, ttlMs: 60_000 })).toBe(before);
    expect(after.verify(before)).toMatchObject(SUBJECT);
    const stored = JSON.stringify(
      db.prepare("SELECT * FROM session_tokens").all(),
    );
    expect(stored).not.toContain(before);
  });

  it("rotates a token at half its life and revokes the old one after a grace period", () => {
    let now = 1_000_000;
    const db = database();
    const tokens = createSessionTokens(createSecretBox(randomBytes(32)), {
      db,
      now: () => now,
    });
    const first = tokens.forThread({ ...SUBJECT, ttlMs: 600_000 });
    now += 300_001;
    const second = tokens.forThread({ ...SUBJECT, ttlMs: 600_000 });
    expect(second).not.toBe(first);
    expect(tokens.verify(first)).not.toBeNull();
    now += ROTATION_GRACE_MS;
    expect(tokens.verify(first)).toBeNull();
    expect(tokens.verify(second)).toMatchObject(SUBJECT);
    expect(tokens.forThread({ ...SUBJECT, ttlMs: 600_000 })).toBe(second);
  });

  it("mints a new token when the thread moves to another machine or project", () => {
    const db = database();
    const tokens = createSessionTokens(createSecretBox(randomBytes(32)), {
      db,
    });
    const first = tokens.forThread({ ...SUBJECT, ttlMs: 600_000 });
    const moved = tokens.forThread({
      ...SUBJECT,
      hostId: "host_2",
      ttlMs: 60_000,
    });
    expect(moved).not.toBe(first);
    expect(tokens.verify(moved)).toMatchObject({ hostId: "host_2" });
    expect(
      tokens.forThread({
        threadId: "thr_other",
        projectId: "proj_1",
        hostId: "host_1",
        ttlMs: 60_000,
      }),
    ).not.toBe(moved);
  });
});

describe("a thread's stored token", () => {
  const altered = (sealed: string) => {
    const parts = sealed.split(".");
    const body = Buffer.from(parts[2] ?? "", "base64url");
    body[0] = (body[0] ?? 0) ^ 1;
    parts[2] = body.toString("base64url");
    return parts.join(".");
  };

  const stored = (db: Database.Database, threadId: string) =>
    z
      .object({ nonce: z.string(), sealed: z.string() })
      .parse(
        db
          .prepare(
            "SELECT nonce, sealed FROM session_tokens WHERE thread_id = ?",
          )
          .get(threadId),
      );

  it("is sealed for its thread: a row moved to another thread does not hand that thread the token", () => {
    const db = database();
    const tokens = createSessionTokens(createSecretBox(randomBytes(32)), {
      db,
    });
    const first = tokens.forThread({ ...SUBJECT, ttlMs: 600_000 });
    db.prepare("UPDATE session_tokens SET thread_id = ?").run("thr_2");
    const other = tokens.forThread({
      ...SUBJECT,
      threadId: "thr_2",
      ttlMs: 600_000,
    });
    expect(other).not.toBe(first);
    expect(tokens.verify(other)).toMatchObject({ threadId: "thr_2" });
  });

  it("is refused when its row names another machine or project than the token does", () => {
    const db = database();
    const tokens = createSessionTokens(createSecretBox(randomBytes(32)), {
      db,
    });
    const first = tokens.forThread({ ...SUBJECT, ttlMs: 600_000 });
    db.prepare("UPDATE session_tokens SET host_id = ?").run("host_2");
    const moved = tokens.forThread({
      ...SUBJECT,
      hostId: "host_2",
      ttlMs: 600_000,
    });
    expect(moved).not.toBe(first);
    expect(tokens.verify(moved)).toMatchObject({ hostId: "host_2" });
  });

  it("is refused when the sealed value was altered, and a fresh one is minted", () => {
    const db = database();
    const tokens = createSessionTokens(createSecretBox(randomBytes(32)), {
      db,
    });
    for (let index = 0; index < 1_000; index += 1) {
      const subject = { ...SUBJECT, threadId: `thr_${index}` };
      const first = tokens.forThread({ ...subject, ttlMs: 600_000 });
      const { nonce, sealed } = stored(db, subject.threadId);
      db.prepare("UPDATE session_tokens SET sealed = ? WHERE nonce = ?").run(
        altered(sealed),
        nonce,
      );
      const next = tokens.forThread({ ...subject, ttlMs: 600_000 });
      expect(next).not.toBe(first);
      expect(tokens.verify(next)).toMatchObject(subject);
    }
  });

  it("keeps a token sealed before it named the thread, and seals it again for the thread", () => {
    const box = createSecretBox(randomBytes(32));
    const db = database();
    const tokens = createSessionTokens(box, { db });
    const first = tokens.forThread({ ...SUBJECT, ttlMs: 600_000 });
    const { nonce } = stored(db, SUBJECT.threadId);
    db.prepare("UPDATE session_tokens SET sealed = ?").run(
      box.seal(first, `session-token:${nonce}`),
    );
    expect(tokens.forThread({ ...SUBJECT, ttlMs: 600_000 })).toBe(first);
    const resealed = stored(db, SUBJECT.threadId).sealed;
    expect(box.open(resealed, `session-token:${nonce}`)).toBeNull();
    expect(
      box.open(resealed, `session-token:${SUBJECT.threadId}:${nonce}`),
    ).toBe(first);
  });

  it("is forgotten with the thread", () => {
    const db = database();
    const tokens = createSessionTokens(createSecretBox(randomBytes(32)), {
      db,
    });
    const first = tokens.forThread({ ...SUBJECT, ttlMs: 600_000 });
    tokens.revokeThread(SUBJECT.threadId);
    expect(db.prepare("SELECT * FROM session_tokens").all()).toEqual([]);
    expect(tokens.verify(first)).toBeNull();
    expect(tokens.forThread({ ...SUBJECT, ttlMs: 600_000 })).not.toBe(first);
  });

  it("is useless after the plugin's key is reset: the old token is refused and the thread gets a new one", () => {
    const db = database();
    const first = createSessionTokens(createSecretBox(randomBytes(32)), {
      db,
    }).forThread({ ...SUBJECT, ttlMs: 600_000 });
    const reset = createSessionTokens(createSecretBox(randomBytes(32)), { db });
    expect(reset.verify(first)).toBeNull();
    const next = reset.forThread({ ...SUBJECT, ttlMs: 600_000 });
    expect(next).not.toBe(first);
    expect(reset.verify(next)).toMatchObject(SUBJECT);
  });
});

describe("tokens the CLI prints", () => {
  const HOSTLESS = { threadId: null, projectId: null, hostId: null };

  it("never get an id the CLI would read as an option", () => {
    const tokens = createSessionTokens(createSecretBox(randomBytes(32)), {
      db: database(),
    });
    const ids = Array.from(
      { length: 2000 },
      () => tokens.mint({ ...HOSTLESS, ttlMs: 600_000 }).id,
    );
    expect(ids.filter((id) => id.startsWith("-"))).toEqual([]);
    expect(new Set(ids.map((id) => id.slice(0, 1))).size).toBeGreaterThan(50);
  });

  it("are stored as a hash only, listed without their secret, and revoked at once", () => {
    let now = 5_000_000;
    const db = database();
    const tokens = createSessionTokens(createSecretBox(randomBytes(32)), {
      db,
      now: () => now,
    });
    const named = tokens.mint({ ...HOSTLESS, ttlMs: 600_000, name: "Cursor" });
    const plain = tokens.mint({
      threadId: "thr_9",
      projectId: "proj_9",
      hostId: null,
      ttlMs: 600_000,
    });
    const stored = JSON.stringify(db.prepare("SELECT * FROM cli_tokens").all());
    expect(stored).not.toContain(named.token);
    expect(stored).not.toContain(plain.token);
    expect(tokens.listCli()).toEqual([
      {
        id: named.id,
        name: "Cursor",
        threadId: null,
        projectId: null,
        createdAt: 5_000_000,
        expiresAt: 5_600_000,
        lastUsedAt: null,
        revokedAt: null,
      },
      expect.objectContaining({
        id: plain.id,
        name: null,
        threadId: "thr_9",
        projectId: "proj_9",
      }),
    ]);

    now += 1_000;
    expect(tokens.verify(named.token)).toMatchObject({ tokenId: named.id });
    expect(tokens.listCli()[0]?.lastUsedAt).toBe(5_001_000);

    expect(tokens.revokeCli(named.id)).toBe("revoked");
    expect(tokens.verify(named.token)).toBeNull();
    expect(tokens.verify(plain.token)).toMatchObject({ threadId: "thr_9" });
    expect(tokens.revokeCli(named.id)).toBe("already_revoked");
    expect(tokens.revokeCli("nope")).toBe("not_found");
    expect(tokens.listCli()[0]?.revokedAt).toBe(5_001_000);

    now += 600_000;
    expect(tokens.listCli()).toEqual([]);
    expect(tokens.revokeCli(plain.id)).toBe("not_found");
  });

  it("note their last use at most once a minute", () => {
    let now = 1_000_000;
    const tokens = createSessionTokens(createSecretBox(randomBytes(32)), {
      db: database(),
      now: () => now,
    });
    const { token } = tokens.mint({ ...HOSTLESS, ttlMs: 3_600_000 });
    tokens.verify(token);
    now += 30_000;
    tokens.verify(token);
    expect(tokens.listCli()[0]?.lastUsedAt).toBe(1_000_000);
    now += 30_000;
    tokens.verify(token);
    expect(tokens.listCli()[0]?.lastUsedAt).toBe(1_060_000);
  });

  it("end with their thread", () => {
    const tokens = createSessionTokens(createSecretBox(randomBytes(32)), {
      db: database(),
    });
    const { token } = tokens.mint({
      threadId: "thr_9",
      projectId: "proj_9",
      hostId: null,
      ttlMs: 600_000,
    });
    tokens.revokeThread("thr_9");
    expect(tokens.verify(token)).toBeNull();
    expect(tokens.listCli()).toEqual([]);
  });

  it("still accept a hostless token printed before they were stored, for the rest of its life only", () => {
    let now = 10_000_000;
    const box = createSecretBox(randomBytes(32));
    const before = createSessionTokens(box, { now: () => now });
    const old = before.mint({ ...HOSTLESS, ttlMs: CLI_TOKEN_TTL_MAX_MS }).token;
    now += 60_000;
    const db = database();
    const upgraded = createSessionTokens(box, { db, now: () => now });
    expect(upgraded.verify(old)).toMatchObject(HOSTLESS);
    expect(upgraded.listCli()).toEqual([]);

    now += 2 * 60 * 60_000;
    const unstored = before.mint({
      ...HOSTLESS,
      ttlMs: CLI_TOKEN_TTL_MAX_MS,
    }).token;
    expect(upgraded.verify(unstored)).toBeNull();
    expect(
      createSessionTokens(box, { db, now: () => now }).verify(unstored),
    ).toBeNull();
  });
});
