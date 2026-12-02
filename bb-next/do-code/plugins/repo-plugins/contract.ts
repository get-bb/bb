import { contract, event, op, Type } from "@do-code/plugin"
import type { Manifest, Permissions } from "@do-code/plugin"

/** A plugin a repository carries, as it stands on the repository's default branch. */
export type RepositoryPlugin = {
  /** Where the repository is cloned from, which is what an approval is for. */
  repository: string
  id: string
  manifest: Manifest
  /** The hash of the manifest and every file of the plugin together: its identity. */
  hash: string
  /** Whether this exact copy was approved, and so runs. */
  state: "approved" | "waiting" | "changed"
  /** For one that changed since it was approved: what it asks for that the approved one did not. */
  widened: string[]
}

/** An approval: this plugin, at this hash, with these permissions, for this repository. */
export type Approval = {
  hash: string
  permissions: Permissions
  approvedBy: string
  approvedAt: number
}

export const repoPlugins = contract("repoPlugins", {
  /** The plugins the repositories a thread works on carry. */
  list: op({
    scope: "thread",
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({ plugins: Type.Array(Type.Unsafe<RepositoryPlugin>(Type.Any())) }),
    doors: { http: { method: "GET", path: "/repoPlugins/:threadId" } },
  }),
  /** Answer a request to approve a repository's plugin. The agent can never approve. */
  answer: op({
    scope: "thread",
    kind: "write",
    // Approving code that will run for every thread on the repository is a person's to do.
    person: true,
    // And an admin's, which the implementation checks, whoever's thread the request came up in:
    // so reading the thread is all it asks of them here.
    thread: "read",
    input: Type.Object({
      threadId: Type.String(),
      requestId: Type.String(),
      action: Type.Union([Type.Literal("approve"), Type.Literal("later")]),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    doors: { http: { method: "POST", path: "/repoPlugins/:threadId/requests/:requestId" } },
  }),
  /** The approvals a workspace has given, by repository and plugin. */
  approvals: op({
    scope: "workspace",
    input: Type.Object({ workspaceId: Type.Optional(Type.String()) }),
    output: Type.Object({
      approvals: Type.Unsafe<Record<string, Record<string, Approval>>>(Type.Any()),
    }),
    doors: { http: { method: "GET", path: "/repoPlugins/approvals" } },
  }),
  approve: op({
    scope: "workspace",
    kind: "write",
    // Internal: reached through `answer`, which has checked who is asking.
    internal: true,
    input: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      repository: Type.String(),
      pluginId: Type.String(),
      approval: Type.Unsafe<Approval>(Type.Any()),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
  }),
  revoke: op({
    scope: "workspace",
    kind: "write",
    allow: "admin",
    input: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      repository: Type.String(),
      pluginId: Type.String(),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    doors: { http: { method: "DELETE", path: "/repoPlugins/approvals" } },
  }),
  changed: event(Type.Object({ workspaceId: Type.String() })),
})
