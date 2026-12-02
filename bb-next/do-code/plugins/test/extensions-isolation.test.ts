import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { ThreadState } from "@do-code/protocol"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { ProposalData } from "../extensions/contract.ts"
import { NOT_ISOLATED, whyAPersonIsAsked } from "../extensions/sensitive.ts"
import {
  type Installed,
  type IsolateProvider,
  isolatedProvider,
  runsIsolated,
} from "../installed/contract.ts"
import { nodeInstalledPlugin } from "../installed/node.ts"
import { type Bb, callTool, deployment, newThread } from "./helpers.ts"

/** What a plugin's server part adds to the one slot, for the environment it is started with. */
const providedBy = (env: Record<string, string>): IsolateProvider => {
  const added: IsolateProvider[] = []
  const server = nodeInstalledPlugin.server as (bb: never) => void
  server({
    env,
    add: (_slot: unknown, value: IsolateProvider) => added.push(value),
    onDispose: () => {},
  } as never)
  expect(added).toHaveLength(1)
  return added[0]!
}

describe("whether a deployment says an installed plugin's code is held apart", () => {
  it("is so on Node only with workerd, and never for a provider that does not say", () => {
    expect(runsIsolated(providedBy({}))).toBe(false)
    expect(runsIsolated(providedBy({ DOCODE_PLUGIN_ISOLATE: "process" }))).toBe(false)
    expect(runsIsolated(providedBy({ DOCODE_PLUGIN_ISOLATE: "workerd" }))).toBe(true)
    // One nobody vouched for, and a deployment with nowhere to run code at all.
    expect(runsIsolated(() => ({ invoke: async () => null }))).toBe(false)
    expect(runsIsolated(null)).toBe(false)
    expect(runsIsolated(isolatedProvider(() => ({ invoke: async () => null })))).toBe(true)
  })

  it("lets code through unasked only where it is, and what has no code anywhere", () => {
    const code = "export default () => {}"
    expect(whyAPersonIsAsked({ manifest: {}, code }, true)).toEqual([])
    expect(whyAPersonIsAsked({ manifest: {}, code }, false)).toEqual([NOT_ISOLATED])
    expect(whyAPersonIsAsked({ manifest: {} }, false)).toEqual([])
    // A server part that is there is code, even an empty one.
    expect(whyAPersonIsAsked({ manifest: {}, code: "" }, false)).toEqual([NOT_ISOLATED])
    // What is asked for is counted wherever it runs, and beside the other reason.
    const wide = { permissions: { egress: ["api.example.com"] } }
    expect(whyAPersonIsAsked({ manifest: wide, code }, true)).toEqual([
      "it reaches the network: api.example.com",
    ])
    expect(whyAPersonIsAsked({ manifest: wide }, false)).toEqual([
      "it reaches the network: api.example.com",
    ])
    expect(whyAPersonIsAsked({ manifest: wide, code }, false)).toEqual([
      NOT_ISOLATED,
      "it reaches the network: api.example.com",
    ])
  })
})

const TOOLS = {
  permissions: { agent: ["tools"] },
  contributes: {
    tools: [{ name: "hello", description: "Says hello", parameters: { type: "object" } }],
  },
}
const SERVER = {
  "server.js":
    'export default (bb) => bb.agent.extend({ tools: [{ name: "hello", execute: async () => ({ content: [{ type: "text", text: "hello from the plugin" }] }) }] })\n',
}
const PANEL = {
  contributes: { ui: [{ slot: "sidePanel.tab", id: "p", label: "Notes", frame: "./panel.html" }] },
}

