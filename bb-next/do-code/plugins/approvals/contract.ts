import { contract, event, op, slot, Type } from "@do-code/plugin";
import type { ApprovalDecision, ApprovalRule } from "@do-code/protocol";

export type { ApprovalDecision, ApprovalRule };

/**
 * Something the agent can do that a rule can be set for, and the tools it is made of. A rule is
 * about what happens, not which tool does it: tools that can do the same thing answer to the same
 * rule, or the rule would only stop the agent that did not think of the other tool.
 */
export type Ability = {
  /** The subject's id, `tool:<name>`. */
  id: string;
  /** What it lets the agent do, in a few words, such as "Run commands". */
  label: string;
  /** What else the rule reaches, when that is not obvious from the label. */
  description: string;
  tools: string[];
  /** The actions of those tools it covers, by the call's `action` argument. Absent: all of them. */
  actions?: string[];
  /** Which of those calls it covers, where the action alone does not say. Absent: all of them. */
  when?(args: Record<string, unknown>): boolean;
  /**
   * The rule until someone sets one. `ask` is for what spends money or gives the agent more reach
   * than it had; everything else is allowed until someone says otherwise.
   */
  default: ApprovalRule;
};

/** Something a rule can be set for: an ability, or one of the workspace's machines. */
export type Subject = {
  /** `tool:<name>` or `machine:<name>`. */
  id: string;
  label: string;
  description?: string;
  kind: "tool" | "machine";
  /** The rule it answers to with none set. */
  default: ApprovalRule;
};

/** Whose rules: the workspace's, or a person's own for the threads they own. */
export type RulesScope = "workspace" | "personal";

export type RulesState = {
  scope: RulesScope;
  /**
   * The rules that hold and are not "allow", by subject id. Everything else is allowed. A
   * person's own rules are only the ones they set: what they have not set, they leave to the
   * workspace.
   */
  rules: Record<string, ApprovalRule>;
  /** The subjects whose workspace rule is decided there: a person's own rule for one is ignored. */
  locked: string[];
  subjects: Subject[];
};

/** One tool as a thread's agent has it, and the rule it answers to. */
export type ListedTool = {
  name: string;
  description: string;
  /** The subject a rule is set for to govern this tool, such as `tool:bash`. */
  ability: string;
  /** Every subject the whole tool answers to: `bash` answers to `tool:files` as well. */
  abilities: string[];
  workspaceRule: ApprovalRule;
  /** The person's own rule, where they set one. It is ignored where the workspace's is locked. */
  personalRule: ApprovalRule | null;
  /** What holds: the stricter of the two, then the thread's modes where a thread was named. */
  effective: ApprovalRule;
  locked: boolean;
};

export type ToolSource = {
  kind: "builtin" | "plugin" | "connector";
  id: string;
  name: string;
};

export type ToolsList = {
  /** The thread the tools were read from: the one named, or the caller's latest. Null: none. */
  threadId: string | null;
  groups: { source: ToolSource; tools: ListedTool[] }[];
};

const Rule = Type.Union([
  Type.Literal("allow"),
  Type.Literal("ask"),
  Type.Literal("deny"),
  Type.Literal("off"),
]);
const Scope = Type.Optional(Type.Union([Type.Literal("workspace"), Type.Literal("personal")]));
const State = Type.Unsafe<RulesState>(Type.Any());

export const approvals = contract("approvals", {
  rules: op({
    scope: "workspace",
    input: Type.Object({ workspaceId: Type.Optional(Type.String()), scope: Scope }),
    output: State,
    description:
      "Everything a rule can be set for in a workspace, with the rules that are set. With scope `personal`, asked of the caller's own workspace: the rules they set for the threads they own.",
    doors: { http: { method: "GET", path: "/approvals/rules" } },
  }),
  setRules: op({
    scope: "workspace",
    kind: "write",
    input: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      /**
       * `workspace` (the default) is an admin's to set. `personal` is anyone's, in their own
       * workspace: it holds in the threads they own, in every workspace, and can only tighten.
       */
      scope: Scope,
      /** By subject id. A rule that is the subject's default is not kept. */
      rules: Type.Record(Type.String(), Rule),
      /** By subject id, for the workspace's rules: whether a person's own rule is ignored. */
      locked: Type.Optional(Type.Record(Type.String(), Type.Boolean())),
    }),
    output: State,
    description:
      "Set what the agent may do without asking: allow, ask first, never (`deny`: offered, and refused when called) or off (`off`: not offered to the model at all, and refused if called anyway). The stricter of the workspace's rule and the thread owner's own holds, in the order allow, ask, deny, off; a locked workspace rule holds alone.",
    doors: { http: { method: "PUT", path: "/approvals/rules" } },
  }),
  answer: op({
    scope: "thread",
    kind: "write",
    input: Type.Object({
      threadId: Type.String(),
      requestId: Type.String(),
      action: Type.Union([Type.Literal("once"), Type.Literal("always"), Type.Literal("deny")]),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description:
      "Answer something the agent asked to do. Whoever writes in the thread may: every member of the workspace in a shared thread, its owner and the people they invited in a private one. Others who can see it see who answered.",
    doors: { http: { method: "POST", path: "/approvals/:threadId/requests/:requestId" } },
  }),
  /** A person's own rules, as kept in their own workspace: for the threads they own. */
  held: op({
    scope: "workspace",
    internal: true,
    audit: false,
    input: Type.Object({ workspaceId: Type.String() }),
    output: Type.Object({ personal: Type.Record(Type.String(), Rule) }),
  }),
  ability: slot<Ability>({
    key: "id",
    description: "Something the agent can do, to set a rule for",
  }),
  changed: event(Type.Object({ workspaceId: Type.String() })),
});

export const tools = contract("tools", {
  list: op({
    scope: "app",
    input: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      threadId: Type.Optional(Type.String()),
    }),
    output: Type.Unsafe<ToolsList>(Type.Any()),
    description:
      "Every tool a thread of the caller's in a workspace is offered, by where it comes from, with the workspace's rule, the caller's own and what holds. With a thread, that thread's tools and modes; without, those of the caller's latest thread there, or the built-in abilities where they have none.",
    doors: { http: { method: "GET", path: "/tools" } },
  }),
  thread: op({
    scope: "thread",
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Unsafe<ToolsList>(Type.Any()),
    description: "Every tool a thread's agent has, with the rules and modes that hold in it",
    doors: { http: { method: "GET", path: "/threads/:threadId/tools" } },
  }),
});
