import { describe, expect, it } from "vitest"
import { authorOf, findMentions, handleOf, mentionsAgent, mentionWord } from "../src/channels.ts"

const team = [
  { id: "u1", name: "Sawyer Hood", email: "sawyer@example.com" },
  { id: "u2", name: "Maya Lin", email: "maya.lin@example.com" },
  { id: "u3", name: "Maya Ortiz", email: "mo@example.com" },
  { id: "u4", name: "", email: "jon@example.com" },
]

describe("mentions", () => {
  it("finds people by handle, address or a first name nobody else has", () => {
    expect(handleOf(team[0]!)).toBe("SawyerHood")
    expect(handleOf(team[3]!)).toBe("jon")
    expect(findMentions("@sawyerhood and @Sawyer, then @jon.", team)).toEqual(["u1", "u4"])
    expect(findMentions("@maya.lin and @MayaOrtiz", team)).toEqual(["u2", "u3"])
  })

  it("leaves out what names nobody, or more than one person, or the agent", () => {
    expect(findMentions("@Maya @nobody @Agent", team)).toEqual([])
    expect(findMentions("mail sawyer@example.com", team)).toEqual([])
  })

  it("reads a long run of dots or dashes in a mention in time linear in its length", () => {
    // A trailing `[.-]+$` read from every place in a run of 40,000 dots takes a second a call,
    // on the server for every post and in every reader's tab for every message.
    const long = `@a${".".repeat(39_990)}b`
    const started = performance.now()
    expect(findMentions(long, team)).toEqual([])
    expect(mentionsAgent(long)).toBe(false)
    expect(mentionWord(`a${"-.".repeat(20_000)}`)).toBe("a")
    expect(performance.now() - started).toBeLessThan(100)
    expect(mentionWord("Agent.")).toBe("Agent")
    expect(mentionWord("maya.lin")).toBe("maya.lin")
    expect(mentionsAgent("hi @AGENT.")).toBe(true)
  })

  it("tells a person's author id from the agent's", () => {
    expect(authorOf("person:u1")).toEqual({ kind: "person", id: "u1" })
    expect(authorOf("agent:thr_1:x")).toEqual({ kind: "agent", id: "thr_1:x" })
  })
})