for (const [where, env, isolated] of [
  ["in its own process, which is Node's default", {}, false],
  ["in workerd", { DOCODE_PLUGIN_ISOLATE: "workerd" }, true],
] as const) {
  describe(`a plugin the agent proposes for its thread's owner, where the server runs plugin code ${where}`, () => {
    let bb: Bb
    let root: string
    beforeAll(async () => {
      bb = await deployment({ DOCODE_SANDBOX: "local", ...env })
      root = mkdtempSync(join(tmpdir(), "docode-isolation-"))
    })
    afterAll(() => bb.close())

    const folder = (id: string, manifest: object, files: Record<string, string>) => {
      const dir = join(root, id)
      for (const [file, text] of Object.entries({
        "bb.manifest.json": JSON.stringify({ id, name: id, runtime: "portable", ...manifest }),
        ...files,
      })) {
        mkdirSync(dirname(join(dir, file)), { recursive: true })
        writeFileSync(join(dir, file), text)
      }
      return dir
    }
    const mine = async (threadId: string) => {
      const { info } = await bb.api<ThreadState>(
        "sawyer",
        "GET",
        `/api/v1/threads/${threadId}/state`,
      )
      const { plugins } = await bb.api<{ plugins: Installed[] }>(
        "sawyer",
        "GET",
        `/api/v1/installed?workspaceId=${encodeURIComponent(info.workspaceId)}`,
      )
      return plugins.map((one) => one.id)
    }
    const cards = (state: ThreadState) =>
      state.requests.filter((one) => one.plugin === "extensions")

    it(
      isolated
        ? "installs one with code that asks for nothing sensitive, without asking"
        : "asks the owner before installing one with code, though it asks for nothing sensitive",
      async () => {
        const thread = await newThread(bb)
        const path = folder("hello", TOOLS, SERVER)
        const checked = await callTool(bb, thread.id, "extension", { action: "check", path })
        const proposed = await callTool(bb, thread.id, "extension", { action: "propose", path })
        expect(proposed.call.status, proposed.call.output).toBe("done")
        if (isolated) {
          expect(checked.call.output).toContain("runs sandboxed")
          expect(checked.call.output).toContain("would be installed without asking")
          expect(proposed.call.output).toContain('Installed "hello"')
          expect(proposed.call.output).toContain("it runs sandboxed")
          expect(cards(proposed.state)).toEqual([])
          expect(await mine(thread.id)).toContain("hello")
          return
        }
        expect(checked.call.output).not.toContain("runs sandboxed")
        expect(checked.call.output).toContain(`would ask a person first, because ${NOT_ISOLATED}`)
        expect(proposed.call.output).toContain('"hello" was not installed')
        expect(proposed.call.output).toContain(NOT_ISOLATED)
        expect(await mine(thread.id)).not.toContain("hello")
        const [card] = cards(proposed.state)
        expect(card).toMatchObject({
          kind: "extension-install",
          title: 'Install the plugin "hello" for Sawyer?',
        })
        expect((card!.data as unknown as ProposalData).reasons).toEqual([NOT_ISOLATED])
        // It is the owner's click that installs it, as with any wider one.
        const answered = await bb.request(
          "sawyer",
          "POST",
          `/api/v1/extensions/${thread.id}/requests/${card!.id}`,
          { action: "install" },
        )
        expect(answered.status).toBe(200)
        expect(await mine(thread.id)).toContain("hello")
      },
    )

    it(
      isolated
        ? "tries one with code in the owner's own thread without asking"
        : "asks the owner before trying one with code, since trying it is running it in the server",
      async () => {
        const thread = await newThread(bb)
        const path = folder("hello-tried", TOOLS, SERVER)
        const tried = await callTool(bb, thread.id, "extension", { action: "try", path })
        expect(tried.call.status, tried.call.output).toBe("done")
        if (isolated) {
          expect(tried.call.output).toContain("is loaded into this thread only, sandboxed")
          expect(cards(tried.state)).toEqual([])
          return
        }
        expect(tried.call.output).toContain('"hello-tried" was not loaded')
        expect(tried.call.output).toContain(NOT_ISOLATED)
        const [card] = cards(tried.state)
        expect(card).toBeDefined()
        expect((card!.data as unknown as ProposalData).reasons).toEqual([NOT_ISOLATED])
        // The owner's click loads it, as their click installs one.
        const answered = await bb.request(
          "sawyer",
          "POST",
          `/api/v1/extensions/${thread.id}/requests/${card!.id}`,
          { action: "try" },
        )
        expect(answered.status).toBe(200)
      },
    )

    it("tries one with no code at all without asking", async () => {
      const thread = await newThread(bb)
      const path = folder("pages-tried", PANEL, { "panel.html": "<h1>Notes</h1>" })
      const tried = await callTool(bb, thread.id, "extension", { action: "try", path })
      expect(tried.call.status, tried.call.output).toBe("done")
      expect(tried.call.output).toContain("is loaded into this thread only, with no code to run")
      expect(cards(tried.state)).toEqual([])
    })

    it("installs one with no code at all without asking", async () => {
      const thread = await newThread(bb)
      const path = folder("pages-only", PANEL, { "panel.html": "<h1>Notes</h1>" })
      const checked = await callTool(bb, thread.id, "extension", { action: "check", path })
      expect(checked.call.output).toContain("would be installed without asking")
      const proposed = await callTool(bb, thread.id, "extension", { action: "propose", path })
      expect(proposed.call.status, proposed.call.output).toBe("done")
      expect(proposed.call.output).toContain('Installed "pages-only"')
      expect(proposed.call.output).toContain("it has no code to run")
      expect(cards(proposed.state)).toEqual([])
      expect(await mine(thread.id)).toContain("pages-only")
    })

    it("asks the owner before installing one that reaches the network, with or without code", async () => {
      const thread = await newThread(bb)
      const wide = { permissions: { egress: ["api.example.com"] } }
      for (const [id, manifest, files] of [
        [
          "wide-code",
          { ...TOOLS, permissions: { ...TOOLS.permissions, ...wide.permissions } },
          SERVER,
        ],
        ["wide-pages", { ...PANEL, ...wide }, { "panel.html": "<h1>Notes</h1>" }],
      ] as const) {
        const path = folder(id, manifest, files)
        const proposed = await callTool(bb, thread.id, "extension", { action: "propose", path })
        expect(proposed.call.output).toContain(`"${id}" was not installed`)
        const card = cards(proposed.state).find(
          (one) => (one.data as unknown as ProposalData).pluginId === id,
        )!
        expect((card.data as unknown as ProposalData).reasons).toEqual([
          ...(isolated || id === "wide-pages" ? [] : [NOT_ISOLATED]),
          "it reaches the network: api.example.com",
        ])
        expect(await mine(thread.id)).not.toContain(id)
      }
    })
  })
}
