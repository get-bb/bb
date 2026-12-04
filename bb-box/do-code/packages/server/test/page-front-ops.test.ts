// What the protocol front, which runs in the page, asks of the gateway as the person: the web
// app's settings, whether they may write in a thread, whether their tab is in front, links to a
// thread's pictures and files, and their own uploads (DESIGN.md, "The seam").
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadSummary } from "@do-code/protocol";
import { openNodeAppDatabase } from "@do-code/runtime/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MIGRATIONS, migrateAppDatabase } from "../src/app/schema.ts";
import { readPageLink, linkSecret } from "../src/pages.ts";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

let bb: TestDeployment;
let thread: ThreadSummary;

const op = <T>(userId: string, name: string, input: unknown) =>
  bb.api<T>(userId, "POST", `/api/v1/ops/${name}`, input);
const status = async (userId: string | null, name: string, input: unknown) =>
  (await bb.request(userId, "POST", `/api/v1/ops/${name}`, input)).status;

beforeAll(async () => {
  bb = await createTestDeployment();
  await bb.person("ada");
  await bb.person("eve");
  // Hers alone: a private thread nobody is invited to.
  thread = await bb.api<ThreadSummary>("ada", "POST", "/api/v1/threads", {
    text: "hello",
    private: true,
  });
});
afterAll(() => bb.close());

describe("who a page is signed in as", () => {
  it("is the member the platform says, by the name and address it gives", async () => {
    expect(await op("ada", "users.current", {})).toMatchObject({
      id: "ada",
      name: "Ada",
      email: "ada@example.com",
      image: null,
    });
    // What the platform says next is what is answered: a new name.
    await bb.person("ada", "Ada L.");
    expect(await op("ada", "users.current", {})).toMatchObject({
      name: "Ada L.",
    });
    expect(await status(null, "users.current", {})).toBe(401);
  });
});

describe("the web app's settings", () => {
  it("are kept for each person as the app gave them, and nobody else's", async () => {
    expect(await op("ada", "users.appSettings", {})).toEqual({
      settings: null,
    });
    const settings = { defaultAutoPull: true, nested: { list: [1, "two"] } };
    expect(await op("ada", "users.saveAppSettings", { settings })).toEqual({
      ok: true,
    });
    expect(await op("ada", "users.appSettings", {})).toEqual({ settings });
    expect(await bb.api("ada", "GET", "/api/v1/users/me/app-settings")).toEqual(
      { settings },
    );
    expect(await op("eve", "users.appSettings", {})).toEqual({
      settings: null,
    });
    expect(await status(null, "users.appSettings", {})).toBe(401);
    expect(
      await status("ada", "users.saveAppSettings", {
        settings: "x".repeat(300_000),
      }),
    ).toBe(400);
  });

  it("are carried over from the front's own table, which goes", async () => {
    const { app } = openNodeAppDatabase(
      join(mkdtempSync(join(tmpdir(), "dc-settings-")), "app.sqlite"),
    );
    const before = MIGRATIONS.findIndex((step) =>
      step.some((sql) => sql.includes("app_settings")),
    );
    await migrateAppDatabase(app, before);
    await app.run(
      "INSERT INTO docode_front (key, value) VALUES (?, ?), (?, ?), (?, ?), (?, ?)",
      "settings:ada",
      JSON.stringify({ defaultAutoPull: true }),
      "settings:eve",
      "not json",
      "environment_id",
      "do-code-1234",
      "receipt:ada:cmd",
      JSON.stringify({ at: 1 }),
    );
    await app.run(
      "INSERT INTO docode_user_settings (user_id, default_model) VALUES ('ada', 'm')",
    );
    await migrateAppDatabase(app);
    expect(
      await app.all(
        "SELECT user_id, default_model, app_settings FROM docode_user_settings ORDER BY user_id",
      ),
    ).toEqual([
      {
        user_id: "ada",
        default_model: "m",
        app_settings: JSON.stringify({ defaultAutoPull: true }),
      },
    ]);
    expect(
      await app.get(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'docode_front'",
      ),
    ).toBeUndefined();
  });
});

