import { env } from "cloudflare:test"
import { cloudflareConnector } from "@do-code/builtin-plugins/machines-cloudflare/containers.ts"
import { describe, expect, it } from "vitest"

const boot = {
  command: 'curl -fsSL "$DOCODE_SERVER/daemon.js" -o d.cjs && exec node d.cjs',
  env: { DOCODE_SERVER: "http://docode.test", DOCODE_ENROLL_TOKEN: "docodee_once" },
}

/**
 * The connector against the real binding and the real object, in workerd. There is no
 * container here (that needs Docker), so this is as far as it goes: the object answers, keeps
 * its notes, and says what is missing when it is asked for a machine.
 */
describe("the Cloudflare Containers connector on Workers", () => {
  const namespace = (env as unknown as { SANDBOX: DurableObjectNamespace }).SANDBOX
  const connector = cloudflareConnector(
    { DOCODE_BASE_URL: "http://docode.test", DOCODE_CLOUDFLARE_IMAGE: "sandbox" },
    namespace,
  )

  it("lacks nothing once the binding, the image and the address are there", () => {
    expect(connector.lacks?.()).toBeUndefined()
  })

  it("calls a machine nobody made missing, and destroying it is no error", async () => {
    expect(await connector.status("never-made")).toBe("missing")
    await connector.destroy("never-made")
    await connector.stop("never-made")
    await expect(connector.start("never-made", boot)).rejects.toThrow("no longer has this machine")
  })

  it("says the deployment has no container when asked to make a machine without one", async () => {
    await expect(connector.create({ name: "sandbox", boot })).rejects.toThrow(
      "no container configured",
    )
  })
})
