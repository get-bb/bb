import { contract, event, op, slot, Type } from "@do-code/plugin";
import type {
  SkillDetail as StoredSkillDetail,
  SkillSource as StoredSkillSource,
  SkillSummary as StoredSkillSummary,
} from "@do-code/protocol";

/**
 * Where a skill comes from. `bundled`: shipped by the app or a plugin. `agent`: written in the
 * workspace, by its agent or a person. `installed`: fetched from a URL. `repository`: a folder
 * in `.agents/skills/` of the directory a thread is working in, which only that thread sees.
 */
export type SkillSource = StoredSkillSource | "repository";

export type SkillSummary = Omit<StoredSkillSummary, "source"> & {
  source: SkillSource;
  /** Its scripts need a machine with real programs; a thread without one is not offered it. */
  needsRealPrograms?: boolean;
  /** For a skill in a repository: its folder on the machine. */
  directory?: string;
};

export type SkillDetail = SkillSummary & { contents: Record<string, string> };

/**
 * Who a skill the agent saves is for. `person`: whoever started the thread, kept with their own
 * workspace, which the agent does by itself. `workspace`: everyone in the thread's workspace,
 * which the agent can only ask for: an admin of the workspace has to answer.
 */
export type SkillScope = "person" | "workspace";

/** What a request to make a skill the workspace's carries in `data`. */
export type SkillRequestData = {
  /** `save`: write the skill as it is here. `install`: fetch it from `url`. */
  action: "save" | "install";
  /** The skill's name. Empty for one to install, which is named by what is fetched. */
  skill: string;
  description: string;
  url?: string;
  /** Whether the workspace has a skill of this name, which this would replace. */
  replaces: boolean;
  /** Every file of the skill, by path. */
  files: string[];
  /** Its SKILL.md, cut short when it is long. */
  content: string;
};

/** A skill as a plugin ships it. */
export type ShippedSkill = StoredSkillDetail & { needsRealPrograms?: boolean };

/**
 * Skills a plugin ships. They are offered in every workspace until a workspace removes or
 * rewrites one. `skills()` is called each time skills are listed, so it must be cheap and
 * always give the same answer.
 */
export type SkillsSource = { id: string; skills(): ShippedSkill[] };

const Summary = Type.Unsafe<SkillSummary>(Type.Any());
const Detail = Type.Unsafe<SkillDetail>(Type.Any());

// Absent, it is the workspace the call is made in: a thread's own, or the caller's personal one.
const workspaceId = Type.Optional(Type.String());
const name = Type.String({ maxLength: 64 });

export const skills = contract("skills", {
  list: op({
    scope: "workspace",
    audit: false,
    input: Type.Object({ workspaceId }),
    output: Type.Object({ skills: Type.Array(Summary) }),
    description: "The skills of a workspace: bundled, written and installed",
    doors: { http: { method: "GET", path: "/skills" } },
  }),
  get: op({
    scope: "workspace",
    audit: false,
    input: Type.Object({ workspaceId, name }),
    output: Detail,
    description: "One skill with the contents of its files",
    doors: { http: { method: "GET", path: "/skills/:name" } },
  }),
  /** Create or replace a skill from a complete set of files. */
  save: op({
    scope: "workspace",
    kind: "write",
    // Sizes are checked by the implementation, which can say which file was too large.
    input: Type.Object({
      workspaceId,
      name,
      files: Type.Record(Type.String(), Type.String()),
      /** Refuse when a skill of this name already exists. */
      create: Type.Optional(Type.Boolean()),
    }),
    output: Summary,
    description: "Write a skill for the workspace: its SKILL.md and any other files",
    doors: { http: { method: "PUT", path: "/skills/:name" } },
  }),
  install: op({
    scope: "workspace",
    kind: "write",
    input: Type.Object({ workspaceId, url: Type.String({ maxLength: 2000 }) }),
    output: Summary,
    description: "Install a skill from a GitHub folder or the URL of a SKILL.md",
    doors: { http: { method: "POST", path: "/skills/install", status: 201 } },
  }),
  setEnabled: op({
    scope: "workspace",
    kind: "write",
    input: Type.Object({ workspaceId, name, enabled: Type.Boolean() }),
    output: Summary,
    description: "Switch a skill on or off for the workspace's threads",
    doors: { http: { method: "PUT", path: "/skills/:name/enabled" } },
  }),
  remove: op({
    scope: "workspace",
    kind: "write",
    input: Type.Object({ workspaceId, name }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Remove a skill from the workspace",
    doors: { http: { method: "DELETE", path: "/skills/:name" } },
  }),
  answer: op({
    scope: "thread",
    kind: "write",
    // What every thread of a workspace is offered is a person's to decide, and never the agent's.
    person: true,
    // And an admin's, which the implementation checks, whoever's thread the request came up in:
    // so reading the thread is all it asks of them here.
    thread: "read",
    input: Type.Object({
      threadId: Type.String(),
      requestId: Type.String(),
      action: Type.Union([Type.Literal("approve"), Type.Literal("decline")]),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description:
      "Answer the agent's request to make a skill the workspace's. Only an admin of the workspace may.",
    doors: { http: { method: "POST", path: "/skills/:threadId/requests/:requestId" } },
  }),
  changed: event(Type.Object({ workspaceId: Type.String() })),
  source: slot<SkillsSource>({ key: "id", description: "Skills a plugin ships" }),
});
