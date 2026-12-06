import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSecretBox } from "./secrets.js";
import {
  ROTATION_GRACE_MS,
  SESSION_TOKEN_PREFIX,
  TOKEN_MIGRATIONS,
  createSessionTokens,
} from "./tokens.js";

const SUBJECT = { threadId: "thr_1", projectId: "proj_1", hostId: "host_1" };

function database(): Database.Database {
  const db = new Database(":memory:");
  for (const statement of TOKEN_MIGRATIONS) db.exec(statement);
  return db;
}

describe("session tokens", () => {
  it("names the thread, project and machine it was minted for", () => {
    const tokens = createSessionTokens(createSecretBox(randomBytes(32)));
    const token = tokens.mint({ ...SUBJECT, ttlMs: 600_000 });
    expect(token.startsWith(SESSION_TOKEN_PREFIX)).toBe(true);
    expect(tokens.verify(token)).toMatchObject(SUBJECT);
    expect(
      tokens.verify(
        tokens.mint({
          threadId: null,
          projectId: null,
          hostId: null,
          ttlMs: 60_000,
        }),
      ),
    ).toMatchObject({ threadId: null, projectId: null, hostId: null });
  });

  it("refuses expired, altered and foreign tokens", () => {
    let now = 1_000;
    const box = createSecretBox(randomBytes(32));
    const tokens = createSessionTokens(box, { now: () => now });
    const token = tokens.mint({ ...SUBJECT, ttlMs: 500 });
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
