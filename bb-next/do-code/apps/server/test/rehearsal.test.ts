import http, { createServer } from "node:http"
import https from "node:https"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { enterRehearsal, refused, RefusedInRehearsal } from "../src/rehearsal.ts"

const said: string[] = []
const local = createServer((_request, response) => void response.end("here"))
let port = 0

beforeAll(async () => {
  await new Promise<void>((resolve) => local.listen(0, "127.0.0.1", resolve))
  port = (local.address() as AddressInfo).port
  // From here on, in this file's process only.
  enterRehearsal(["files.example"], (line) => said.push(line))
})
afterAll(() => void local.close())

describe("a rehearsal on a copy of another deployment's data", () => {
  it("refuses every request to another machine before it is sent, and says which host", async () => {
    await expect(fetch("https://api.github.com/user?token=not-in-the-log")).rejects.toBeInstanceOf(
      RefusedInRehearsal,
    )
    await expect(
      fetch(new Request("https://api.anthropic.com/v1/messages", { method: "POST", body: "{}" })),
    ).rejects.toThrow("DOCODE_REHEARSAL")
    expect(() => https.request("https://console.anthropic.com/v1/oauth/token")).toThrow(
      RefusedInRehearsal,
    )
    expect(() => https.request({ hostname: "auth.openai.com", path: "/oauth/token" })).toThrow(
      RefusedInRehearsal,
    )
    expect(() => http.get("http://example.com/")).toThrow(RefusedInRehearsal)
    expect(Object.fromEntries(refused)).toEqual({
      "api.github.com": 1,
      "api.anthropic.com": 1,
      "console.anthropic.com": 1,
      "auth.openai.com": 1,
      "example.com": 1,
    })
    // The host and no more of the address.
    expect(said.join("\n")).toContain("refused a request to api.github.com")
    expect(said.join("\n")).not.toContain("not-in-the-log")
  })

  it("still reaches this machine, and the storage it was told is its own", async () => {
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("here")
    const viaHttp = await new Promise<number>((resolve, reject) => {
      http
        .get(`http://127.0.0.1:${port}/`, (response) => resolve(response.statusCode ?? 0))
        .on("error", reject)
    })
    expect(viaHttp).toBe(200)
    // Allowed by name: it is tried, and fails only because nothing is there.
    await expect(fetch("https://files.example/x")).rejects.not.toBeInstanceOf(RefusedInRehearsal)
    expect(refused.has("files.example")).toBe(false)
  })
})
