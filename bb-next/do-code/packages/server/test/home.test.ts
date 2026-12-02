// Where a person's next thread is started (`users.home`), and what a tab says of where one
// thread it is about to start lives (`threads.setDestination`), read when it is started.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadSummary } from "@do-code/protocol";
import { openNodeAppDatabase } from "@do-code/runtime/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MIGRATIONS, migrateAppDatabase } from "../src/app/schema.ts";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

let bb: TestDeployment;
let team: { id: string };
let other: { id: string };
type Home = { home: { workspaceId: string | null; private: boolean } };

beforeAll(async () => {
  bb = await createTestDeployment();
  await bb.person("ada");
  await bb.person("eve");
  team = await bb.api<{ id: string }>("ada", "POST", "/api/v1/workspaces", { name: "Harbor" });
  other = await bb.api<{ id: string }>("eve", "POST", "/api/v1/workspaces", { name: "Elsewhere" });
});
afterAll(() => bb.close());

describe("where a person's next thread is started", () => {
  it("is their own workspace until they choose, and then what they chose", async () => {
    expect(await bb.api<Home>("ada", "GET", "/api/v1/users/me/home")).toEqual({
      home: { workspaceId: null, private: false },
    });
    const chosen = { workspaceId: team.id, private: true };
    expect(await bb.api<Home>("ada", "PUT", "/api/v1/users/me/home", chosen)).toEqual({
      home: chosen,
    });
    expect(await bb.api<Home>("ada", "GET", "/api/v1/users/me/home")).toEqual({ home: chosen });
    // Somebody else's choice is their own.
    expect((await bb.api<Home>("eve", "GET", "/api/v1/users/me/home")).home.workspaceId).toBeNull();
    await bb.api("ada", "PUT", "/api/v1/users/me/home", { workspaceId: null });
    expect(await bb.api<Home>("ada", "GET", "/api/v1/users/me/home")).toEqual({
      home: { workspaceId: null, private: false },
    });
  });

  it("cannot be a workspace they are not in", async () => {
    expect(
      (await bb.request("ada", "PUT", "/api/v1/users/me/home", { workspaceId: other.id })).status,
    ).toBe(404);
    expect((await bb.request(null, "GET", "/api/v1/users/me/home")).status).toBe(401);
    expect((await bb.request("ada", "GET", "/api/do-code/people/home")).status).toBe(404);
  });
});

describe("where a thread about to be started lives", () => {
  it("is what was said for its first message, and nothing once a thread of that id is made", async () => {
    const said = { workspaceId: team.id, private: true };
    const path = "/api/v1/threads/thr_draft_1/destination";
    expect(await bb.api<Home>("ada", "PUT", path, { ...said, messageId: "msg_a" })).toEqual({
      home: said,
    });
    // Another tab's start of the same draft says its own.
    await bb.api("ada", "PUT", path, { workspaceId: null, messageId: "msg_b" });
    expect(await bb.api<Home>("ada", "GET", `${path}?messageId=msg_a`)).toEqual({ home: said });
    expect(
      (await bb.api<Home>("ada", "GET", `${path}?messageId=msg_b`)).home.workspaceId,
    ).toBeNull();
    // A command's statement is apart from any message's.
    expect((await bb.api<Home>("ada", "GET", `${path}?command=true`)).home.workspaceId).toBeNull();
    // Nobody else reads it.
    expect(
      (await bb.api<Home>("eve", "GET", `${path}?messageId=msg_a`)).home.workspaceId,
    ).toBeNull();

    await bb.api<ThreadSummary>("ada", "POST", "/api/v1/threads", {
      id: "thr_draft_1",
      workspaceId: team.id,
    });
    expect(
      (await bb.api<Home>("ada", "GET", `${path}?messageId=msg_a`)).home.workspaceId,
    ).toBeNull();
  });

  it("needs the start it is for, and a workspace of theirs", async () => {
    const path = "/api/v1/threads/thr_draft_2/destination";
    expect((await bb.request("ada", "PUT", path, { workspaceId: team.id })).status).toBe(400);
    expect(
      (await bb.request("ada", "PUT", path, { workspaceId: other.id, messageId: "m" })).status,
    ).toBe(404);
    const said = { workspaceId: team.id, private: false };
    expect(await bb.api<Home>("ada", "PUT", path, { ...said, command: true })).toEqual({
      home: said,
    });
    expect(await bb.api<Home>("ada", "GET", `${path}?command=true`)).toEqual({ home: said });
  });
});

