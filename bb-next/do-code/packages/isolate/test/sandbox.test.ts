import { describe, expect, it } from "vitest"
import { hostAllowed } from "../src/index.ts"
import { inProcessIsolate } from "../src/node.ts"
import { sandboxSuite } from "./suite.ts"

describe("which hosts a plugin may reach", () => {
  it("allows an exact name, a leading wildcard, or any public host", () => {
    expect(hostAllowed("api.linear.app", ["api.linear.app"])).toBe(true)
    expect(hostAllowed("evil.example", ["api.linear.app"])).toBe(false)
    expect(hostAllowed("raw.githubusercontent.com", ["*.githubusercontent.com"])).toBe(true)
    expect(hostAllowed("githubusercontent.com", ["*.githubusercontent.com"])).toBe(false)
    expect(hostAllowed("anything.example", ["*"])).toBe(true)
  })
})

sandboxSuite(inProcessIsolate)
