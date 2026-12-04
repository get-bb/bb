/**
 * Do Code's own: what the two Tools pages show and which choices a row offers, worked out
 * from the server's answers and nothing else, so it can be tested without a page.
 *
 * A rule is `allow`, `ask`, `deny` ("Never": offered to the model, refused when called) or
 * `off` (not offered at all). What holds in a thread is the stricter of the workspace's rule
 * and the thread owner's own; a rule the workspace locked holds alone.
 */

export type ToolRule = "allow" | "ask" | "deny" | "off";

/** The order the choices are listed in. */
export const TOOL_RULES: ReadonlyArray<ToolRule> = [
  "off",
  "allow",
  "ask",
  "deny",
];

export const RULE_LABELS: Readonly<Record<ToolRule, string>> = {
  off: "Off",
  allow: "Allow",
  ask: "Ask first",
  deny: "Never",
};

const STRICTNESS: Readonly<Record<ToolRule, number>> = {
  allow: 0,
  ask: 1,
  deny: 2,
  off: 3,
};

/** Whether `rule` is stricter than `than`, in the order allow, ask, deny, off. */
export const isStricter = (rule: ToolRule, than: ToolRule): boolean =>
  STRICTNESS[rule] > STRICTNESS[than];

export const stricterOf = (one: ToolRule, other: ToolRule): ToolRule =>
  isStricter(other, one) ? other : one;

/** `ToolSource` in `plugins/approvals/contract.ts`. */
export interface ToolSource {
  readonly kind: "builtin" | "plugin" | "connector";
  readonly id: string;
  readonly name: string;
}

/** `ListedTool`: one tool, and the rules it answers to. */
export interface ListedTool {
  readonly name: string;
  readonly description: string;
  /** The subject a rule is set for to govern this tool, such as `tool:bash`. */
  readonly ability: string;
  readonly abilities: ReadonlyArray<string>;
  /** The workspace's rule: the server's, for everyone here. */
  readonly serverRule: ToolRule;
  readonly personalRule: ToolRule | null;
  readonly effective: ToolRule;
  readonly locked: boolean;
}

/** `ToolsList`: the answer of `GET /api/v1/tools`. */
export interface ToolsList {
  readonly threadId: string | null;
  readonly groups: ReadonlyArray<{
    readonly source: ToolSource;
    readonly tools: ReadonlyArray<ListedTool>;
  }>;
}

/** `Subject`: something a rule can be set for, an ability or one of the workspace's machines. */
export interface RuleSubject {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly kind: "tool" | "machine";
  readonly default: ToolRule;
}

/** `RulesState`: the answer of `GET` and `PUT /api/v1/approvals/rules`. */
export interface RulesState {
  readonly scope: "workspace" | "personal";
  readonly rules: Readonly<Record<string, ToolRule>>;
  readonly locked: ReadonlyArray<string>;
  readonly subjects: ReadonlyArray<RuleSubject>;
}

/** One row of a Tools page: a tool, an ability no listed tool stands for, or a machine. */
export interface ToolRow {
  /** The subject its rule is set under. Rows that share one change together. */
  readonly subject: string;
  readonly kind: "tool" | "ability" | "machine";
  readonly name: string;
  readonly description: string;
  /**
   * The workspace's rule for the row as a whole. A tool can answer to more than one subject
   * (`bash` answers to the rule for changing files as well): this is the strictest of them.
   */
  readonly workspaceRule: ToolRule;
  readonly personalRule: ToolRule | null;
  /** Whether a person's own rule is ignored for the row: any of its subjects is locked. */
  readonly locked: boolean;
  /** The workspace's rule and lock for `subject` alone: what the workspace page's controls set. */
  readonly subjectRule: ToolRule;
  readonly subjectLocked: boolean;
  /** The rule the subject answers to in a workspace that set none. */
  readonly default: ToolRule;
  /** The other rows of the page with the same subject, by name. */
  readonly shares: ReadonlyArray<string>;
  /** The other abilities the whole tool answers to, by label: the strictest of them shows. */
  readonly follows: ReadonlyArray<string>;
}

export interface ToolSection {
  readonly key: string;
  readonly title: string;
  /** Where the tools come from, in a word or two, beside the title. */
  readonly origin: string | null;
  readonly rows: ReadonlyArray<ToolRow>;
}

const ORIGINS: Readonly<Record<ToolSource["kind"], string>> = {
  builtin: "Built in",
  plugin: "Plugin",
  connector: "Connector",
};

