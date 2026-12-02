import type { ContainerNamespaceLike } from "@do-code/sandbox/cloudflare"
import { describe, expect, it } from "vitest"
import { isProvisioned, rules } from "../machines/connector.ts"
import { cloudflareConnector } from "../machines-cloudflare/containers.ts"

const boot = {
  command: 'curl -fsSL "$DOCODE_SERVER/daemon.js" -o d.cjs && exec node d.cjs',
  env: { DOCODE_SERVER: "https://code.example.com", DOCODE_ENROLL_TOKEN: "docodee_once" },
}

const ready = {
  DOCODE_BASE_URL: "https://code.example.com",
  DOCODE_CLOUDFLARE_IMAGE: "sandbox",
}

/** The binding, as much as the connector uses: objects by name, each keeping what it was asked. */
function fakeBinding() {
  const asked: { name: string; route: string; body: unknown }[] = []
  const running = new Map<string, boolean>()
  const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
  const namespace: ContainerNamespaceLike<{ named: string }> = {
    idFromName: (named) => ({ named }),
    get: ({ named: name }) => ({
      fetch: async (request) => {
        const route = `${request.method} ${new URL(request.url).pathname}`
        asked.push({ name, route, body: request.method === "POST" ? await request.json() : null })
        if (route === "GET /status") {
          return answer({
            status: running.has(name) ? (running.get(name) ? "running" : "stopped") : "missing",
          })
        }
        if (route === "POST /start" && !running.has(name)) {
          return answer({ error: "Cloudflare no longer has this machine" }, 404)
        }
        if (route === "POST /destroy") running.delete(name)
        else if (running.has(name) || route === "POST /create") {
          running.set(name, route !== "POST /stop")
        }
        return answer({ ok: true })
      },
    }),
  }
  return { namespace, asked }
}

describe("the Cloudflare Containers connector", () => {
  it("is a sandbox the app makes, switches on and off, and reaches through its daemon", () => {
    const connector = cloudflareConnector(ready, fakeBinding().namespace)
    expect(connector.id).toBe("cloudflare")
    expect(connector.traits).toEqual({
      provision: "api",
      lifecycle: "managed",
      state: "blank",
      transport: "link",
    })
    expect(isProvisioned(connector)).toBe(true)
    expect(rules.startedForAThread(connector.traits)).toBe(true)
  })

  it("says what the deployment is missing, one thing at a time, and nothing when it has it all", () => {
    const { namespace } = fakeBinding()
    const lacks = (env: Record<string, string>, binding?: typeof namespace) =>
      cloudflareConnector(env, binding).lacks?.()
    expect(lacks(ready)).toBe(
      "needs the SANDBOX binding and its `containers` entry in wrangler.jsonc",
    )
    expect(lacks({ DOCODE_BASE_URL: ready.DOCODE_BASE_URL }, namespace)).toBe(
      "needs DOCODE_CLOUDFLARE_IMAGE, an image with node and curl in it",
    )
    expect(lacks({ DOCODE_CLOUDFLARE_IMAGE: "sandbox" }, namespace)).toBe(
      "needs DOCODE_BASE_URL, the address its daemon dials",
    )
    expect(lacks({ ...ready, DOCODE_SANDBOX_NETWORK: "off" }, namespace)).toBe(
      "needs DOCODE_SANDBOX_NETWORK on, since its daemon dials the server",
    )
    expect(lacks(ready, namespace)).toBeUndefined()
  })

  it("refuses to make a machine without the binding", async () => {
    const connector = cloudflareConnector(ready, undefined)
    await expect(connector.create({ name: "sandbox", boot })).rejects.toThrow(
      "needs the SANDBOX binding",
    )
    await expect(connector.status("sandbox-1")).rejects.toThrow("needs the SANDBOX binding")
  })

  it("hands the boot to an object named by the id it returns, and asks that object afterwards", async () => {
    const { namespace, asked } = fakeBinding()
    const connector = cloudflareConnector(ready, namespace)
    const { externalId } = await connector.create({ name: "My sandbox", boot })
    expect(externalId).toMatch(/^my-sandbox-[0-9a-f]{8}$/)
    expect(asked).toEqual([{ name: externalId, route: "POST /create", body: { boot } }])
    expect(await connector.status(externalId)).toBe("running")

    await connector.stop(externalId)
    expect(await connector.status(externalId)).toBe("stopped")
    const fresh = { ...boot, env: { ...boot.env, DOCODE_ENROLL_TOKEN: "docodee_twice" } }
    await connector.start(externalId, fresh)
    expect(asked.at(-1)).toEqual({ name: externalId, route: "POST /start", body: { boot: fresh } })
    expect(await connector.status(externalId)).toBe("running")

    await connector.destroy(externalId)
    expect(await connector.status(externalId)).toBe("missing")
    // Already gone is not an error to destroy, and is one to start.
    await connector.destroy(externalId)
    await expect(connector.start(externalId, boot)).rejects.toThrow("no longer has this machine")
    expect(new Set(asked.map((one) => one.name))).toEqual(new Set([externalId]))
  })
})
