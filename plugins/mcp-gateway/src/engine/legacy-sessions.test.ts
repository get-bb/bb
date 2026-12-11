import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import {
  LEGACY_SESSION_MIGRATIONS,
  createLegacySessionStore,
  initializeClient,
} from "./legacy-sessions.js";

function store(limit?: number) {
  const db = new Database(":memory:");
  for (const statement of LEGACY_SESSION_MIGRATIONS) db.exec(statement);
  return { db, sessions: createLegacySessionStore(db, limit) };
}

const record = (lastUsed: number) => ({
  tokenId: "tok_a",
  viewKey: JSON.stringify({ kind: "aggregate" }),
  protocolVersion: "2025-11-25",
  capabilities: { elicitation: { form: {} } },
  clientInfo: { name: "claude-code", version: "2.1.0" },
  lastUsed,
});

describe("the stored legacy sessions", () => {
  it("keeps what the client declared under a hash of the session id, never the id", () => {
    const { db, sessions } = store();
    const id = "9f0c1d2e-3b4a-4c5d-8e6f-7a8b9c0d1e2f";
    sessions.save(id, record(1));
    expect(sessions.find(id)).toEqual(record(1));
    expect(sessions.find("another-id")).toBeNull();
    const dump = JSON.stringify(
      db.prepare("SELECT * FROM legacy_sessions").all(),
    );
    expect(dump).not.toContain(id);
    sessions.touch(id, 5);
    expect(sessions.find(id)?.lastUsed).toBe(5);
    sessions.drop(id);
    expect(sessions.find(id)).toBeNull();
  });

  it("keeps at most the limit, dropping the least recently used, and sweeps idle ones", () => {
    const { db, sessions } = store(3);
    for (let at = 1; at <= 5; at += 1) sessions.save(`s${at}`, record(at));
    const count = () =>
      (
        db.prepare("SELECT COUNT(*) AS n FROM legacy_sessions").get() as {
          n: number;
        }
      ).n;
    expect(count()).toBe(3);
    expect(sessions.find("s1")).toBeNull();
    expect(sessions.find("s2")).toBeNull();
    expect(sessions.find("s5")).not.toBeNull();
    sessions.sweep(5);
    expect(count()).toBe(1);
    expect(sessions.find("s5")).not.toBeNull();
  });

  it("records only a well-formed, bounded initialize", () => {
    expect(
      initializeClient({
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "x", version: "1" },
      }),
    ).toEqual({ capabilities: {}, clientInfo: { name: "x", version: "1" } });
    expect(initializeClient({ capabilities: {} })).toBeNull();
    expect(
      initializeClient({
        capabilities: { big: "x".repeat(20_000) },
        clientInfo: {},
      }),
    ).toBeNull();
  });
});