/** The first sentence or line of a tool's description: the model's copy can run to pages. */
export function shortDescription(description: string): string {
  const line = description.trim().split(/\n/)[0]?.trim() ?? "";
  const sentence = /^(.{20,}?[.!?])(\s|$)/.exec(line)?.[1] ?? line;
  if (sentence.length <= 180) return sentence;
  // Cut between words where there is a word to cut after, so the row does not end mid-word.
  const cut = sentence.slice(0, 179);
  const space = cut.lastIndexOf(" ");
  return `${(space > 120 ? cut.slice(0, space) : cut).replace(/[\s,;:(]+$/, "")}…`;
}

/**
 * The page's sections: one for each place tools come from, then the abilities no listed tool
 * stands for whole (such as spending money, which is some calls of a tool), then the
 * workspace's machines where `machines` asks for them.
 */
export function toolSections(
  list: ToolsList,
  workspace: RulesState,
  personal: RulesState | null,
  options: { readonly machines: boolean },
): ReadonlyArray<ToolSection> {
  const subjects = new Map(
    workspace.subjects.map((subject) => [subject.id, subject]),
  );
  // A plugin may replace a tool of the same name (background commands replace `bash`), and
  // the server lists both. The model is offered one, so the page shows the first.
  const seen = new Set<string>();
  const groups = list.groups.map((group) => ({
    source: group.source,
    tools: group.tools.filter(
      (tool) => !seen.has(tool.name) && seen.add(tool.name),
    ),
  }));
  const sharing = new Map<string, string[]>();
  for (const group of groups) {
    for (const tool of group.tools) {
      sharing.set(tool.ability, [
        ...(sharing.get(tool.ability) ?? []),
        tool.name,
      ]);
    }
  }
  // Without a thread the server describes a tool by an ability's label, and for a tool an
  // ability covers only in part (`push`: "Force-push a branch") that label is not what the
  // row's rule governs: the row is the whole tool, and the ability has its own row below.
  const partial = new Set(
    workspace.subjects
      .filter((subject) => subject.kind === "tool" && !sharing.has(subject.id))
      .map((subject) => subject.label),
  );
  const describe = (tool: ListedTool) =>
    list.threadId === null && partial.has(tool.description)
      ? ""
      : shortDescription(tool.description);
  const sections: ToolSection[] = groups
    .filter((group) => group.tools.length > 0)
    .map((group) => ({
      key: `${group.source.kind}:${group.source.id}`,
      title: group.source.name,
      origin: ORIGINS[group.source.kind] ?? null,
      rows: group.tools.map((tool) => ({
        subject: tool.ability,
        kind: "tool" as const,
        name: tool.name,
        description: describe(tool),
        workspaceRule: tool.serverRule,
        personalRule: tool.personalRule,
        locked: tool.locked,
        subjectRule: workspace.rules[tool.ability] ?? "allow",
        subjectLocked: workspace.locked.includes(tool.ability),
        default: subjects.get(tool.ability)?.default ?? "allow",
        shares: (sharing.get(tool.ability) ?? []).filter(
          (name) => name !== tool.name,
        ),
        follows: tool.abilities
          .filter((id) => id !== tool.ability)
          .map((id) => subjects.get(id)?.label ?? id),
      })),
    }));

  const subjectRow = (subject: RuleSubject): ToolRow => ({
    subject: subject.id,
    kind: subject.kind === "machine" ? "machine" : "ability",
    name: subject.label,
    description: subject.description ?? "",
    workspaceRule: workspace.rules[subject.id] ?? "allow",
    personalRule: personal?.rules[subject.id] ?? null,
    locked: workspace.locked.includes(subject.id),
    subjectRule: workspace.rules[subject.id] ?? "allow",
    subjectLocked: workspace.locked.includes(subject.id),
    default: subject.default,
    shares: [],
    follows: [],
  });
  const abilities = workspace.subjects.filter(
    (subject) => subject.kind === "tool" && !sharing.has(subject.id),
  );
  if (abilities.length > 0) {
    sections.push({
      key: "abilities",
      title: "More the agent can do",
      origin: null,
      rows: abilities.map(subjectRow),
    });
  }
  const machines = workspace.subjects.filter(
    (subject) => subject.kind === "machine",
  );
  if (options.machines && machines.length > 0) {
    sections.push({
      key: "machines",
      title: "The workspace's machines",
      origin: null,
      rows: machines.map(subjectRow),
    });
  }
  return sections;
}

/** What holds in the person's own threads: the stricter of the two, or the locked one alone. */
export const holdingRule = (row: ToolRow): ToolRule =>
  row.locked || row.personalRule === null
    ? row.workspaceRule
    : stricterOf(row.workspaceRule, row.personalRule);

