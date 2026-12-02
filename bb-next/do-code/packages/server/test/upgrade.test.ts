// A server with Channels started on data that main's server left: the app database at main's
// version (no channel columns, no `paused`, no `docode_channel_people`) and workspaces whose
// actors have no channel tables. The data is made here and then taken back to main's schema, so
// that the rows are real ones; the whole check against main's own server was made by hand
// (~/.do-code/channels/legacy-check on bee).
import { existsSync, mkdtempSync, readdirSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Channel, ChannelMessage, ThreadState, ThreadSummary } from "@do-code/protocol"
import { afterEach, describe, expect, it } from "vitest"
import { MIGRATIONS } from "../src/app/schema.ts"
import { createTestDeployment, type TestDeployment } from "../src/testing.ts"

/** The app database's version on main before Channels: the two from the first of theirs on. */
const MAIN_VERSION = MIGRATIONS.findIndex((migration) =>
  migration.some((sql) => sql.includes("ADD COLUMN channel_id")),
)

const settled = (state: ThreadState) =>
  !state.busy && state.status === "idle" && state.messages.at(-1)?.role === "assistant"

let bb: TestDeployment | undefined
afterEach(async () => {
  await bb?.close()
  bb = undefined
})

async function deployment(dataDir: string, loaded?: string[]): Promise<TestDeployment> {
  bb = await createTestDeployment({
    dataDir,
    ...(loaded === undefined
      ? {}
      : {
          threadHost: (host) => {
            loaded.push(host.name)
            return host
          },
        }),
  })
  for (const id of ["sawyer", "maya"]) await bb.person(id)
  return bb
}

/** Take a closed deployment's databases back to what main's server would have left. */
function backToMain(dataDir: string): void {
  const app = new DatabaseSync(join(dataDir, "app.sqlite"))
  app.exec(`
    DROP INDEX docode_threads_by_channel;
    ALTER TABLE docode_threads DROP COLUMN channel_id;
    ALTER TABLE docode_threads DROP COLUMN channel_kind;
    ALTER TABLE docode_threads DROP COLUMN channel_name;
    ALTER TABLE docode_threads DROP COLUMN channel_message_id;
    ALTER TABLE docode_threads DROP COLUMN paused;
    ALTER TABLE docode_user_settings DROP COLUMN others_steer;
    DROP TABLE docode_channel_people;
    ALTER TABLE docode_user_settings DROP COLUMN picture;
    DROP TABLE docode_user_pictures;
  `)
  app
    .prepare("UPDATE docode_meta SET value = ? WHERE key = 'schema_version'")
    .run(String(MAIN_VERSION))
  app.close()
  const workspaces = join(dataDir, "workspaces")
  for (const file of readdirSync(workspaces).filter((name) => name.endsWith(".sqlite"))) {
    const db = new DatabaseSync(join(workspaces, file))
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'docode_channel%'",
      )
      .all() as { name: string }[]
    for (const { name } of tables) db.exec(`DROP TABLE ${name}`)
    db.close()
  }
}

describe("a server with Channels on main's data", () => {
  it("migrates once, and lists, opens and runs the threads as they were, waking none", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "docode-upgrade-"))
    const first = await deployment(dataDir)
    const team = (
      await first.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", { name: "Harbor" })
    ).id
    const sent = await first.api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${team}/invitations`,
      { who: ["maya@example.com"] },
    )
    const key = sent.invitations[0]!.link.split("/").at(-1)!
    await first.api("maya", "POST", `/api/v1/workspaces/invitation/${key}/accept`)
    const start = async (who: string, text: string, more: Record<string, unknown> = {}) => {
      const thread = await first.api<ThreadSummary>(who, "POST", "/api/v1/threads", {
        text,
        ...more,
      })
      return { id: thread.id, state: await first.follow(who, thread.id, settled) }
    }
    const solo = await start("sawyer", "my own thread")
    const shared = await start("sawyer", "a team thread", { workspaceId: team })
    const hidden = await start("sawyer", "a private team thread", {
      workspaceId: team,
      private: true,
    })
    await first.api("sawyer", "POST", `/api/v1/threads/${shared.id}/settle`, { settled: true })
    // The team's actor has made its tables, which main's would not have.
    await first.api("maya", "POST", "/api/v1/ops/channels.list", { workspaceId: team })
    const list = async (who: string, query: string) =>
      (await bb!.api<{ threads: ThreadSummary[] }>(who, "GET", `/api/v1/threads?${query}`)).threads
    const lists = async () => ({
      sawyer: await list("sawyer", "scope=inbox"),
      maya: await list("maya", "scope=inbox"),
      team: await list("maya", `workspaceId=${team}`),
    })
    const before = await lists()
    await first.close()
    backToMain(dataDir)

    const loaded: string[] = []
    await deployment(dataDir, loaded)
    const version = async () =>
      (await bb!.platform.db.get<{ value: string }>(
        "SELECT value FROM docode_meta WHERE key = 'schema_version'",
      ))!.value
    const after = await lists()
    expect(await version()).toBe(String(MIGRATIONS.length))
    expect(after).toEqual(before)
    expect(after.team.map((one) => one.id)).not.toContain(hidden.id)
    for (const one of [...after.sawyer, ...after.maya]) {
      expect(one.channel).toBeUndefined()
      expect(one.paused).toBeUndefined()
    }
    // Starting and listing woke no thread.
    expect(loaded).toEqual([])

    // Opened as they were, and they run.
    for (const { id, state } of [solo, shared, hidden]) {
      const now = await bb!.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${id}/state`)
      expect(now.messages).toEqual(state.messages)
    }
    expect((await bb!.request("maya", "GET", `/api/v1/threads/${hidden.id}/state`)).status).toBe(
      404,
    )
    await bb!.api("sawyer", "POST", `/api/v1/threads/${solo.id}/messages`, {
      text: "after the upgrade",
      requestId: "after",
    })
    await bb!.follow("sawyer", solo.id, (state) => settled(state) && state.messages.length === 4)
    await bb!.api("sawyer", "POST", `/api/v1/threads/${shared.id}/settle`, { settled: false })

    // The team's actor makes its tables again, and a mention there starts a session.
    const place = await bb!.api<Channel>("sawyer", "POST", "/api/v1/ops/channels.create", {
      workspaceId: team,
      name: "general",
    })
    await bb!.api<ChannelMessage>("maya", "POST", "/api/v1/ops/channels.post", {
      workspaceId: team,
      channelId: place.id,
      text: "@Agent hello",
    })
    const session = (await list("maya", "scope=inbox")).find((one) => one.channel !== undefined)
    expect(session?.channel).toMatchObject({ id: place.id, name: "general" })
    await bb!.close()

    // Started again, nothing is migrated twice.
    await deployment(dataDir)
    expect(await version()).toBe(String(MIGRATIONS.length))
    expect((await list("maya", "scope=inbox")).map((one) => one.id)).toContain(session!.id)
    expect(existsSync(join(dataDir, "threads", `${solo.id}.sqlite`))).toBe(true)
  }, 60_000)

  it("has migrated before anything is asked of it, so that a thread woken at the start reads the new tables", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "docode-upgrade-"))
    const first = await deployment(dataDir)
    await first.close()
    bb = undefined
    backToMain(dataDir)

    bb = await createTestDeployment({ dataDir })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const app = new DatabaseSync(join(dataDir, "app.sqlite"), { readOnly: true })
    const version = app.prepare("SELECT value FROM docode_meta WHERE key = 'schema_version'").get()
    app.close()
    expect(version).toEqual({ value: String(MIGRATIONS.length) })
  })
})
