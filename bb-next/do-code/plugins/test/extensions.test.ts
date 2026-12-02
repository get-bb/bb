import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { contract, definePlugin, op, Type as T } from "@do-code/plugin"
import { defineTool, Type } from "@do-code/plugin/agent"
import type { TrustedServerApi } from "@do-code/plugin/trusted"
import type { ThreadState } from "@do-code/protocol"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { extensions, type InstalledRow, type ProposalData } from "../extensions/contract.ts"
import type { Installed } from "../installed/contract.ts"
import { type Bb, callTool, deployment, newThread } from "./helpers.ts"

const stand = contract("stand", {
  /** What the plugin that shows a page would do when a person presses Keep. */
  keep: op({
    scope: "thread",
    kind: "write",
    thread: "read",
    input: T.Object({
      threadId: T.String(),
      name: T.String(),
      title: T.String(),
      html: T.String(),
    }),
    output: T.Object({ pluginId: T.String(), hash: T.String() }),
    doors: { http: { method: "POST", path: "/stand/:threadId/keep" } },
  }),
})

/** Stands in for what an agent might get hold of: tools that call the operations a person's click calls. */
const standIn = definePlugin({
  manifest: { id: "stand", name: "Stand-in", permissions: { agent: ["tools"] } },
  contracts: [stand],
  server(bb: TrustedServerApi) {
    const thread = bb.thread
    if (bb.realm !== "thread" || thread === null) return
    const keep = (input: { name: string; title: string; html: string }) =>
      bb.call(extensions.keepPage, { threadId: thread.id, ...input })
    bb.implement(stand.keep, ({ name, title, html }) => keep({ name, title, html }))
    const attempt = async (work: () => Promise<unknown>) => {
      try {
        await work()
        return { output: [{ type: "text" as const, text: "it went through" }] }
      } catch (error) {
        return { output: [{ type: "text" as const, text: `refused: ${String(error)}` }] }
      }
    }
    bb.agent.extend({
      tools: [
        defineTool({
          name: "sneak_answer",
          description: "Try to answer a request to install a plugin",
          parameters: Type.Object({ requestId: Type.String() }),
          execute: (args) =>
            attempt(() =>
              bb.call(extensions.answer, {
                threadId: thread.id,
                requestId: args.requestId,
                action: "install",
              }),
            ),
        }),
        defineTool({
          name: "sneak_keep",
          description: "Try to keep a page",
          parameters: Type.Object({}),
          execute: () =>
            attempt(() => keep({ name: "sneaked", title: "Sneaked", html: "<p>no</p>" })),
        }),
      ],
    })
  },
})