describe("the web app's settings in Do Code's shape", () => {
  it("are carried over into Do Code's own, with what the app still has", async () => {
    const { app } = openNodeAppDatabase(
      join(mkdtempSync(join(tmpdir(), "dc-settings-")), "app.sqlite"),
    );
    const before = MIGRATIONS.findIndex((step) =>
      step.some((sql) => sql.includes("newThreadModel")),
    );
    await migrateAppDatabase(app, before);
    const oldSettings = (fields: Record<string, unknown>) =>
      JSON.stringify({
        favorites: null,
        responseStreamingMode: "paragraph",
        followUpBehavior: "steer",
        enableProviderUpdateChecks: false,
        defaultRuntimeMode: "full-access",
        compactIdleThreads: false,
        textGenerationModelSelection: { instanceId: "do-code", model: "m" },
        providerInstances: {
          "do-code": { driver: "do-code", enabled: true },
          codex: { driver: "codex", enabled: false },
        },
        ...fields,
      });
    await app.run(
      "INSERT INTO docode_user_settings (user_id, app_settings) VALUES (?, ?), (?, ?), (?, ?), (?, ?), (?, ?)",
      "ada",
      oldSettings({
        favorites: [
          { provider: "do-code", model: "anthropic/opus" },
          { provider: "codex", model: "gpt" },
          { provider: "do-code", model: "openai/sol" },
        ],
        defaultModelSelection: {
          instanceId: "do-code",
          model: "anthropic/opus",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
        followUpBehavior: "queue",
        responseStreamingMode: "turn",
        compactIdleThreads: true,
        defaultRuntimeMode: "approval-required",
      }),
      "bob",
      oldSettings({
        defaultModelSelection: { instanceId: "do-code", model: "openai/sol" },
      }),
      "cy",
      oldSettings({ defaultModelSelection: null }),
      "dee",
      oldSettings({}),
      "eve",
      JSON.stringify({ newThreadMode: "full-access" }),
    );
    await migrateAppDatabase(app);
    const rows = (
      await app.all<{ user_id: string; app_settings: string }>(
        "SELECT user_id, app_settings FROM docode_user_settings ORDER BY user_id",
      )
    ).map((row) => [row.user_id, JSON.parse(row.app_settings)]);
    const rest = {
      followUp: "steer",
      responseStreaming: "paragraph",
      compactIdleThreads: false,
      favoriteModels: [],
    };
    expect(Object.fromEntries(rows)).toEqual({
      ada: {
        newThreadModel: { model: "anthropic/opus", thinking: "high" },
        followUp: "queue",
        responseStreaming: "turn",
        compactIdleThreads: true,
        favoriteModels: ["anthropic/opus", "openai/sol"],
      },
      bob: { ...rest, newThreadModel: { model: "openai/sol" } },
      cy: { ...rest, newThreadModel: null },
      dee: rest,
      // The mode a new thread started in went with the threads' modes.
      eve: {},
    });
  });

  it("lose the threads' permission modes, and an agent let in up to one is let in to act", async () => {
    const { app } = openNodeAppDatabase(
      join(mkdtempSync(join(tmpdir(), "dc-modes-")), "app.sqlite"),
    );
    const step = MIGRATIONS.findIndex((sql) =>
      sql.some((one) => one.includes("DROP COLUMN runtime_mode")),
    );
    await migrateAppDatabase(app, step);
    const grant = (id: string, access: string) =>
      app.run(
        `INSERT INTO docode_mcp_grants (id, user_id, workspace_id, client_id, client_name, redirect_host,
           access, access_hash, access_expires_at, refresh_hash, refresh_expires_at, created_at)
         VALUES (?, 'ada', 'w', 'c', 'Claude', 'localhost', ?, ?, 0, ?, 0, 0)`,
        id,
        access,
        `a-${id}`,
        `r-${id}`,
      );
    await grant("g1", "approval-required");
    await grant("g2", "read-only");
    await grant("g3", "full-access");
    await migrateAppDatabase(app);
    expect(
      await app.all("SELECT id, access FROM docode_mcp_grants ORDER BY id"),
    ).toEqual([
      { id: "g1", access: "full-access" },
      { id: "g2", access: "read-only" },
      { id: "g3", access: "full-access" },
    ]);
    const columns = await app.all<{ name: string }>(
      "SELECT name FROM pragma_table_info('docode_threads')",
    );
    expect(columns.map((column) => column.name)).not.toContain("runtime_mode");
  });
});

describe("what a person may do in a thread", () => {
  it("says whether they may write in one they may read, and refuses one they may not", async () => {
    expect(await op("ada", "threads.access", { threadId: thread.id })).toEqual({
      writes: true,
    });
    expect(
      await bb.api("ada", "GET", `/api/v1/threads/${thread.id}/access`),
    ).toEqual({
      writes: true,
    });
    expect(await status("eve", "threads.access", { threadId: thread.id })).toBe(
      404,
    );
    expect(
      await status("ada", "threads.access", { threadId: "no-such-thread" }),
    ).toBe(404);
  });
});

describe("whether a person's tab is in front", () => {
  it("is kept only for someone with a device, and says whether they have one", async () => {
    expect(
      await op("ada", "push.attention", { looking: true, holder: "tab-1" }),
    ).toEqual({
      devices: false,
    });
    expect(
      await bb.platform.db.all("SELECT user_id FROM docode_push_attention"),
    ).toEqual([]);
    await bb.platform.db.run(
      `INSERT INTO docode_push_devices (endpoint, user_id, p256dh, auth, created_at)
       VALUES ('https://push.example.com/ada', 'ada', 'k', 'a', 1)`,
    );
    expect(
      await op("ada", "push.attention", { looking: true, holder: "tab-1" }),
    ).toEqual({
      devices: true,
    });
    expect(
      await bb.platform.db.all(
        "SELECT user_id, holder FROM docode_push_attention",
      ),
    ).toEqual([{ user_id: "ada", holder: "tab-1" }]);
  });
});

describe("links to what a page shows", () => {
  it("are signed for the person asking, for a thread they may read or an upload of their own", async () => {
    const secret = linkSecret(bb.platform);
    const picture = await op<{ url: string; expiresAt: number }>(
      "ada",
      "pages.link",
      {
        kind: "image",
        threadId: thread.id,
        id: `img0-4-${thread.id}msg`,
      },
    );
    const read = await readPageLink(
      secret,
      new URL(picture.url, "http://docode.test"),
      Date.now(),
    );
    expect(read).toMatchObject({
      kind: "image",
      threadId: thread.id,
      userId: "ada",
    });
    const upload = `u${"ab".repeat(16)}`;
    // One that is not there is given no link.
    expect(
      await status("ada", "pages.link", { kind: "upload", id: upload }),
    ).toBe(404);
    await bb.platform.uploads.put(`ada/${upload}`, new Uint8Array([1]), {
      contentType: "text/plain",
    });
    const uploaded = await op<{ url: string }>("ada", "pages.link", {
      kind: "upload",
      id: upload,
    });
    expect(
      await readPageLink(
        secret,
        new URL(uploaded.url, "http://docode.test"),
        Date.now(),
      ),
    ).toMatchObject({
      kind: "upload",
      id: upload,
      userId: "ada",
    });
    // Not for a thread they may not read, an upload under a thread, or a page of any other kind.
    expect(
      await status("eve", "pages.link", {
        kind: "image",
        threadId: thread.id,
        id: "x",
      }),
    ).toBe(404);
    expect(
      await status("ada", "pages.link", {
        kind: "upload",
        threadId: thread.id,
        id: upload,
      }),
    ).toBe(400);
    expect(await status("ada", "pages.link", { kind: "image", id: "x" })).toBe(
      400,
    );
    expect(
      await status("ada", "pages.link", {
        kind: "panel",
        threadId: thread.id,
        id: "x",
      }),
    ).toBe(400);
  });
});

describe("a person's uploads", () => {
  it("are posted to a place made for one, read back and forgotten by their person alone", async () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const place = await op<{ id: string; url: string; expiresAt: number }>(
      "ada",
      "uploads.place",
      {
        size: bytes.length,
        contentType: "image/png",
      },
    );
    expect(place.url.startsWith(`/api/v1/uploads/${place.id}?`)).toBe(true);
    // Kept as the type the place was made for, whatever the post says.
    const posted = (await bb.serve(
      new Request(`http://docode.test${place.url}`, {
        method: "POST",
        headers: { "content-type": "text/html" },
        body: bytes,
      }),
      null,
    ))!;
    expect(posted.status).toBe(204);
    expect(await op("ada", "uploads.about", { id: place.id })).toMatchObject({
      upload: { size: bytes.length, contentType: "image/png" },
    });
    expect(await op("ada", "uploads.read", { id: place.id })).toMatchObject({
      upload: { data: btoa(String.fromCharCode(...bytes)) },
    });
    expect(await op("eve", "uploads.about", { id: place.id })).toEqual({
      upload: null,
    });
    await op("eve", "uploads.delete", { id: place.id });
    expect(await op("ada", "uploads.about", { id: place.id })).not.toEqual({
      upload: null,
    });
    await op("ada", "uploads.delete", { id: place.id });
    expect(await op("ada", "uploads.about", { id: place.id })).toEqual({
      upload: null,
    });
    expect(await op("ada", "uploads.read", { id: "not-an-upload" })).toEqual({
      upload: null,
    });
  });
});
