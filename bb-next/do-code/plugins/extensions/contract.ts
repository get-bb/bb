import { contract, op, service, Type } from "@do-code/plugin"

/** What a plugin would bring and what it asks for, in words a person can read on a card. */
export type Described = {
  /** What it adds: tools, pages, skills, words for the agent. */
  adds: string[]
  /** What it may do with what the host has: files, commands, threads, models. */
  may: string[]
  /** The hosts it reaches. Empty for one with no network. */
  hosts: string[]
  /** The secrets it asks for, each with the host it is sent to. */
  secrets: string[]
}

/** What the request of a proposal carries in `data`, for an app that draws more than buttons. */
export type ProposalData = Described & {
  pluginId: string
  name: string
  /** The hash of the manifest and everything that comes with it: what a click installs. */
  hash: string
  /** `try`: load it into this thread only. Otherwise where it would be installed. */
  scope: "me" | "workspace" | "try"
  /** The workspace it would be installed in: the owner's own for `me`. Null for `try`. */
  workspaceId: string | null
  /** Whose answer counts: the thread's owner, or an admin of the workspace. */
  needs: "owner" | "admin"
  /** The thread's owner, where their answer is the one that counts. */
  owner: string | null
  /** Why it was not installed without asking, one reason for each thing it asks for. */
  reasons: string[]
  /** For an update: what it asks for that the installed version does not. */
  widened: string[]
}

/** What the row of an installed plugin is drawn from. */
export type InstalledRow = Described & {
  pluginId: string
  name: string
  hash: string
  scope: "me" | "workspace"
  workspaceId: string
  /** The person it was installed for or by, by name. */
  by: string
  /** Whether a person pressed Install. False for one the agent installed by itself. */
  asked: boolean
  /** How it is taken away again: the operation, and the request that calls it. */
  remove: { op: string; method: "DELETE"; path: string }
}

/** A plugin loaded into one thread to be tried, and nowhere else. */
export type Trying = { pluginId: string; name: string; hash: string; by: string; at: number }

const Action = Type.Union([Type.Literal("install"), Type.Literal("try"), Type.Literal("dismiss")])

export const extensions = contract("extensions", {
  /** What a thread is trying, and what it has asked a person about. */
  list: op({
    scope: "thread",
    audit: false,
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({
      trying: Type.Array(Type.Unsafe<Trying>(Type.Any())),
      proposals: Type.Array(Type.Unsafe<ProposalData>(Type.Any())),
    }),
    doors: { http: { method: "GET", path: "/extensions/:threadId" } },
  }),
  /**
   * Answer a request to install, or to try, a plugin the agent wrote. The agent can never
   * answer: only a signed-in person, and of those only the thread's owner, or for a workspace
   * an admin.
   */
  answer: op({
    scope: "thread",
    kind: "write",
    person: true,
    // Whose answer counts is checked by the implementation, whoever's thread the request came
    // up in: an admin need only be able to read it.
    thread: "read",
    input: Type.Object({
      threadId: Type.String(),
      requestId: Type.String(),
      /** `install` or `try`, as the request offers, or `dismiss`. */
      action: Action,
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Answer a request to install a plugin the agent wrote",
    doors: { http: { method: "POST", path: "/extensions/:threadId/requests/:requestId" } },
  }),
  /** Stop trying a plugin in a thread. */
  stop: op({
    scope: "thread",
    kind: "write",
    person: true,
    input: Type.Object({ threadId: Type.String(), pluginId: Type.String() }),
    output: Type.Object({ ok: Type.Literal(true) }),
    doors: { http: { method: "DELETE", path: "/extensions/:threadId/trying/:pluginId" } },
  }),
  /**
   * Keep a page for the person who asked: a plugin of nothing but one tab beside the thread,
   * installed for them alone. It is their own click, so nobody is asked. Reached through the
   * plugin that shows the page, never from outside, and refused for anyone but a person.
   */
  keepPage: op({
    // The gateway's to answer: a thread reaches its own workspace and its owner's, and the
    // person who clicked may be neither.
    scope: "app",
    kind: "write",
    internal: true,
    input: Type.Object({
      threadId: Type.String(),
      name: Type.String({ maxLength: 100 }),
      title: Type.String({ maxLength: 100 }),
      html: Type.String({ maxLength: 512 * 1024 }),
    }),
    output: Type.Object({ pluginId: Type.String(), hash: Type.String() }),
  }),
  /**
   * Turns a plugin's server part into the one JavaScript module that is installed. A
   * deployment that can provides one; where there is none, only a server part that is already
   * plain JavaScript can be taken.
   */
  bundler: service<(source: { file: string; text: string }) => Promise<string>>({
    description: "Builds the server part of a plugin the agent wrote",
  }),
})
