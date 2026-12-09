import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { describe, expect, it } from "vitest";
import { createConnection, getOwnerUserId, migrate } from "../src/index.js";
import { dropUsersSchema } from "./helpers/rewind.js";

describe("users migration", () => {
  it("makes the owner the creator of every thread, credential and person-sent queued message", () => {
    const db = createConnection(":memory:");
    try {
      migrate(db);
      dropUsersSchema(db);
      db.$client.exec(`
        INSERT INTO threads (id, project_id, provider_id, latest_attention_at, created_at, updated_at)
        VALUES ('thr_old', '${PERSONAL_PROJECT_ID}', 'codex', 1, 1, 1);
        INSERT INTO access_credentials (id, kind, label, token_hash, secure_only, origin, created_at, last_used_at, expires_at)
        VALUES ('acc_old', 'browser', 'Laptop', 'hash', 0, 'http://laptop', 1, 1, 2);
        INSERT INTO queued_thread_messages (id, thread_id, content, model, reasoning_level, permission_mode, service_tier, state, sort_key, created_at, updated_at)
        VALUES ('msg_person', 'thr_old', '[]', 'gpt-5', 'medium', 'full', 'default', 'queued', 'a', 1, 1);
        INSERT INTO queued_thread_messages (id, thread_id, system_notice, content, model, reasoning_level, permission_mode, service_tier, state, sort_key, created_at, updated_at)
        VALUES ('msg_notice', 'thr_old', 'child-finished', '[]', 'gpt-5', 'medium', 'full', 'default', 'queued', 'b', 1, 1);
      `);

      migrate(db);

      const ownerId = getOwnerUserId(db);
      expect(db.$client.prepare("SELECT id FROM users").all()).toEqual([
        { id: ownerId },
      ]);
      expect(
        db.$client
          .prepare(
            "SELECT created_by_user_id AS userId FROM threads WHERE id = 'thr_old'",
          )
          .get(),
      ).toEqual({ userId: ownerId });
      expect(
        db.$client
          .prepare(
            "SELECT user_id AS userId FROM access_credentials WHERE id = 'acc_old'",
          )
          .get(),
      ).toEqual({ userId: ownerId });
      expect(
        db.$client
          .prepare(
            "SELECT id, sender_user_id AS userId FROM queued_thread_messages ORDER BY id",
          )
          .all(),
      ).toEqual([
        { id: "msg_notice", userId: null },
        { id: "msg_person", userId: ownerId },
      ]);
      expect(db.$client.pragma("foreign_key_check")).toEqual([]);
    } finally {
      db.$client.close();
    }
  });
});
