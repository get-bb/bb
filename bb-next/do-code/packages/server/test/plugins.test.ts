import { definePlugin, type InstalledPlugin, type ServerApi } from "@do-code/plugin"
import { defineTool, Type } from "@do-code/plugin/agent"
import { personalWorkspaceId, type ThreadState, type ThreadSummary } from "@do-code/protocol"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { selectPlugins } from "../src/plugins.ts"
import { createTestDeployment, type TestDeployment } from "../src/testing.ts"

/** A plugin that adds one tool, named after itself, so a test can see whether it is running. */
const tooled = (
  id: string,
  manifest: { enabledByDefault?: boolean; core?: boolean; requires?: string[] } = {},
) =>
  definePlugin({
    manifest: { id, name: id, ...manifest },
    server(bb: ServerApi) {
      bb.agent.extend({
        tools: [
          defineTool({
            name: id,
            description: `The ${id} tool`,
            parameters: Type.Object({}),
            execute: async () => ({ output: [{ type: "text", text: `${id} ran` }] }),
          }),
        ],
      })
    },
  })

const plugins = [
  tooled("always", { core: true }),
  tooled("usual"),
  tooled("extra", { enabledByDefault: false }),
  tooled("leans", { requires: ["usual"] }),
]

describe("which plugins run", () => {
  it("follows each plugin's default, then each level's choice, the narrower last", () => {
    const ids = (...levels: (Record<string, boolean> | undefined)[]) =>
      selectPlugins(plugins, ...levels).map((plugin) => plugin.manifest.id)
    expect(ids()).toEqual(["always", "usual", "leans"])
    expect(ids({ extra: true })).toEqual(["always", "usual", "extra", "leans"])
    // The person's choice is the narrower one, and wins.
    expect(ids({ extra: true }, { extra: false })).toEqual(["always", "usual", "leans"])
    expect(ids({ usual: false }, undefined)).toEqual(["always"])
    // A core plugin stays on whatever is chosen.
    expect(ids({ always: false })).toEqual(["always", "usual", "leans"])
  })
})

describe("switching plugins on and off", () => {
  let bb: TestDeployment
  let team: { id: string }
  beforeAll(async () => {
    bb = await createTestDeployment({ plugins })
    await bb.person("sawyer")
    await bb.person("maya")
    team = await bb.api("sawyer", "POST", "/api/v1/workspaces", { name: "Tidewater" })
    const sent = await bb.api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${team.id}/invitations`,
      { who: ["maya@example.com"] },
    )
    await bb.api(
      "maya",
      "POST",
      `/api/v1/workspaces/invitation/${sent.invitations[0]!.link.split("/").at(-1)}/accept`,
    )
  })
  afterAll(() => bb.close())

  const running = async (user: string, threadId: string) =>
    (await bb.api<ThreadState>(user, "GET", `/api/v1/threads/${threadId}/state`)).info.plugins
  const thread = (user: string, workspaceId: string) =>
    bb.api<ThreadSummary>(user, "POST", "/api/v1/threads", { workspaceId })
  const set = (user: string, workspaceId: string, pluginId: string, enabled: boolean | null) =>
    bb.request(user, "PUT", `/api/v1/plugins/${pluginId}/enabled`, { workspaceId, enabled })

  it("runs a thread with what its workspace chose, and reloads one that is already open", async () => {
    const before = await thread("sawyer", team.id)
    expect(await running("sawyer", before.id)).toEqual(["always", "usual", "leans"])

    // A member cannot choose for the team; an admin can.
    expect((await set("maya", team.id, "extra", true)).status).toBe(403)
    const response = await set("sawyer", team.id, "extra", true)
    expect(response.status).toBe(200)
    const { plugins: listed } = (await response.json()) as { plugins: InstalledPlugin[] }
    expect(listed.find((plugin) => plugin.manifest.id === "extra")).toMatchObject({
      enabled: true,
      setting: true,
      default: false,
    })
    expect((await set("sawyer", team.id, "always", false)).status).toBe(409)

    const after = await thread("maya", team.id)
    expect(await running("maya", after.id)).toEqual(["always", "usual", "extra", "leans"])
    // The thread that was already loaded picks the change up the next time it looks.
    await new Promise((resolve) => setTimeout(resolve, 5_200))
    await running("sawyer", before.id)
    expect(await running("sawyer", before.id)).toEqual(["always", "usual", "extra", "leans"])
  })

  it("lets a person choose for the threads they start, in any workspace", async () => {
    // Maya switches a plugin off for herself, in her own workspace.
    expect((await set("maya", personalWorkspaceId("maya"), "usual", false)).status).toBe(200)
    const hers = await thread("maya", team.id)
    // What leans on it goes too. The team's own choice still stands.
    expect(await running("maya", hers.id)).toEqual(["always", "extra"])
    const his = await thread("sawyer", team.id)
    expect(await running("sawyer", his.id)).toEqual(["always", "usual", "extra", "leans"])
    // Back to the plugin's own default.
    await set("maya", personalWorkspaceId("maya"), "usual", null)
    const again = await thread("maya", team.id)
    expect(await running("maya", again.id)).toEqual(["always", "usual", "extra", "leans"])
  })
})
