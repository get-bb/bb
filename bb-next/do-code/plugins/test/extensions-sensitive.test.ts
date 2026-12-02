import { describe, expect, it } from "vitest"
import { asksForNothingSensitive } from "../extensions/sensitive.ts"

describe("what a plugin may ask for and still be installed without a click", () => {
  it("is nothing at all, or only what the sandbox holds", () => {
    expect(asksForNothingSensitive({})).toEqual([])
    expect(asksForNothingSensitive({ runtime: "portable", permissions: {} })).toEqual([])
    expect(
      asksForNothingSensitive({
        permissions: {
          agent: ["tools", "sections"],
          computer: "fs",
          threads: "write",
          storage: "16KB",
          context: "none",
          models: false,
          egress: [],
          secrets: {},
        },
      }),
    ).toEqual([])
  })
  it("is not the network, whether a host is named or typed into a setting", () => {
    expect(asksForNothingSensitive({ permissions: { egress: ["api.example.com"] } })).toEqual([
      "it reaches the network: api.example.com",
    ])
    expect(
      asksForNothingSensitive({ permissions: { egress: ["*", { fromSetting: "host" }] } })[0],
    ).toContain('the host typed into the setting "host"')
  })
  it("is not a secret", () => {
    expect(
      asksForNothingSensitive({
        permissions: { secrets: { token: { host: "api.example.com", as: "bearer" } } },
      }),
    ).toEqual(["it asks for secrets: token (sent to api.example.com)"])
  })
  it("is not commands on a machine", () => {
    expect(asksForNothingSensitive({ permissions: { computer: "exec" } })).toEqual([
      "it runs commands on the machines a thread may use",
    ])
  })
  it("is not the messages sent to the model, read or rewritten", () => {
    expect(asksForNothingSensitive({ permissions: { context: "read" } })).toEqual([
      "it reads the messages sent to the model",
    ])
    expect(asksForNothingSensitive({ permissions: { context: "rewrite" } })).toEqual([
      "it may rewrite the messages sent to the model",
    ])
  })
  it("is not the workspace's model budget", () => {
    expect(asksForNothingSensitive({ permissions: { models: true } })).toEqual([
      "it spends the workspace's model budget",
    ])
    // On any tier: the cheapest is still the workspace's money.
    expect(asksForNothingSensitive({ permissions: { models: ["decide"] } })).toEqual([
      "it spends the workspace's model budget",
    ])
    expect(asksForNothingSensitive({ permissions: { models: [] } })).toEqual([])
  })
  it("is not Node, which cannot be sandboxed", () => {
    expect(asksForNothingSensitive({ runtime: "node" })).toEqual([
      "it needs Node, so it cannot run sandboxed",
    ])
  })
  it("gives every reason there is", () => {
    expect(
      asksForNothingSensitive({
        permissions: { egress: ["*"], computer: "exec", models: true, context: "read" },
      }),
    ).toHaveLength(4)
  })
})
