// Whether a person's next thread starts private (`defaults.private`), and what a tab says of one
// thread it is about to start (`threads.setDestination`), read when it is started.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadSummary } from "@bb-box/agents-protocol";
import { openNodeAppDatabase } from "@bb-box/agents-runtime/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MIGRATIONS, migrateAppDatabase } from "../src/app/schema.ts";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

let bb: TestDeployment;
type Said = { private: boolean };
type Current = { defaults: { private: boolean } };

beforeAll(async () => {
  bb = await createTestDeployment();
  await bb.person("ada");
  await bb.person("eve");
});
afterAll(() => bb.close());

describe("whether a person's next thread starts private", () => {
  it("is no until they choose, and then what they chose", async () => {
    const privately = async (who: string) =>
      (await bb.api<Current>(who, "GET", "/api/v1/users/me")).defaults.private;
    expect(await privately("ada")).toBe(false);
    await bb.api("ada", "PATCH", "/api/v1/users/me/defaults", {
      private: true,
    });
    expect(await privately("ada")).toBe(true);
    // Somebody else's choice is their own.
    expect(await privately("eve")).toBe(false);
    // A thread started without saying is what they chose.
    const thread = await bb.api<ThreadSummary>(
      "ada",
      "POST",
      "/api/v1/threads",
      {},
    );
    expect(thread.private).toBe(true);
    await bb.api("ada", "PATCH", "/api/v1/users/me/defaults", {
      private: false,
    });
    expect(await privately("ada")).toBe(false);
    expect((await bb.request(null, "GET", "/api/v1/users/me")).status).toBe(
      401,
    );
    // Where a person started is gone, and nothing is left to answer for it.
    expect(
      (await bb.request("ada", "GET", "/api/v1/users/me/home")).status,
    ).toBe(404);
  });
});

describe("whether a thread about to be started is private", () => {
  it("is what was said for its first message, and nothing once a thread of that id is made", async () => {
    const path = "/api/v1/threads/thr_draft_1/destination";
    expect(
      await bb.api<Said>("ada", "PUT", path, {
        private: true,
        messageId: "msg_a",
      }),
    ).toEqual({
      private: true,
    });
    // Another tab's start of the same draft says its own.
    await bb.api("ada", "PUT", path, { private: false, messageId: "msg_b" });
    expect(await bb.api<Said>("ada", "GET", `${path}?messageId=msg_a`)).toEqual(
      { private: true },
    );
    expect(
      (await bb.api<Said>("ada", "GET", `${path}?messageId=msg_b`)).private,
    ).toBe(false);
    // A command's statement is apart from any message's.
    expect(
      (await bb.api<Said>("ada", "GET", `${path}?command=true`)).private,
    ).toBe(false);
    // Nobody else reads it.
    expect(
      (await bb.api<Said>("eve", "GET", `${path}?messageId=msg_a`)).private,
    ).toBe(false);

    await bb.api<ThreadSummary>("ada", "POST", "/api/v1/threads", {
      id: "thr_draft_1",
    });
    expect(
      (await bb.api<Said>("ada", "GET", `${path}?messageId=msg_a`)).private,
    ).toBe(false);
  });

  it("needs the start it is for", async () => {
    const path = "/api/v1/threads/thr_draft_2/destination";
    expect(
      (await bb.request("ada", "PUT", path, { private: true })).status,
    ).toBe(400);
    expect(
      await bb.api<Said>("ada", "PUT", path, { private: true, command: true }),
    ).toEqual({
      private: true,
    });
    expect(await bb.api<Said>("ada", "GET", `${path}?command=true`)).toEqual({
      private: true,
    });
  });
});

describe("what the protocol front kept of where people start", () => {
  it("is carried over when the app's tables are brought up to date, as whether they start private", async () => {
    const { app } = openNodeAppDatabase(
      join(mkdtempSync(join(tmpdir(), "dc-home-")), "app.sqlite"),
    );
    // Up to just before the migration that carries it over (the one that made the home columns).
    const before = MIGRATIONS.findIndex((step) =>
      step.some((sql) => sql.includes("ADD COLUMN home_workspace_id")),
    );
    await migrateAppDatabase(app, before);
    await app.run(
      "CREATE TABLE IF NOT EXISTS agents_front (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    );
    await app.run(
      "INSERT INTO agents_front (key, value) VALUES (?, ?), (?, ?), (?, ?), (?, ?)",
      "people:home:ada",
      JSON.stringify({ workspaceId: "ws_team", private: true }),
      "people:home:eve",
      JSON.stringify({ workspaceId: null, private: false }),
      "settings:ada",
      JSON.stringify({ workspaceId: "not a home" }),
      "people:place:ada:thr:m:msg",
      JSON.stringify({ workspaceId: "ws_team", private: false }),
    );
    await app.run(
      "INSERT INTO agents_user_settings (user_id, default_model) VALUES ('eve', 'm')",
    );
    await migrateAppDatabase(app);
    const rows = await app.all<{
      user_id: string;
      default_private: number | null;
    }>(
      "SELECT user_id, default_private FROM agents_user_settings ORDER BY user_id",
    );
    expect(rows).toEqual([
      { user_id: "ada", default_private: 1 },
      { user_id: "eve", default_private: null },
    ]);
  });
});

describe("what a person wrote, counted by the hour", () => {
  type Activity = { since: number; hours: [number, number][] };
  const total = (activity: Activity) =>
    activity.hours.reduce((sum, [, count]) => sum + count, 0);

  it("counts each message they send themselves, in the hour it was sent, and only for them", async () => {
    const before = total(
      await bb.api<Activity>("ada", "GET", "/api/v1/users/me/activity"),
    );
    const thread = await bb.api<ThreadSummary>(
      "ada",
      "POST",
      "/api/v1/threads",
      {
        text: "counted",
      },
    );
    await bb.api("ada", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "and this one",
      requestId: "activity-1",
    });
    // The same message delivered twice is taken once, and counted once.
    await bb.api("ada", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "and this one",
      requestId: "activity-1",
    });
    const after = await bb.api<Activity>(
      "ada",
      "GET",
      "/api/v1/users/me/activity",
    );
    expect(total(after) - before).toBe(2);
    const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    expect(after.hours.at(-1)![0]).toBeLessThanOrEqual(hour);
    expect(after.hours.at(-1)![0] % 3_600_000).toBe(0);
    expect(
      total(await bb.api<Activity>("eve", "GET", "/api/v1/users/me/activity")),
    ).toBe(0);
    // Asked from after now, nothing; asked from long ago, a year and a little at most.
    const later = await bb.api<Activity>(
      "ada",
      "GET",
      `/api/v1/users/me/activity?since=${Date.now() + 7_200_000}`,
    );
    expect(later.hours).toEqual([]);
    const long = await bb.api<Activity>(
      "ada",
      "GET",
      "/api/v1/users/me/activity?since=0",
    );
    expect(long.since).toBeGreaterThan(Date.now() - 401 * 86_400_000);
  });
});
