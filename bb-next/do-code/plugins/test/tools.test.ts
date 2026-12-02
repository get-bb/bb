import type { ThreadState } from "@do-code/protocol"
import { personalWorkspaceId } from "@do-code/protocol"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { ApprovalRule, ListedTool, RulesState, ToolsList } from "../approvals/contract.ts"
import { connectorsPlugin, connectorToolName } from "../connectors/server.ts"
import { fakeMcp } from "./fake-mcp.ts"
import { type Bb, callTool, deployment, newThread, settled } from "./helpers.ts"

const ASKED = "needs a person's approval first"

const greeter = {
  manifest: {
    id: "greeter",
    name: "Greeter",
    description: "Says hello.",
    permissions: { agent: ["tools"] },
    contributes: {
      tools: [
        {
          name: "greet",
          description: "Greet someone",
          parameters: { type: "object", properties: { name: { type: "string" } } },
        },
      ],
    },
  },
  code: `export default function server(bb) {
  bb.agent.extend({
    tools: [{ name: "greet", execute: async (args) => ({ content: [{ type: "text", text: "Hello, " + args.name }] }) }],
  })
}
`,
}

describe("tools: a workspace's rules, a person's own, and off", () => {
  let bb: Bb
  let team: string
  let mcp: Awaited<ReturnType<typeof fakeMcp>>
  let ids: Record<string, string>
  beforeAll(async () => {
    bb = await deployment(
      {
        DOCODE_SANDBOX: "local",
        DOCODE_ALLOW_PRIVATE_HOSTS: "1",
        DOCODE_BASE_URL: "http://docode.test",
      },
      [connectorsPlugin],
    )
    ids = { sawyer: (await bb.person("sawyer")).id, maya: (await bb.person("maya")).id }
    team = (await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", { name: "Reef" }))
      .id
    const sent = await bb.api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${team}/invitations`,
      { who: ["maya@example.com"] },
    )
    const key = sent.invitations[0]!.link.split("/").at(-1)!
    await bb.api("maya", "POST", `/api/v1/workspaces/invitation/${key}/accept`)
    mcp = await fakeMcp({ token: "t" })
  })
  afterAll(async () => {
    await bb.close()
    await mcp.close()
  })

  const workspaceRules = (
    user: string,
    rules: Record<string, ApprovalRule>,
    locked?: Record<string, boolean>,
  ) =>
    bb.request(user, "PUT", "/api/v1/approvals/rules", {
      workspaceId: team,
      rules,
      ...(locked === undefined ? {} : { locked }),
    })
  const ownRules = (user: string, rules: Record<string, ApprovalRule>) =>
    bb.request(user, "PUT", "/api/v1/approvals/rules", { scope: "personal", rules })
  const reset = async () => {
    await workspaceRules(
      "sawyer",
      { "tool:bash": "allow", "tool:files": "allow", "tool:greet": "allow" },
      { "tool:bash": false },
    )
    for (const user of ["sawyer", "maya"]) await ownRules(user, { "tool:bash": "allow" })
  }
  const bash = (threadId: string, user: string, word: string) =>
    callTool(bb, threadId, "bash", { command: `echo ${word}` }, user)
  const list = (user: string, query: string) =>
    bb.api<ToolsList>(user, "GET", `/api/v1/tools?${query}`)
  const find = (listing: ToolsList, name: string) =>
    listing.groups
      .flatMap((group) => group.tools.map((tool) => ({ ...tool, source: group.source })))
      .find((tool) => tool.name === name)
  let sent = 0
  const offered = async (threadId: string, user: string) => {
    const before = (await bb.api<ThreadState>(user, "GET", `/api/v1/threads/${threadId}/state`))
      .messages.length
    await bb.api(user, "POST", `/api/v1/threads/${threadId}/messages`, {
      text: "/tools",
      requestId: `offered-${++sent}`,
    })
    const state = await bb.follow(
      user,
      threadId,
      (next) => settled(next) && next.messages.length > before + 1,
    )
    const text = state.messages
      .at(-1)!
      .parts.flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("")
    return text.replace("The tools offered: ", "").split(", ")
  }

  it("lets only an admin set a workspace's rules, and anyone their own", async () => {
    const refused = await workspaceRules("maya", { "tool:bash": "ask" })
    expect(refused.status).toBe(403)
    expect(await refused.text()).toContain("Only an admin")
    expect((await workspaceRules("sawyer", { "tool:bash": "ask" })).status).toBe(200)
    const mine = await ownRules("maya", { "tool:bash": "ask" })
    expect(mine.status).toBe(200)
    expect(await mine.json()).toMatchObject({ scope: "personal", rules: { "tool:bash": "ask" } })
    // A person's own rules are kept in their own workspace, and asked for there.
    const elsewhere = await bb.request("maya", "PUT", "/api/v1/approvals/rules", {
      workspaceId: team,
      scope: "personal",
      rules: { "tool:bash": "ask" },
    })
    expect(elsewhere.status).toBe(400)
    // The workspace's are not changed by them.
    const kept = await bb.api<RulesState>(
      "maya",
      "GET",
      `/api/v1/approvals/rules?workspaceId=${team}`,
    )
    expect(kept).toMatchObject({ scope: "workspace", rules: { "tool:bash": "ask" }, locked: [] })
    await reset()
  })

  it("asks in my thread for my own rule, and not in a teammate's", async () => {
    await ownRules("maya", { "tool:bash": "ask" })
    const mine = await newThread(bb, "maya", { workspaceId: team })
    const theirs = await newThread(bb, "sawyer", { workspaceId: team })
    const asked = await bash(mine.id, "maya", "mine")
    expect(asked.call.output).toContain(ASKED)
    expect(asked.state.requests).toHaveLength(1)
    expect((await bash(theirs.id, "sawyer", "theirs")).call.output).toContain("theirs")
    // It goes with the person: their thread in their own workspace asks too.
    const home = await newThread(bb, "maya")
    expect((await bash(home.id, "maya", "home")).call.output).toContain(ASKED)
    // It is still theirs after everything was unloaded.
    await bb.evict()
    const later = await newThread(bb, "maya", { workspaceId: team })
    expect((await bash(later.id, "maya", "later")).call.output).toContain(ASKED)
    await reset()
  })

  it("holds the workspace's rule as the ceiling: my own cannot loosen it, and can tighten it", async () => {
    await workspaceRules("sawyer", { "tool:bash": "ask" })
    await ownRules("maya", { "tool:bash": "allow" })
    const thread = await newThread(bb, "maya", { workspaceId: team })
    expect((await bash(thread.id, "maya", "loose")).call.output).toContain(ASKED)
    await ownRules("maya", { "tool:bash": "deny" })
    const strict = await newThread(bb, "maya", { workspaceId: team })
    const refused = await bash(strict.id, "maya", "strict")
    expect(refused.call.output).toContain("switched off")
    expect(refused.state.requests).toEqual([])
    await reset()
  })

  it("ignores my own rule where the workspace's is locked", async () => {
    await workspaceRules("sawyer", { "tool:bash": "allow" }, { "tool:bash": true })
    await ownRules("maya", { "tool:bash": "off" })
    const thread = await newThread(bb, "maya", { workspaceId: team })
    expect((await bash(thread.id, "maya", "locked")).call.output).toContain("locked")
    const line = find(await list("maya", `threadId=${thread.id}`), "bash")
    expect(line).toMatchObject({
      workspaceRule: "allow",
      personalRule: "off",
      effective: "allow",
      locked: true,
    })
    // The commands plugin's `bash` stands in place of the plain one: the thread lists it once.
    const listed = await list("maya", `threadId=${thread.id}`)
    const names = listed.groups.flatMap((group) => group.tools.map((tool) => tool.name))
    expect(names.filter((name) => name === "bash")).toEqual(["bash"])
    expect(await offered(thread.id, "maya")).toContain("bash")
    // Unlocked, the person's own holds again.
    await workspaceRules("sawyer", {}, { "tool:bash": false })
    expect(await offered(thread.id, "maya")).not.toContain("bash")
    await reset()
  })

  it("does not offer the model a tool that is off, and refuses a call that comes anyway", async () => {
    const thread = await newThread(bb, "maya", { workspaceId: team })
    expect(await offered(thread.id, "maya")).toEqual(expect.arrayContaining(["bash", "read"]))
    await ownRules("maya", { "tool:bash": "off" })
    const names = await offered(thread.id, "maya")
    expect(names).not.toContain("bash")
    expect(names).toContain("read")
    const forced = await bash(thread.id, "maya", "forced")
    expect(forced.call.status).toBe("error")
    expect(forced.call.output).not.toContain("forced\n")
    // It is refused as what it is: a tool there is, switched off, and by whose rule.
    expect(forced.call.output).toContain(
      "`bash` is switched off in Tools settings, by the thread owner's own rule, and was not run",
    )
    expect(forced.call.output).not.toContain("is not available")
    expect(forced.state.requests).toEqual([])
    // Only a tool there is no such thing as is refused as not available.
    const none = await callTool(bb, thread.id, "no_such_tool", {}, "maya")
    expect(none.call.status).toBe("error")
    expect(none.call.output).toContain("Tool no_such_tool is not available")
    expect(none.call.output).not.toContain("switched off")
    // "Never" is refused when called, and is still offered.
    await ownRules("maya", { "tool:bash": "deny" })
    expect(await offered(thread.id, "maya")).toContain("bash")
    expect((await bash(thread.id, "maya", "never")).call.output).toContain("switched off")
    // Off holds after the thread was unloaded, and is lifted when the rule is.
    await ownRules("maya", { "tool:bash": "off" })
    expect(await offered(thread.id, "maya")).not.toContain("bash")
    await bb.evict()
    expect(await offered(thread.id, "maya")).not.toContain("bash")
    await ownRules("maya", { "tool:bash": "allow" })
    expect(await offered(thread.id, "maya")).toContain("bash")
    expect((await bash(thread.id, "maya", "back")).call.output).toContain("back")
    // The workspace can switch a tool off for everyone.
    await workspaceRules("sawyer", { "tool:bash": "off" })
    expect(await offered(thread.id, "maya")).not.toContain("bash")
    const everyone = await bash(thread.id, "maya", "for everyone")
    expect(everyone.call.status).toBe("error")
    expect(everyone.call.output).toContain(
      "`bash` is switched off in Tools settings, by the workspace's rule, and was not run",
    )
    // The workspace's rule is named where the owner has switched it off as well.
    await ownRules("maya", { "tool:bash": "off" })
    expect((await bash(thread.id, "maya", "both")).call.output).toContain("by the workspace's rule")
    await reset()
  })

  it("lifts a member's \"always allow\" for the thread, and leaves the workspace's rule", async () => {
    await workspaceRules("sawyer", { "tool:bash": "ask" })
    const thread = await newThread(bb, "maya", { workspaceId: team })
    const asked = await bash(thread.id, "maya", "first")
    const request = asked.state.requests[0]!
    await bb.api("maya", "POST", `/api/v1/approvals/${thread.id}/requests/${request.id}`, {
      action: "always",
    })
    await bb.follow("maya", thread.id, settled)
    expect((await bash(thread.id, "maya", "second")).call.output).toContain("second")
    expect((await bash(thread.id, "maya", "third")).call.output).toContain("third")
    const kept = await bb.api<RulesState>(
      "maya",
      "GET",
      `/api/v1/approvals/rules?workspaceId=${team}`,
    )
    expect(kept.rules["tool:bash"]).toBe("ask")
    const other = await newThread(bb, "maya", { workspaceId: team })
    expect((await bash(other.id, "maya", "other")).call.output).toContain(ASKED)
    await reset()
  })

  it("lists every tool by where it comes from, with the rules that hold", async () => {
    const installed = await bb.request("sawyer", "PUT", "/api/v1/installed/greeter", {
      workspaceId: team,
      ...greeter,
    })
    expect(installed.status).toBe(200)
    const added = await bb.api<{ connector: { id: string } }>(
      "sawyer",
      "POST",
      "/api/v1/connectors",
      {
        workspaceId: team,
        name: "Sums",
        url: mcp.url,
        token: "t",
      },
    )
    const sum = connectorToolName("Sums", "add")
    await workspaceRules("sawyer", { "tool:greet": "ask", [`tool:${sum}`]: "deny" })
    await ownRules("maya", { "tool:bash": "ask", "tool:greet": "off" })
    const thread = await newThread(bb, "maya", { workspaceId: team })
    // The tools of what was installed and connected arrive with the thread's first message.
    expect(await offered(thread.id, "maya")).toContain(sum)

    const listing = await list("maya", `threadId=${thread.id}`)
    expect(listing.threadId).toBe(thread.id)
    expect(find(listing, "bash")).toMatchObject({
      source: { kind: "builtin", id: "coding-tools" },
      ability: "tool:bash",
      abilities: ["tool:bash", "tool:files"],
      workspaceRule: "allow",
      personalRule: "ask",
      effective: "ask",
      locked: false,
    })
    expect(find(listing, "read")).toMatchObject({ personalRule: null, effective: "allow" })
    expect(find(listing, "greet")).toMatchObject({
      source: { kind: "installed", name: "Greeter" },
      description: "Greet someone",
      ability: "tool:greet",
      workspaceRule: "ask",
      personalRule: "off",
      effective: "off",
    })
    expect(find(listing, sum)).toMatchObject({
      source: { kind: "connector", id: added.connector.id, name: "Sums" },
      ability: `tool:${sum}`,
      workspaceRule: "deny",
      effective: "deny",
    })
    // The rules for an installed plugin's tool and a connector's hold as for any other.
    const names = await offered(thread.id, "maya")
    expect(names).not.toContain("greet")
    const refused = await callTool(bb, thread.id, sum, { a: 1, b: 2 }, "maya")
    expect(refused.call.output).toContain("switched off")
    // A teammate has the same tools and their own rules.
    const theirs = await newThread(bb, "sawyer", { workspaceId: team })
    expect(await offered(theirs.id, "sawyer")).toContain("greet")
    const sawyers = await list("sawyer", `workspaceId=${team}`)
    expect(sawyers.threadId).toBe(theirs.id)
    expect(find(sawyers, "greet")).toMatchObject({ personalRule: null, effective: "ask" })
    // Without a thread to name, the caller's latest in the workspace is asked.
    expect((await list("maya", `workspaceId=${team}`)).threadId).toBe(thread.id)

    // A thread's mode is laid over the rules.
    await ownRules("maya", { "tool:bash": "allow" })
    await bb.api("maya", "PATCH", `/api/v1/threads/${thread.id}/agent`, {
      interactionMode: "plan",
    })
    const planning = await list("maya", `threadId=${thread.id}`)
    expect(find(planning, "bash")).toMatchObject({ effective: "deny" })
    expect(find(planning, "read")).toMatchObject({ effective: "allow" })
    // Someone who is not in the workspace is told nothing of its threads.
    await bb.person("jon")
    expect((await bb.request("jon", "GET", `/api/v1/tools?threadId=${thread.id}`)).status).toBe(404)
    await reset()
  })

  it("says what it can of a workspace where the caller has no thread", async () => {
    const made = await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", {
      name: "Empty",
    })
    await bb.request("sawyer", "PUT", "/api/v1/approvals/rules", {
      workspaceId: made.id,
      rules: { "tool:read": "ask" },
    })
    await ownRules("sawyer", { "tool:bash": "off" })
    const listing = await list("sawyer", `workspaceId=${made.id}`)
    expect(listing.threadId).toBeNull()
    const tools = listing.groups.flatMap((group) => group.tools) as ListedTool[]
    expect(tools.find((tool) => tool.name === "bash")).toMatchObject({
      personalRule: "off",
      effective: "off",
    })
    expect(tools.find((tool) => tool.name === "read")).toMatchObject({
      workspaceRule: "ask",
      effective: "ask",
    })
    expect(personalWorkspaceId(ids.sawyer!)).not.toBe(made.id)
    await reset()
  })
})