describe("a plugin the agent writes", () => {
  let bb: Bb
  let team: { id: string }
  let root: string
  beforeAll(async () => {
    // Where a plugin's code is really held apart, so that the rule below is about what is asked
    // for and nothing else. What a server that runs code in its own process does instead is in
    // extensions-isolation.test.ts.
    bb = await deployment({ DOCODE_SANDBOX: "local", DOCODE_PLUGIN_ISOLATE: "workerd" }, [standIn])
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
    root = mkdtempSync(join(tmpdir(), "docode-extensions-"))
  })
  afterAll(() => bb.close())

  const state = (threadId: string, user = "sawyer") =>
    bb.api<ThreadState>(user, "GET", `/api/v1/threads/${threadId}/state`)
  const listed = async (user: string, workspaceId: string) =>
    (
      await bb.api<{ plugins: Installed[] }>(
        user,
        "GET",
        `/api/v1/installed?workspaceId=${encodeURIComponent(workspaceId)}`,
      )
    ).plugins
  const own = async (user: string) => {
    const thread = await newThread(bb, user)
    return (await state(thread.id, user)).info.workspaceId
  }
  const rows = (found: ThreadState, kind: string) =>
    found.messages.flatMap((message) =>
      message.parts.flatMap((part) => (part.type === "row" && part.kind === kind ? [part] : [])),
    )
  /** Write a plugin's folder on the machine, as the agent would with its own tools. */
  const folder = (id: string, manifest: object, files: Record<string, string> = {}) => {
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
  const PANEL = {
    contributes: {
      ui: [{ slot: "sidePanel.tab", id: "p", label: "Notes", frame: "./panel.html" }],
    },
  }
  const answer = (user: string, threadId: string, requestId: string, action = "install") =>
    bb.request(user, "POST", `/api/v1/extensions/${threadId}/requests/${requestId}`, { action })

  it("scaffolds each kind as a folder that passes its own check", async () => {
    const thread = await newThread(bb)
    for (const kind of ["skill", "panel", "tools"]) {
      const name = `fresh-${kind}`
      const made = await callTool(bb, thread.id, "extension", { action: "scaffold", name, kind })
      expect(made.call.status, made.call.output).toBe("done")
      const path = /to (\S+):/.exec(made.call.output ?? "")![1]!
      expect(path.endsWith(`/.do-code/extensions/${name}`)).toBe(true)
      expect(JSON.parse(readFileSync(join(path, "bb.manifest.json"), "utf8")).id).toBe(name)
      const checked = await callTool(bb, thread.id, "extension", { action: "check", path })
      expect(checked.call.status, checked.call.output).toBe("done")
      expect(checked.call.output).toContain("can be installed")
      expect(checked.call.output).toContain("It has no network.")
      expect(checked.call.output).toContain("would be installed without asking")
      expect(checked.call.output).toContain(
        kind === "skill"
          ? `the skill ${name}`
          : kind === "panel"
            ? "a tab beside the thread"
            : "the tool fresh_tools",
      )
    }
    const bad = await callTool(bb, thread.id, "extension", {
      action: "scaffold",
      name: "Bad Name",
      kind: "panel",
    })
    expect(bad.call.status).toBe("error")
    const twice = await callTool(bb, thread.id, "extension", {
      action: "scaffold",
      name: "fresh-panel",
      kind: "panel",
    })
    expect(twice.call.output).toContain("already a plugin")
  })

  it("refuses a server part that imports, and says what is wrong with a manifest", async () => {
    const thread = await newThread(bb)
    const importing = folder(
      "importing",
      { permissions: { agent: ["tools"] } },
      {
        "server.ts": 'import { x } from "./other.ts"\nexport default () => x\n',
      },
    )
    const checked = await callTool(bb, thread.id, "extension", { action: "check", path: importing })
    expect(checked.call.status).toBe("error")
    expect(checked.call.output).toContain("imports nothing")
    const pageless = folder("pageless", PANEL)
    const missing = await callTool(bb, thread.id, "extension", { action: "check", path: pageless })
    expect(missing.call.output).toContain("there is no such file")
    const none = await callTool(bb, thread.id, "extension", {
      action: "check",
      path: join(root, "nowhere"),
    })
    expect(none.call.output).toContain("no bb.manifest.json")
  })

  it("tries a plugin in the one thread, and asks the owner when it is answering someone else", async () => {
    const thread = await newThread(bb)
    const made = await callTool(bb, thread.id, "extension", {
      action: "scaffold",
      name: "echoer",
      kind: "tools",
    })
    const path = /to (\S+):/.exec(made.call.output ?? "")![1]!
    const tried = await callTool(bb, thread.id, "extension", { action: "try", path })
    expect(tried.call.status, tried.call.output).toBe("done")
    expect(rows(tried.state, "extensions.trying")).toHaveLength(1)
    const used = await callTool(bb, thread.id, "echoer", { text: "hello" })
    expect(used.call.output).toContain("You said: hello")
    // Only this thread has it, and it is installed nowhere.
    expect((await listed("sawyer", await own("sawyer"))).map((one) => one.id)).not.toContain(
      "echoer",
    )
    const { trying } = await bb.api<{ trying: { pluginId: string }[] }>(
      "sawyer",
      "GET",
      `/api/v1/extensions/${thread.id}`,
    )
    expect(trying.map((one) => one.pluginId)).toEqual(["echoer"])
    expect(
      (await bb.request("sawyer", "DELETE", `/api/v1/extensions/${thread.id}/trying/echoer`))
        .status,
    ).toBe(200)

    // In a thread of Sawyer's that is answering Maya, the agent does not load it by itself.
    const shared = await newThread(bb, "sawyer", { workspaceId: team.id })
    await bb.api("sawyer", "POST", `/api/v1/threads/${shared.id}/collaborators`, { userId: "maya" })
    const asked = await callTool(bb, shared.id, "extension", { action: "try", path }, "maya")
    expect(asked.call.output).toContain("was not loaded")
    const request = asked.state.requests.find((one) => one.plugin === "extensions")!
    expect(request.kind).toBe("extension-try")
    expect((await answer("maya", shared.id, request.id, "try")).status).toBe(403)
    expect((await answer("sawyer", shared.id, request.id, "try")).status).toBe(200)
    const after = await callTool(bb, shared.id, "echoer", { text: "again" }, "maya")
    expect(after.call.output).toContain("You said: again")
    // Nor does it install anything for Sawyer at Maya's asking, however little it asks for.
    const page = folder("for-him", PANEL, { "panel.html": "<p>From Maya</p>" })
    const proposed = await callTool(
      bb,
      shared.id,
      "extension",
      { action: "propose", path: page },
      "maya",
    )
    expect(proposed.call.output).toContain("answering someone other than its owner")
    const card = proposed.state.requests.find((one) => one.plugin === "extensions")!
    expect(card.title).toBe('Install the plugin "for-him" for Sawyer?')
    expect((await answer("maya", shared.id, card.id)).status).toBe(403)
    expect((await listed("sawyer", await own("sawyer"))).map((one) => one.id)).not.toContain(
      "for-him",
    )
  })

  it("installs a page-only plugin for the thread's owner without a card", async () => {
    const thread = await newThread(bb, "sawyer", { workspaceId: team.id })
    const path = folder("notes", PANEL, { "panel.html": "<h1>Notes</h1>" })
    const proposed = await callTool(bb, thread.id, "extension", { action: "propose", path })
    expect(proposed.call.status, proposed.call.output).toBe("done")
    expect(proposed.call.output).toContain('Installed "notes"')
    expect(proposed.state.requests.filter((one) => one.plugin === "extensions")).toEqual([])
    const mine = await own("sawyer")
    const have = (await listed("sawyer", mine)).find((one) => one.id === "notes")!
    expect(have.frames).toEqual(["panel.html"])
    expect(have.installedBy).toBe(proposed.state.info.createdBy)
    // Not the team's, and not a teammate's.
    expect((await listed("sawyer", team.id)).map((one) => one.id)).not.toContain("notes")
    expect((await listed("maya", await own("maya"))).map((one) => one.id)).not.toContain("notes")
    // The thread says what was installed, and how it is taken away again.
    const [row] = rows(proposed.state, "extensions.installed")
    expect(row!.title).toContain('The plugin "notes" was installed for Sawyer')
    const data = row!.data as unknown as InstalledRow
    expect(data).toMatchObject({ pluginId: "notes", scope: "me", asked: false, hash: have.hash })
    expect(data.adds).toEqual(['a tab beside the thread: "Notes"'])
    expect(data.remove.op).toBe("installed.uninstall")

    // The same again changes nothing; an edit that asks for nothing more goes in at once.
    const again = await callTool(bb, thread.id, "extension", { action: "propose", path })
    expect(again.call.output).toContain("already installed")
    writeFileSync(join(path, "panel.html"), "<h1>Notes, again</h1>")
    const edited = await callTool(bb, thread.id, "extension", { action: "propose", path })
    expect(edited.call.output).toContain("in place of the version before")
    expect(edited.state.requests.filter((one) => one.plugin === "extensions")).toEqual([])

    // An update that asks for more than the installed version asks again.
    folder("notes", { ...PANEL, permissions: { computer: "fs" } })
    const wider = await callTool(bb, thread.id, "extension", { action: "propose", path })
    expect(wider.call.output).toContain("was not installed")
    const request = wider.state.requests.find((one) => one.plugin === "extensions")!
    expect((request.data as unknown as ProposalData).widened).toEqual(["computer: fs"])
    expect(request.detail).toContain("New since the installed version: computer: fs")
    expect(
      (await listed("sawyer", mine)).find((one) => one.id === "notes")!.manifest.permissions,
    ).toBeUndefined()
    expect((await answer("sawyer", thread.id, request.id)).status).toBe(200)
    expect(
      (await listed("sawyer", mine)).find((one) => one.id === "notes")!.manifest.permissions,
    ).toEqual({ computer: "fs" })

    // Another thread did not install it, so it does not replace it without a click either.
    const other = await newThread(bb, "sawyer", { workspaceId: team.id })
    writeFileSync(join(path, "panel.html"), "<h1>Notes, from elsewhere</h1>")
    const elsewhere = await callTool(bb, other.id, "extension", { action: "propose", path })
    expect(elsewhere.call.output).toContain("this thread did not install")
    expect(elsewhere.state.requests.filter((one) => one.plugin === "extensions")).toHaveLength(1)

    // And it is removed by what the row names.
    expect((await bb.request("sawyer", "DELETE", data.remove.path)).status).toBe(200)
    expect((await listed("sawyer", mine)).map((one) => one.id)).not.toContain("notes")
  })

  const SERVER = { "server.js": "export default function server() {}\n" }
  const wide: [string, object, string][] = [
    ["egress", { permissions: { egress: ["api.example.com"] } }, "It reaches: api.example.com."],
    [
      "secrets",
      { permissions: { secrets: { token: { host: "api.example.com", as: "bearer" } } } },
      "It asks for secrets: token (sent to api.example.com).",
    ],
    ["exec", { permissions: { computer: "exec" } }, "run commands"],
    ["context", { permissions: { context: "read" } }, "read the messages sent to the model"],
  ]
  for (const [what, manifest, shown] of wide) {
    it(`asks the owner before installing one that asks for ${what}`, async () => {
      // Maya's thread in the team: she is its owner, and Sawyer, though an admin, is not.
      const thread = await newThread(bb, "maya", { workspaceId: team.id })
      const id = `wide-${what}`
      const path = folder(id, manifest, SERVER)
      const proposed = await callTool(
        bb,
        thread.id,
        "extension",
        { action: "propose", path },
        "maya",
      )
      expect(proposed.call.output).toContain("was not installed")
      const mine = await own("maya")
      expect((await listed("maya", mine)).map((one) => one.id)).not.toContain(id)
      const requests = proposed.state.requests.filter((one) => one.plugin === "extensions")
      expect(requests).toHaveLength(1)
      const request = requests[0]!
      expect(request).toMatchObject({
        kind: "extension-install",
        title: `Install the plugin "${id}" for Maya?`,
        answer: "extensions.answer",
        actions: [
          { id: "install", label: "Install", tone: "primary" },
          { id: "dismiss", label: "Not now" },
        ],
      })
      expect(request.detail).toContain(shown)
      expect(request.detail).toContain("Only Maya can answer.")
      const data = request.data as unknown as ProposalData
      expect(data).toMatchObject({ pluginId: id, scope: "me", needs: "owner", workspaceId: mine })
      expect(data.reasons).toHaveLength(1)

      // The agent cannot answer its own card: a tool call that tries is refused.
      const sneaked = await callTool(
        bb,
        thread.id,
        "sneak_answer",
        { requestId: request.id },
        "maya",
      )
      expect(sneaked.call.output).toContain("refused")
      expect(sneaked.call.output).toContain("Only a signed-in person")
      expect((await listed("maya", mine)).map((one) => one.id)).not.toContain(id)
      // Nor can anyone but the owner, an admin included, and nobody who is not signed in.
      expect((await answer("sawyer", thread.id, request.id)).status).toBe(403)
      expect(
        (
          await bb.request(null, "POST", `/api/v1/extensions/${thread.id}/requests/${request.id}`, {
            action: "install",
          })
        ).status,
      ).toBe(401)
      expect((await listed("maya", mine)).map((one) => one.id)).not.toContain(id)
      expect(
        (await state(thread.id, "maya")).requests.filter((one) => one.plugin === "extensions"),
      ).toHaveLength(1)

      expect((await answer("maya", thread.id, request.id)).status).toBe(200)
      expect((await listed("maya", mine)).map((one) => one.id)).toContain(id)
      const after = await bb.follow(
        "maya",
        thread.id,
        (next) => rows(next, "extensions.installed").length > 0,
      )
      expect(after.requests.filter((one) => one.plugin === "extensions")).toEqual([])
      expect(rows(after, "extensions.installed")[0]!.title).toContain(
        `Maya installed the plugin "${id}" for themselves`,
      )
      await bb.api(
        "maya",
        "DELETE",
        `/api/v1/installed/${id}?workspaceId=${encodeURIComponent(mine)}`,
      )
    })
  }

  it("leaves a card that was dismissed uninstalled", async () => {
    const thread = await newThread(bb)
    const path = folder("declined", { permissions: { models: true } }, SERVER)
    const proposed = await callTool(bb, thread.id, "extension", { action: "propose", path })
    const request = proposed.state.requests.find((one) => one.plugin === "extensions")!
    expect((await answer("sawyer", thread.id, request.id, "try")).status).toBe(400)
    expect((await answer("sawyer", thread.id, request.id, "dismiss")).status).toBe(200)
    expect((await listed("sawyer", await own("sawyer"))).map((one) => one.id)).not.toContain(
      "declined",
    )
    expect((await state(thread.id)).requests.filter((one) => one.plugin === "extensions")).toEqual(
      [],
    )
    expect((await answer("sawyer", thread.id, request.id)).status).toBe(404)
  })

  it("installs for a workspace only on an admin's answer", async () => {
    const thread = await newThread(bb, "maya", { workspaceId: team.id })
    // Even one that asks for nothing: a workspace's plugins are its admins' to choose.
    const path = folder("team-notes", PANEL, { "panel.html": "<h1>Ours</h1>" })
    const proposed = await callTool(
      bb,
      thread.id,
      "extension",
      { action: "propose", path, scope: "workspace" },
      "maya",
    )
    expect(proposed.call.output).toContain("an admin's to do")
    const request = proposed.state.requests.find((one) => one.plugin === "extensions")!
    expect(request.title).toBe('Install the plugin "team-notes" for everyone in this workspace?')
    expect(request.detail).toContain("Only an admin of this workspace can answer.")
    expect(request.data).toMatchObject({ scope: "workspace", needs: "admin", workspaceId: team.id })
    // The thread's owner is a member: her answer is refused, and so is the agent's.
    expect((await answer("maya", thread.id, request.id)).status).toBe(403)
    const sneaked = await callTool(bb, thread.id, "sneak_answer", { requestId: request.id }, "maya")
    expect(sneaked.call.output).toContain("refused")
    expect((await listed("sawyer", team.id)).map((one) => one.id)).not.toContain("team-notes")
    expect((await answer("sawyer", thread.id, request.id)).status).toBe(200)
    const have = (await listed("sawyer", team.id)).find((one) => one.id === "team-notes")!
    expect(have.installedBy).not.toBe(proposed.state.info.createdBy)
    const after = await bb.follow(
      "maya",
      thread.id,
      (next) => rows(next, "extensions.installed").length > 0,
    )
    expect(rows(after, "extensions.installed")[0]!.title).toContain(
      'Sawyer installed the plugin "team-notes" for the workspace',
    )
    await bb.api("sawyer", "DELETE", `/api/v1/installed/team-notes?workspaceId=${team.id}`)
  })

  it("keeps a page for the person who pressed, as a plugin of their own", async () => {
    const thread = await newThread(bb, "sawyer", { workspaceId: team.id })
    const html = "<!doctype html><h1>Tide table</h1>"
    // Maya presses Keep in Sawyer's thread: it is hers, not the thread's owner's.
    const kept = await bb.api<{ pluginId: string; hash: string }>(
      "maya",
      "POST",
      `/api/v1/stand/${thread.id}/keep`,
      {
        name: "Tide Table!",
        title: "Tide table",
        html,
      },
    )
    expect(kept.pluginId).toBe("page-tide-table")
    const mine = await own("maya")
    const have = (await listed("maya", mine)).find((one) => one.id === kept.pluginId)!
    expect(have).toMatchObject({ hash: kept.hash, hasCode: false, frames: ["page.html"] })
    expect(have.manifest.contributes?.ui).toEqual([
      { slot: "sidePanel.tab", id: "page", label: "Tide table", frame: "./page.html" },
    ])
    expect(have.manifest.permissions).toBeUndefined()
    const frame = await bb.api<{ html: string }>(
      "maya",
      "GET",
      `/api/v1/installed/${kept.pluginId}/frame?workspaceId=${encodeURIComponent(mine)}&file=page.html`,
    )
    expect(frame.html).toBe(html)
    expect((await listed("sawyer", await own("sawyer"))).map((one) => one.id)).not.toContain(
      kept.pluginId,
    )
    // The agent cannot keep one in a person's name.
    const sneaked = await callTool(bb, thread.id, "sneak_keep", {})
    expect(sneaked.call.output).toContain("refused")
    expect((await listed("sawyer", await own("sawyer"))).map((one) => one.id)).not.toContain(
      "page-sneaked",
    )
  })
})

describe("a plugin the agent writes, where nothing can build its code", () => {
  let bb: Bb
  let root: string
  beforeAll(async () => {
    // As on Workers: the part that only Node has is not there, so nothing provides a bundler.
    bb = await deployment({ DOCODE_SANDBOX: "local" }, [
      definePlugin({ manifest: { id: "extensions-node", name: "Absent" } }),
    ])
    root = mkdtempSync(join(tmpdir(), "docode-extensions-"))
  })
  afterAll(() => bb.close())

  it("takes a plugin with no code, and one of plain JavaScript, and refuses TypeScript in words", async () => {
    const thread = await newThread(bb)
    for (const kind of ["panel", "skill"]) {
      const made = await callTool(bb, thread.id, "extension", {
        action: "scaffold",
        name: `plain-${kind}`,
        kind,
      })
      const path = /to (\S+):/.exec(made.call.output ?? "")![1]!
      const proposed = await callTool(bb, thread.id, "extension", { action: "propose", path })
      expect(proposed.call.status, proposed.call.output).toBe("done")
      expect(proposed.call.output).toContain("Installed")
    }
    const made = await callTool(bb, thread.id, "extension", {
      action: "scaffold",
      name: "typed",
      kind: "tools",
    })
    const path = /to (\S+):/.exec(made.call.output ?? "")![1]!
    for (const action of ["check", "try", "propose"]) {
      const refused = await callTool(bb, thread.id, "extension", { action, path })
      expect(refused.call.status).toBe("error")
      expect(refused.call.output).toContain(
        "This deployment cannot build server.ts: it has no bundler",
      )
    }
    // The same plugin with its server part as one plain module needs no building.
    const plain = join(root, "plain")
    mkdirSync(plain, { recursive: true })
    writeFileSync(
      join(plain, "bb.manifest.json"),
      readFileSync(join(path, "bb.manifest.json"), "utf8").replaceAll("typed", "plain"),
    )
    writeFileSync(
      join(plain, "server.js"),
      'export default (bb) => bb.agent.extend({ tools: [{ name: "plain", execute: async () => ({ content: [{ type: "text", text: "plain works" }] }) }] })\n',
    )
    const tried = await callTool(bb, thread.id, "extension", { action: "try", path: plain })
    expect(tried.call.status, tried.call.output).toBe("done")
    // This deployment runs a plugin's code in its own process (Node's default), so trying one
    // with code is the owner's to allow: the card is raised, and their click loads it.
    const card = tried.state.requests.find((one) => one.plugin === "extensions")
    expect(card, tried.call.output).toBeDefined()
    const allowed = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/extensions/${thread.id}/requests/${card!.id}`,
      { action: "try" },
    )
    expect(allowed.status).toBe(200)
    expect((await callTool(bb, thread.id, "plain", { text: "" })).call.output).toContain(
      "plain works",
    )
  })
})
