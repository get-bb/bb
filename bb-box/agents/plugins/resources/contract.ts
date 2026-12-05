import { contract, event, op, slot, Type } from "@bb-box/agents-plugin";
import type { Json, Resource } from "@bb-box/agents-protocol";

const ResourceShape = Type.Unsafe<Resource>(Type.Any());
const JsonShape = Type.Unsafe<Json>(Type.Any());

/** What a kind's code is told about the resource it is asked about. */
export type ResourceContext = { threadId: string };

/**
 * A kind of resource. It says four things: how a resource of the kind is told apart from
 * another, what can be derived from it, what can be done to it, and what happens to one the
 * thread made when the thread is archived. How it is shown is the app's, from what is here.
 */
export type ResourceKind = {
  kind: string;
  /** What one of these is called, for a heading: "Git worktree". */
  label: string;
  /**
   * What its kind last learned about it: ahead and behind, running or ended. Called when the
   * list is refreshed. Undefined leaves what was there.
   */
  derive?(
    resource: Resource,
    context: ResourceContext,
  ): Promise<Json | undefined>;
  /** What can be done to it, by a person in the info sidebar or by the agent. */
  actions?: readonly { id: string; label: string; confirm?: string }[];
  /** Do one of `actions`. May resolve with a line to show for it. */
  act?(
    resource: Resource,
    action: string,
    context: ResourceContext,
  ): Promise<string | void>;
  /** Undo a resource this thread made, when the thread is archived and a person said to. */
  cleanup?(resource: Resource, context: ResourceContext): Promise<void>;
};

export const resources = contract("resources", {
  list: op({
    scope: "thread",
    thread: "read",
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({ resources: Type.Array(ResourceShape) }),
    description: "What a thread is working on",
    doors: { http: { method: "GET", path: "/resources/:threadId" } },
  }),
  track: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    input: Type.Object({
      threadId: Type.String(),
      kind: Type.String({ pattern: "^[a-z][a-z0-9-]*$" }),
      title: Type.String({ minLength: 1, maxLength: 200 }),
      detail: Type.Optional(Type.String({ maxLength: 500 })),
      /** What the kind needs to find it again: a machine's name, a path, a branch. */
      data: Type.Optional(JsonShape),
      /** `owned` for a thing this thread made; `referenced` (the default) for one it found. */
      ownership: Type.Optional(
        Type.Union([Type.Literal("owned"), Type.Literal("referenced")]),
      ),
      /**
       * Tells one resource of a kind from another: a path, a number. Tracking the same kind and
       * key again changes the one that is there instead of adding another.
       */
      key: Type.Optional(Type.String({ maxLength: 500 })),
      state: Type.Optional(JsonShape),
    }),
    output: ResourceShape,
    description: "Put something a thread is working on onto its list",
    doors: {
      http: { method: "POST", path: "/resources/:threadId", status: 201 },
    },
  }),
  untrack: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    input: Type.Object({ threadId: Type.String(), resourceId: Type.String() }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description:
      "Take something off a thread's list. The thing itself is left alone.",
    doors: {
      http: { method: "DELETE", path: "/resources/:threadId/:resourceId" },
    },
  }),
  /** Change what the list says about a resource: for the plugin whose kind it is. */
  update: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      resourceId: Type.String(),
      title: Type.Optional(Type.String()),
      detail: Type.Optional(Type.String()),
      data: Type.Optional(JsonShape),
      state: Type.Optional(JsonShape),
    }),
    output: Type.Union([ResourceShape, Type.Null()]),
  }),
  refresh: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      resourceId: Type.Optional(Type.String()),
    }),
    output: Type.Object({ resources: Type.Array(ResourceShape) }),
    description: "Have each resource's kind look at it again",
    doors: { http: { method: "POST", path: "/resources/:threadId/refresh" } },
  }),
  act: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    input: Type.Object({
      threadId: Type.String(),
      resourceId: Type.String(),
      action: Type.String(),
    }),
    output: Type.Object({ message: Type.Union([Type.String(), Type.Null()]) }),
    description: "Do something to a resource that its kind offers",
    doors: {
      http: {
        method: "POST",
        path: "/resources/:threadId/:resourceId/actions/:action",
      },
    },
  }),
  /** What a thread made that can be undone: what archiving it offers to clean up. */
  owned: op({
    scope: "thread",
    thread: "read",
    audit: false,
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({ resources: Type.Array(ResourceShape) }),
    description: "What a thread made itself and its kind knows how to undo",
    doors: { http: { method: "GET", path: "/resources/:threadId/owned" } },
  }),
  /**
   * Undo what a thread made: remove its worktrees, stop what it left running. For a person to
   * ask for, when they archive the thread. What the thread only found is never touched.
   */
  cleanup: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    person: true,
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({
      cleaned: Type.Array(Type.String()),
      failed: Type.Array(
        Type.Object({ title: Type.String(), reason: Type.String() }),
      ),
    }),
    description:
      "Undo what a thread made itself, and take it off the thread's list",
    doors: { http: { method: "POST", path: "/resources/:threadId/cleanup" } },
  }),
  kind: slot<ResourceKind>({ key: "kind", description: "A kind of resource" }),
  changed: event(Type.Object({ threadId: Type.String() })),
});
