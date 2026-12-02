import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { NOT_ISOLATED } from "@do-code/builtin-plugins/extensions/sensitive.ts"
import type { Installed } from "@do-code/builtin-plugins/installed/contract.ts"
import { type Bb, callTool, newThread } from "@do-code/builtin-plugins/test/helpers.ts"
import type { ThreadState } from "@do-code/protocol"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { type SandboxServer, sandboxServer } from "./sandbox-server.ts"

/**
 * A plugin the agent writes, on a sandbox with a real daemon in it: the folder is written,
 * listed and read over the daemon's link, and nothing of it is read from this process.
 */
describe("a plugin written on a sandbox", () => {
  let at: SandboxServer
  let bb: Bb
  let threadId: string
  let home: string

  beforeAll(async () => {
    at = await sandboxServer()
    bb = at.bb
    threadId = (await newThread(bb)).id
  }, 120_000)
  afterAll(() => at.close())

  const folder = (name: string) => join(home, ".do-code", "extensions", name)
  const mine = async () =>
    (await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`)).info
  const installedFor = async (workspaceId: string) =>
    (
      await bb.api<{ plugins: Installed[] }>(
        "sawyer",
        "GET",
        `/api/v1/installed?workspaceId=${encodeURIComponent(workspaceId)}`,
      )
    ).plugins

  it("scaffolds each kind in the sandbox's home, as the thread's first use of it, and checks it there", async () => {
    // Nothing ran in this thread yet: scaffolding is what brings its sandbox up.
    expect(at.homes()).toHaveLength(0)
    for (const kind of ["panel", "skill", "tools"]) {
      const name = `made-${kind}`
      const made = await callTool(bb, threadId, "extension", { action: "scaffold", name, kind })
      expect(made.call.status, made.call.output).toBe("done")
      expect(at.homes()).toHaveLength(1)
      home = at.homes()[0]!
      expect(made.call.output).toContain(folder(name))
      // The daemon wrote it: the files are in the sandbox's own directory.
      const manifest = JSON.parse(readFileSync(join(folder(name), "bb.manifest.json"), "utf8"))
      expect(manifest).toMatchObject({ id: name, runtime: "portable" })
      expect(
        existsSync(
          join(
            folder(name),
            kind === "panel"
              ? "panel.html"
              : kind === "skill"
                ? `skills/${name}/SKILL.md`
                : "server.ts",
          ),
        ),
      ).toBe(true)
      // `~` is the sandbox's home, and a path from the root is the same folder.
      for (const path of [`~/.do-code/extensions/${name}`, folder(name)]) {
        const checked = await callTool(bb, threadId, "extension", { action: "check", path })
        expect(checked.call.status, checked.call.output).toBe("done")
        expect(checked.call.output).toContain("can be installed")
        // This server runs a plugin's code in its own process, which is Node's default: what
        // has no code is installed unasked, and the tools, which have a server part, are not.
        expect(checked.call.output).toContain(
          kind === "tools"
            ? `would ask a person first, because ${NOT_ISOLATED}`
            : "would be installed without asking",
        )
      }
    }
  }, 120_000)

  it("says what a plugin edited on the sandbox asks for", async () => {
    const file = join(folder("made-tools"), "bb.manifest.json")
    const manifest = JSON.parse(readFileSync(file, "utf8"))
    writeFileSync(
      file,
      JSON.stringify({
        ...manifest,
        permissions: { ...manifest.permissions, egress: ["api.example.com"], computer: "exec" },
      }),
    )
    const checked = await callTool(bb, threadId, "extension", {
      action: "check",
      path: "~/.do-code/extensions/made-tools",
    })
    expect(checked.call.output).toContain("It reaches: api.example.com.")
    expect(checked.call.output).toContain("it would ask a person first")
    expect(checked.call.output).toContain("it runs commands on the machines a thread may use")
    writeFileSync(file, JSON.stringify(manifest))
  }, 60_000)

  it("tries the tools it wrote there, and installs the page for the thread's owner", async () => {
    const tried = await callTool(bb, threadId, "extension", {
      action: "try",
      path: "~/.do-code/extensions/made-tools",
    })
    expect(tried.call.status, tried.call.output).toBe("done")
    // The tools are code and this server would run it in its own process, so trying them is
    // the owner's to allow, as installing them is: the card is raised, and their click loads it.
    const tryCard = tried.state.requests.find((one) => one.plugin === "extensions")
    expect(tryCard, tried.call.output).toBeDefined()
    const allowed = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/extensions/${threadId}/requests/${tryCard!.id}`,
      { action: "try" },
    )
    expect(allowed.status).toBe(200)
    const used = await callTool(bb, threadId, "made_tools", { text: "over the link" })
    expect(used.call.output).toContain("You said: over the link")

    // Proposed, the tools ask for nothing sensitive, but they are code and this server would
    // run it in its own process: the thread's owner is asked, and it is their click that
    // installs it. The installed copy then takes the place of the one being tried, and is
    // there for the next message of this same thread.
    const tools = await callTool(bb, threadId, "extension", {
      action: "propose",
      path: "~/.do-code/extensions/made-tools",
    })
    expect(tools.call.output).toContain('"Made Tools" was not installed')
    expect(tools.call.output).toContain(NOT_ISOLATED)
    const card = tools.state.requests.find((one) => one.plugin === "extensions")!
    expect(card.title).toBe('Install the plugin "Made Tools" for Sawyer?')
    expect((await installedFor((await mine()).workspaceId)).map((one) => one.id)).not.toContain(
      "made-tools",
    )
    const pressed = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/extensions/${threadId}/requests/${card.id}`,
      { action: "install" },
    )
    expect(pressed.status).toBe(200)
    expect((await installedFor((await mine()).workspaceId)).map((one) => one.id)).toContain(
      "made-tools",
    )
    const { trying } = await bb.api<{ trying: unknown[] }>(
      "sawyer",
      "GET",
      `/api/v1/extensions/${threadId}`,
    )
    expect(trying).toEqual([])
    const installed = await callTool(bb, threadId, "made_tools", { text: "installed" })
    expect(installed.call.output).toContain("You said: installed")

    const proposed = await callTool(bb, threadId, "extension", {
      action: "propose",
      path: "~/.do-code/extensions/made-panel",
    })
    expect(proposed.call.output).toContain('Installed "Made Panel"')
    const have = (await installedFor((await mine()).workspaceId)).find(
      (one) => one.id === "made-panel",
    )!
    expect(have.frames).toEqual(["panel.html"])
    const skill = await callTool(bb, threadId, "extension", {
      action: "propose",
      path: "~/.do-code/extensions/made-skill",
    })
    expect(skill.call.output).toContain('Installed "Made Skill"')
    expect(
      (await installedFor((await mine()).workspaceId)).find((one) => one.id === "made-skill")!
        .skills,
    ).toEqual(["made-skill"])
  }, 120_000)
})
