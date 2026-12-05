import { contract, event, op, slot, Type } from "@bb-box/agents-plugin";
import type {
  SkillDetail as StoredSkillDetail,
  SkillSource as StoredSkillSource,
  SkillSummary as StoredSkillSummary,
} from "@bb-box/agents-protocol";

/**
 * Where a skill comes from. `bundled`: shipped by the app or a plugin. `agent`: written in the
 * server or for a person, by the agent or a person. `installed`: fetched from a URL. `repository`: a folder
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
 * Who a skill the agent saves is for. `person`: whoever started the thread, kept in their own
 * store, which the agent does by itself. `workspace`: everyone, which the agent can only ask
 * for: the owner has to answer.
 */
export type SkillScope = "person" | "workspace";

/** What a request to make a skill everyone's carries in `data`. */
export type SkillRequestData = {
  /** `save`: write the skill as it is here. `install`: fetch it from `url`. */
  action: "save" | "install";
  /** The skill's name. Empty for one to install, which is named by what is fetched. */
  skill: string;
  description: string;
  url?: string;
  /** Whether everyone has a skill of this name already, which this would replace. */
  replaces: boolean;
  /** Every file of the skill, by path. */
  files: string[];
  /** Its SKILL.md, cut short when it is long. */
  content: string;
};

/** A skill as a plugin ships it. */
export type ShippedSkill = StoredSkillDetail & { needsRealPrograms?: boolean };

/**
 * Skills a plugin ships. They are offered until they are removed or rewritten. `skills()` is called each time skills are listed, so it must be cheap and
 * always give the same answer.
 */
export type SkillsSource = { id: string; skills(): ShippedSkill[] };

const Summary = Type.Unsafe<SkillSummary>(Type.Any());
const Detail = Type.Unsafe<SkillDetail>(Type.Any());

/**
 * Whose skills: `person`, the caller's own (from a thread, its starter's), or `workspace` (the
 * default), everyone's.
 */
const Whose = Type.Union([Type.Literal("person"), Type.Literal("workspace")]);
const own = (input: { scope?: string }) => input.scope === "person";
const name = Type.String({ maxLength: 64 });

export const skills = contract("skills", {
  list: op({
    scope: "store",
    audit: false,
    input: Type.Object({ scope: Type.Optional(Whose) }),
    own,
    output: Type.Object({ skills: Type.Array(Summary) }),
    description:
      "The skills of everyone, or (`person`) the caller's own: bundled, written and installed",
    doors: { http: { method: "GET", path: "/skills" } },
  }),
  get: op({
    scope: "store",
    audit: false,
    input: Type.Object({ scope: Type.Optional(Whose), name }),
    own,
    output: Detail,
    description: "One skill with the contents of its files",
    doors: { http: { method: "GET", path: "/skills/:name" } },
  }),
  /** Create or replace a skill from a complete set of files. */
  save: op({
    scope: "store",
    kind: "write",
    // Sizes are checked by the implementation, which can say which file was too large.
    input: Type.Object({
      scope: Type.Optional(Whose),
      name,
      files: Type.Record(Type.String(), Type.String()),
      /** Refuse when a skill of this name already exists. */
      create: Type.Optional(Type.Boolean()),
    }),
    own,
    output: Summary,
    description: "Write a skill: its SKILL.md and any other files",
    doors: { http: { method: "PUT", path: "/skills/:name" } },
  }),
  install: op({
    scope: "store",
    kind: "write",
    input: Type.Object({
      scope: Type.Optional(Whose),
      url: Type.String({ maxLength: 2000 }),
    }),
    own,
    output: Summary,
    description:
      "Install a skill from a GitHub folder or the URL of a SKILL.md",
    doors: { http: { method: "POST", path: "/skills/install", status: 201 } },
  }),
  setEnabled: op({
    scope: "store",
    kind: "write",
    input: Type.Object({
      scope: Type.Optional(Whose),
      name,
      enabled: Type.Boolean(),
    }),
    own,
    output: Summary,
    description: "Switch a skill on or off for the threads that are offered it",
    doors: { http: { method: "PUT", path: "/skills/:name/enabled" } },
  }),
  remove: op({
    scope: "store",
    kind: "write",
    input: Type.Object({ scope: Type.Optional(Whose), name }),
    own,
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Remove a skill",
    doors: { http: { method: "DELETE", path: "/skills/:name" } },
  }),
  answer: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    // What every thread is offered is a person's to decide, and never the agent's: the
    // thread's creator, who alone answers in it, and only if they are the server's owner, which
    // the implementation checks. In a member's thread such a request can only be declined.
    person: true,
    input: Type.Object({
      threadId: Type.String(),
      requestId: Type.String(),
      action: Type.Union([Type.Literal("approve"), Type.Literal("decline")]),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description:
      "Answer the agent's request to make a skill everyone's. Only the owner may.",
    doors: {
      http: { method: "POST", path: "/skills/:threadId/requests/:requestId" },
    },
  }),
  changed: event(Type.Object({ scope: Whose })),
  source: slot<SkillsSource>({
    key: "id",
    description: "Skills a plugin ships",
  }),
});