describe("what the protocol front kept of where people start", () => {
  it("is carried over when the app's tables are brought up to date", async () => {
    const { app } = openNodeAppDatabase(
      join(mkdtempSync(join(tmpdir(), "dc-home-")), "app.sqlite"),
    );
    // Up to just before the migration that carries it over (the one that made the home columns).
    const before = MIGRATIONS.findIndex((step) =>
      step.some((sql) => sql.includes("ADD COLUMN home_workspace_id")),
    );
    await migrateAppDatabase(app, before);
    await app.run(
      "CREATE TABLE IF NOT EXISTS docode_front (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    );
    await app.run(
      "INSERT INTO docode_front (key, value) VALUES (?, ?), (?, ?), (?, ?), (?, ?)",
      "people:home:ada",
      JSON.stringify({ workspaceId: "ws_team", private: true }),
      "people:home:eve",
      JSON.stringify({ workspaceId: null, private: false }),
      "settings:ada",
      JSON.stringify({ workspaceId: "not a home" }),
      "people:place:ada:thr:m:msg",
      JSON.stringify({ workspaceId: "ws_team", private: false }),
    );
    await app.run("INSERT INTO docode_user_settings (user_id, default_model) VALUES ('eve', 'm')");
    await migrateAppDatabase(app);
    const rows = await app.all<{
      user_id: string;
      home_workspace_id: string | null;
      home_private: number | null;
    }>(
      "SELECT user_id, home_workspace_id, home_private FROM docode_user_settings ORDER BY user_id",
    );
    expect(rows).toEqual([
      { user_id: "ada", home_workspace_id: "ws_team", home_private: 1 },
      { user_id: "eve", home_workspace_id: null, home_private: null },
    ]);
  });
});

describe("what a person wrote, counted by the hour", () => {
  type Activity = { since: number; hours: [number, number][] };
  const total = (activity: Activity) => activity.hours.reduce((sum, [, count]) => sum + count, 0);

  it("counts each message they send themselves, in the hour it was sent, and only for them", async () => {
    const before = total(await bb.api<Activity>("ada", "GET", "/api/v1/users/me/activity"));
    const thread = await bb.api<ThreadSummary>("ada", "POST", "/api/v1/threads", {
      text: "counted",
    });
    await bb.api("ada", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "and this one",
      requestId: "activity-1",
    });
    // The same message delivered twice is taken once, and counted once.
    await bb.api("ada", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "and this one",
      requestId: "activity-1",
    });
    const after = await bb.api<Activity>("ada", "GET", "/api/v1/users/me/activity");
    expect(total(after) - before).toBe(2);
    const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    expect(after.hours.at(-1)![0]).toBeLessThanOrEqual(hour);
    expect(after.hours.at(-1)![0] % 3_600_000).toBe(0);
    expect(total(await bb.api<Activity>("eve", "GET", "/api/v1/users/me/activity"))).toBe(0);
    // Asked from after now, nothing; asked from long ago, a year and a little at most.
    const later = await bb.api<Activity>(
      "ada",
      "GET",
      `/api/v1/users/me/activity?since=${Date.now() + 7_200_000}`,
    );
    expect(later.hours).toEqual([]);
    const long = await bb.api<Activity>("ada", "GET", "/api/v1/users/me/activity?since=0");
    expect(long.since).toBeGreaterThan(Date.now() - 401 * 86_400_000);
  });
});
