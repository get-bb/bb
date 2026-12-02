import { describe, expect, it } from "vitest"
import { firstNameOf, leftReason, pauseKindOf, pauseReason } from "../src/pay.ts"

describe("whether a failed run failed for want of payment", () => {
  it("is so for a sign-in that is missing, a limit reached and a sign-in refused", () => {
    expect(
      pauseKindOf(
        "Not signed in to ChatGPT: this thread runs on a ChatGPT model, and neither Lin, whose thread this is, nor the workspace is signed in to ChatGPT.",
      ),
    ).toBe("sign_in")
    expect(
      pauseKindOf(
        `429 {"error":{"type":"usage_limit_reached","message":"The usage limit has been reached","resets_in_seconds":3600}}`,
      ),
    ).toBe("limit")
    expect(pauseKindOf("402 Insufficient credits")).toBe("limit")
    expect(pauseKindOf("401 Invalid API key")).toBe("refused")
    expect(pauseKindOf("Anything", "usage_limit")).toBe("limit")
  })

  it("is not so for anything else, which stays a failure", () => {
    expect(pauseKindOf(undefined)).toBeUndefined()
    expect(pauseKindOf("")).toBeUndefined()
    expect(pauseKindOf("503 The model is overloaded")).toBeUndefined()
    expect(pauseKindOf("This chat is too long: prompt is too long")).toBeUndefined()
    expect(pauseKindOf("Something nobody has seen before")).toBeUndefined()
  })
})

describe("why a session paused, in words", () => {
  it("names whose sign-in and which provider", () => {
    const of = (
      kind: "sign_in" | "limit" | "refused" | "no_sign_in",
      source: "personal" | "workspace" | "deployment" | null,
    ) => pauseReason({ kind, owner: "Lin Tran", provider: "ChatGPT", source })
    expect(of("limit", "personal")).toBe("Lin’s ChatGPT sign-in reached its limit")
    expect(of("limit", "workspace")).toBe("The workspace’s ChatGPT sign-in reached its limit")
    expect(of("limit", "deployment")).toBe("This deployment’s ChatGPT key reached its limit")
    expect(of("refused", "personal")).toBe("Lin’s ChatGPT sign-in was refused")
    expect(of("sign_in", null)).toBe("Lin isn’t signed in to ChatGPT")
    expect(of("no_sign_in", null)).toBe("Lin has no sign-in to pay for this")
    expect(leftReason("Lin Tran", "#storefront")).toBe("Its payer, Lin, left #storefront")
  })

  it("has a first name to say, or a fallback", () => {
    expect(firstNameOf("  Ada Lovelace ")).toBe("Ada")
    expect(firstNameOf(null)).toBe("Its owner")
    expect(firstNameOf("", "someone")).toBe("someone")
  })
})
