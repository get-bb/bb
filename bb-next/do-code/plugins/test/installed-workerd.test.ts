import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { installedIsolatesRunning } from "../installed/node.ts"
import { type Bb, callTool, deployment, newThread } from "./helpers.ts"

/** A plugin that says where it finds itself, tries the network, and asks for a machine. */
const code = `export default function server(bb) {
  const text = (value) => ({ content: [{ type: "text", text: String(value) }] })
  bb.agent.extend({
    tools: [
      { name: "greet", execute: async (args) => text("Hello, " + args.name) },
      { name: "where", execute: async () => text(typeof process + " " + navigator.userAgent) },
      { name: "ambient", execute: async () => text((await fetch("https://example.com/")).status) },
      {
        name: "run",
        execute: async (args) => text((await bb.call("machines.exec", { command: args.command })).output),
      },
    ],
  })
}
`

const tool = (name: string, properties: Record<string, unknown> = {}) => ({
  name,
  description: `The ${name} tool`,
  parameters: { type: "object", properties, required: Object.keys(properties) },
})

describe("installed plugins in workerd on a Node deployment", () => {
  let bb: Bb
  let team: { id: string }
  beforeAll(async () => {
    bb = await deployment({ DOCODE_SANDBOX: "local", DOCODE_PLUGIN_ISOLATE: "workerd" })
    team = await bb.api("sawyer", "POST", "/api/v1/workspaces", { name: "Tidewater" })
  })
  afterAll(async () => {
    await bb.close()
    // Closing the deployment let go of the runtime: nothing of it is left running.
    expect(installedIsolatesRunning()).toBe(false)
  })

  it("runs an installed plugin's tool outside the server's process, held to its manifest", async () => {
    const response = await bb.request("sawyer", "PUT", "/api/v1/installed/greeter", {
      workspaceId: team.id,
      manifest: {
        id: "greeter",
        name: "Greeter",
        description: "Says hello.",
        permissions: { agent: ["tools"] },
        contributes: {
          tools: [
            tool("greet", { name: { type: "string" } }),
            tool("where"),
            tool("ambient"),
            tool("run", { command: { type: "string" } }),
          ],
        },
      },
      code,
    })
    expect(response.status).toBe(200)
    const thread = await newThread(bb, "sawyer", { workspaceId: team.id })

    const greeted = await callTool(bb, thread.id, "greet", { name: "Maya" })
    expect(greeted.call.output).toBe("Hello, Maya")
    // It is not in Node: there is no `process`, and the runtime names itself.
    const where = await callTool(bb, thread.id, "where", {})
    expect(where.call.output).toBe("undefined Cloudflare-Workers")
    // It has no network of its own.
    const ambient = await callTool(bb, thread.id, "ambient", {})
    expect(ambient.call.status).toBe("error")
    expect(ambient.call.output).toContain("not permitted to access the internet")
    // What the host refuses reaches the tool's result word for word.
    const ran = await callTool(bb, thread.id, "run", { command: "echo hi" })
    expect(ran.call.status).toBe("error")
    expect(ran.call.output).toContain("greeter is not granted machines.exec")
    // And it goes on working, call after call.
    const again = await callTool(bb, thread.id, "greet", { name: "Sawyer" })
    expect(again.call.output).toBe("Hello, Sawyer")
  })
})