export interface RuleChoice {
  readonly rule: ToolRule;
  readonly label: string;
  readonly disabled: boolean;
}

export interface RuleChoices {
  /** The rule the control shows. */
  readonly value: ToolRule;
  readonly choices: ReadonlyArray<RuleChoice>;
  /** Every choice is closed, for this reason; null where something can be chosen. */
  readonly closed: string | null;
  /** Some choices are closed, for this reason; null where none are. */
  readonly limited: string | null;
}

/** A machine is used or not: it is not something the model is offered, so it has no Off. */
const rulesOf = (row: ToolRow, shown: ToolRule): ReadonlyArray<ToolRule> =>
  row.kind === "machine" && shown !== "off"
    ? TOOL_RULES.filter((rule) => rule !== "off")
    : TOOL_RULES;

/** The workspace page: every rule for the row's subject, for the owner; a member reads. */
export function workspaceChoices(
  row: ToolRow,
  ownerOnlyReason: string | null,
): RuleChoices {
  return {
    value: row.subjectRule,
    choices: rulesOf(row, row.subjectRule).map((rule) => ({
      rule,
      label:
        rule === row.default
          ? `${RULE_LABELS[rule]} (default)`
          : RULE_LABELS[rule],
      disabled: ownerOnlyReason !== null,
    })),
    closed: ownerOnlyReason,
    limited: null,
  };
}

export const LOCKED_REASON =
  "The owner locked this for the workspace, so your own rule is not used here.";

/**
 * The personal page: the workspace is the ceiling. A choice looser than the workspace's rule
 * is closed, and a locked row is closed whole.
 */
export function personalChoices(row: ToolRow): RuleChoices {
  const value = holdingRule(row);
  const looser = (rule: ToolRule) => isStricter(row.workspaceRule, rule);
  const rules = rulesOf(row, value);
  return {
    value,
    choices: rules.map((rule) => ({
      rule,
      label: RULE_LABELS[rule],
      disabled: row.locked || looser(rule),
    })),
    closed: row.locked ? LOCKED_REASON : null,
    limited:
      !row.locked && rules.some(looser)
        ? `The workspace says ${RULE_LABELS[row.workspaceRule]}: you can make this stricter for yourself, not looser.`
        : null,
  };
}

/**
 * The rule to save as the person's own for a choice made on the personal page. A person's
 * rule can only tighten, so one that is no stricter than the workspace's says nothing: it is
 * saved as `allow`, which removes the person's rule and leaves the workspace's to hold.
 */
export const personalRuleToSave = (choice: ToolRule, row: ToolRow): ToolRule =>
  isStricter(choice, row.workspaceRule) ? choice : "allow";

/** The sentence under a row of the personal page: the workspace's rule beside the person's. */
export function personalSummary(row: ToolRow): string {
  const workspace = `Workspace: ${RULE_LABELS[row.workspaceRule]}`;
  if (row.locked) return `${workspace}, locked. ${LOCKED_REASON}`;
  if (row.personalRule === null)
    return `${workspace}. You have no rule of your own.`;
  const yours = `Yours: ${RULE_LABELS[row.personalRule]}`;
  return isStricter(row.personalRule, row.workspaceRule)
    ? `${workspace}. ${yours}, in every thread you own.`
    : `${workspace}. ${yours}, which the workspace's already covers here.`;
}

/** The sentence under a row of the workspace page. */
export function workspaceSummary(row: ToolRow): string {
  const set =
    row.subjectRule === row.default
      ? `No rule is set, so the default holds: ${RULE_LABELS[row.default]}.`
      : `Set for the workspace. The default is ${RULE_LABELS[row.default]}.`;
  return row.subjectLocked
    ? `${set} Locked: people's own rules are not used.`
    : set;
}

/**
 * The sentence about the other rules a tool answers to; null where it answers to one. On the
 * workspace page it says what holds when another rule is stricter than the row's own.
 */
export function followsSummary(
  row: ToolRow,
  scope: "workspace" | "personal",
): string | null {
  if (row.follows.length === 0) return null;
  const also = `Also answers to the rule for: ${row.follows.join(", ")}.`;
  if (scope === "personal") return also;
  const stricter = isStricter(row.workspaceRule, row.subjectRule)
    ? ` That one is stricter, so ${RULE_LABELS[row.workspaceRule]} holds.`
    : "";
  const locked = row.locked && !row.subjectLocked ? " It is locked there." : "";
  return `${also}${stricter}${locked}`;
}
