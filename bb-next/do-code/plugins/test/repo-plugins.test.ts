import type { ThreadState } from "@do-code/protocol"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { RepositoryPlugin } from "../repo-plugins/contract.ts"
import { readTar } from "../repo-plugins/tar.ts"
import { type Bb, callTool, deployment, newThread, toolsOf } from "./helpers.ts"

const SERVER = `import { defineTool, Type } from "@do-code/plugin/agent"

export default function server(bb) {
  bb.agent.extend({
    tools: [
      defineTool({
        name: "hello",
        description: "Say hello from the repository",
        parameters: Type.Object({}),
        execute: async () => ({ output: [{ type: "text", text: "hello from GREETING" }] }),
      }),
    ],
  })
}
`

const MANIFEST = JSON.stringify({
  name: "hello",
  bb: { name: "Hello", description: "Says hello.", permissions: { agent: ["tools"] } },
})

describe("a tar archive", () => {
  it("is read file by file, as git archive writes one", () => {
    const block = (name: string, body: string) => {
      const header = new Uint8Array(512)
      header.set(new TextEncoder().encode(name), 0)
      header.set(new TextEncoder().encode(body.length.toString(8).padStart(11, "0")), 124)
      header[156] = "0".charCodeAt(0)
      const data = new Uint8Array(Math.ceil(body.length / 512) * 512)
      data.set(new TextEncoder().encode(body))
      return [header, data]
    }
    const parts = [...block("a/b.txt", "hello"), ...block("c.txt", ""), new Uint8Array(1024)]
    const archive = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
    let at = 0
    for (const part of parts) {
      archive.set(part, at)
      at += part.length
    }
    expect(
      readTar(archive).map((file) => [file.path, new TextDecoder().decode(file.bytes)]),
    ).toEqual([
      ["a/b.txt", "hello"],
      ["c.txt", ""],
    ])
  })
})

describe("plugins in a repository's folder", () => {
  let bb: Bb
  let team: { id: string }
  beforeAll(async () => {
    bb = await deployment({ DOCODE_SANDBOX: "local" })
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

  const state = (threadId: string, user = "sawyer") =>
    bb.api<ThreadState>(user, "GET", `/api/v1/threads/${threadId}/state`)
  const until = async <T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> => {
    for (let tries = 0; ; tries++) {
      const value = await read()
      if (done(value)) return value
      if (tries > 100) {
        const seen = value as {
          resources?: unknown
          requests?: unknown
          info?: { plugins?: unknown }
        }
        throw new Error(
          `Still not there: ${JSON.stringify({ resources: seen.resources, requests: seen.requests, plugins: seen.info?.plugins, value: seen.resources === undefined ? value : undefined }).slice(0, 1500)}`,
        )
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  const git = "git -c user.name=t -c user.email=t@example.com"

  it("runs a repository's plugin only at a hash an admin approved, read from the default branch", async () => {
    const thread = await newThread(bb, "maya", { workspaceId: team.id })
    const home = (
      await callTool(bb, thread.id, "bash", { command: "pwd" }, "maya")
    ).call.output!.trim()
    const repo = `${home}/widgets`
    await callTool(bb, thread.id, "bash", { command: `git init -q -b main ${repo}` }, "maya")
    await callTool(
      bb,
      thread.id,
      "write",
      { path: `${repo}/.bb/plugins/hello/package.json`, content: MANIFEST },
      "maya",
    )
    await callTool(
      bb,
      thread.id,
      "write",
      { path: `${repo}/.bb/plugins/hello/server.ts`, content: SERVER.replace("GREETING", "v1") },
      "maya",
    )
    await callTool(
      bb,
      thread.id,
      "bash",
      { command: `cd ${repo} && git add -A && ${git} commit -qm plugin` },
      "maya",
    )
    // The file tools changed a repository, so it is on the thread's list, and its plugin is
    // found there: not running, and waiting for someone to say it may.
    const asked = await until(
      () => state(thread.id, "maya"),
      (next) => next.requests.some((request) => request.plugin === "repo-plugins"),
    )
    const request = asked.requests.find((one) => one.plugin === "repo-plugins")!
    expect(request.title).toContain('Run the plugin "Hello"')
    expect(request.detail).toContain("agent")
    expect(asked.info.plugins).not.toContain("hello")

    // A member cannot approve it, and nor can the agent. An admin can.
    const answer = (user: string, action: string) =>
      bb.request(user, "POST", `/api/v1/repoPlugins/${thread.id}/requests/${request.id}`, {
        action,
      })
    expect((await answer("maya", "approve")).status).toBe(403)
    expect((await answer("sawyer", "approve")).status).toBe(200)
    const running = await until(
      () => state(thread.id, "maya"),
      (next) => next.info.plugins.includes("hello"),
    )
    expect(running.requests.filter((one) => one.plugin === "repo-plugins")).toEqual([])
    const said = await callTool(bb, thread.id, "hello", {}, "maya")
    expect(said.call.output).toContain("hello from v1")

    // An edit in the working tree changes nothing: every thread runs the approved copy.
    await callTool(
      bb,
      thread.id,
      "write",
      { path: `${repo}/.bb/plugins/hello/server.ts`, content: SERVER.replace("GREETING", "v2") },
      "maya",
    )
    const still = await callTool(bb, thread.id, "hello", {}, "maya")
    expect(still.call.output).toContain("hello from v1")

    // Once the edit is on the default branch it is another plugin, which stops running until
    // someone approves that one.
    await callTool(
      bb,
      thread.id,
      "bash",
      { command: `cd ${repo} && git add -A && ${git} commit -qm v2` },
      "maya",
    )
    const { plugins } = await until(
      () =>
        bb.api<{ plugins: RepositoryPlugin[] }>("maya", "GET", `/api/v1/repoPlugins/${thread.id}`),
      (listed) => listed.plugins[0]?.state === "changed",
    )
    expect(plugins[0]).toMatchObject({ id: "hello", state: "changed", widened: [] })
    const stopped = await until(
      () => state(thread.id, "maya"),
      (next) => !next.info.plugins.includes("hello"),
    )
    expect(stopped.requests.some((one) => one.plugin === "repo-plugins")).toBe(true)
    expect(toolsOf(stopped).length).toBeGreaterThan(0)
  })
})
