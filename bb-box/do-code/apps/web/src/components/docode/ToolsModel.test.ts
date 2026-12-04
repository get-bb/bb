import { describe, expect, it } from "vite-plus/test";

import {
  LOCKED_REASON,
  followsSummary,
  holdingRule,
  personalChoices,
  personalRuleToSave,
  personalSummary,
  shortDescription,
  toolSections,
  workspaceChoices,
  workspaceSummary,
  type ListedTool,
  type RulesState,
  type ToolRow,
  type ToolRule,
  type ToolsList,
} from "./ToolsModel";

const row = (over: Partial<ToolRow> = {}): ToolRow => ({
  subject: "tool:bash",
  kind: "tool",
  name: "bash",
  description: "Run commands",
  workspaceRule: "allow",
  personalRule: null,
  locked: false,
  subjectRule: over.workspaceRule ?? "allow",
  subjectLocked: over.locked ?? false,
  default: "allow",
  shares: [],
  follows: [],
  ...over,
});

const open = (choices: ReturnType<typeof personalChoices>): ToolRule[] =>
  choices.choices
    .filter((choice) => !choice.disabled)
    .map((choice) => choice.rule);

const tool = (
  name: string,
  ability: string,
  over: Partial<ListedTool> = {},
): ListedTool => ({
  name,
  description: `${name} does its thing.`,
  ability,
  abilities: [ability],
  serverRule: "allow",
  personalRule: null,
  effective: "allow",
  locked: false,
  ...over,
});

describe("the personal Tools page: the workspace is the ceiling", () => {
  it("offers every rule where the workspace allows", () => {
    const choices = personalChoices(row());
    expect(choices.choices.map((choice) => choice.rule)).toEqual([
      "off",
      "allow",
      "ask",
      "deny",
    ]);
    expect(open(choices)).toEqual(["off", "allow", "ask", "deny"]);
    expect(choices).toMatchObject({
      value: "allow",
      closed: null,
      limited: null,
    });
  });

  it("closes what would loosen the workspace's rule, and says why", () => {
    const asked = personalChoices(row({ workspaceRule: "ask" }));
    expect(open(asked)).toEqual(["off", "ask", "deny"]);
    expect(asked.value).toBe("ask");
    expect(asked.closed).toBeNull();
    expect(asked.limited).toBe(
      "The workspace says Ask first: you can make this stricter for yourself, not looser.",
    );

    expect(open(personalChoices(row({ workspaceRule: "deny" })))).toEqual([
      "off",
      "deny",
    ]);
    const off = personalChoices(row({ workspaceRule: "off" }));
    expect(open(off)).toEqual(["off"]);
    expect(off.limited).toContain("The workspace says Off");
  });

  it("closes a locked row whole, whatever the person set", () => {
    const locked = personalChoices(row({ locked: true, personalRule: "off" }));
    expect(open(locked)).toEqual([]);
    expect(locked).toMatchObject({
      value: "allow",
      closed: LOCKED_REASON,
      limited: null,
    });
  });

  it("shows what holds: the stricter of the two, or the locked one alone", () => {
    expect(
      holdingRule(row({ workspaceRule: "ask", personalRule: "off" })),
    ).toBe("off");
    expect(
      holdingRule(row({ workspaceRule: "deny", personalRule: "ask" })),
    ).toBe("deny");
    expect(holdingRule(row({ workspaceRule: "ask" }))).toBe("ask");
    expect(
      holdingRule(
        row({ workspaceRule: "ask", personalRule: "off", locked: true }),
      ),
    ).toBe("ask");
  });

  it("saves only a rule that tightens: the workspace's own rule removes the person's", () => {
    expect(personalRuleToSave("ask", row())).toBe("ask");
    expect(personalRuleToSave("off", row({ workspaceRule: "deny" }))).toBe(
      "off",
    );
    expect(personalRuleToSave("allow", row({ personalRule: "ask" }))).toBe(
      "allow",
    );
    expect(
      personalRuleToSave(
        "ask",
        row({ workspaceRule: "ask", personalRule: "deny" }),
      ),
    ).toBe("allow");
  });

  it("says the workspace's rule beside the person's own", () => {
    expect(personalSummary(row())).toBe(
      "Workspace: Allow. You have no rule of your own.",
    );
    expect(personalSummary(row({ personalRule: "ask" }))).toBe(
      "Workspace: Allow. Yours: Ask first, in every thread you own.",
    );
    expect(
      personalSummary(row({ workspaceRule: "deny", personalRule: "ask" })),
    ).toBe(
      "Workspace: Never. Yours: Ask first, which the workspace's already covers here.",
    );
    expect(personalSummary(row({ workspaceRule: "ask", locked: true }))).toBe(
      `Workspace: Ask first, locked. ${LOCKED_REASON}`,
    );
  });

  it("gives a machine no Off, unless that is what it is set to", () => {
    const machine = row({
      kind: "machine",
      subject: "machine:box",
      name: "box",
    });
    expect(
      personalChoices(machine).choices.map((choice) => choice.rule),
    ).toEqual(["allow", "ask", "deny"]);
    expect(
      workspaceChoices(
        { ...machine, workspaceRule: "off", subjectRule: "off" },
        null,
      ).choices.map((choice) => choice.rule),
    ).toEqual(["off", "allow", "ask", "deny"]);
  });
});

describe("the workspace Tools page", () => {
  it("offers the owner every rule and marks the default", () => {
    const choices = workspaceChoices(row({ workspaceRule: "ask" }), null);
    expect(choices).toMatchObject({
      value: "ask",
      closed: null,
      limited: null,
    });
    expect(
      choices.choices.map((choice) => [choice.label, choice.disabled]),
    ).toEqual([
      ["Off", false],
      ["Allow (default)", false],
      ["Ask first", false],
      ["Never", false],
    ]);
  });

  it("is read-only for a member, with the reason", () => {
    const choices = workspaceChoices(row(), "Only the owner can change this.");
    expect(choices.closed).toBe("Only the owner can change this.");
    expect(choices.choices.every((choice) => choice.disabled)).toBe(true);
  });

  it("shows the row's own rule, and says when another rule the tool answers to is stricter", () => {
    const bash = row({
      workspaceRule: "deny",
      subjectRule: "ask",
      locked: true,
      subjectLocked: false,
      follows: ["Create and change files"],
    });
    expect(workspaceChoices(bash, null).value).toBe("ask");
    expect(workspaceSummary(bash)).toBe(
      "Set for the workspace. The default is Allow.",
    );
    expect(followsSummary(bash, "workspace")).toBe(
      "Also answers to the rule for: Create and change files. That one is stricter, so Never holds. It is locked there.",
    );
    expect(followsSummary(bash, "personal")).toBe(
      "Also answers to the rule for: Create and change files.",
    );
    expect(
      followsSummary(
        { ...bash, workspaceRule: "ask", locked: false },
        "workspace",
      ),
    ).toBe("Also answers to the rule for: Create and change files.");
    expect(followsSummary(row(), "workspace")).toBeNull();
    // The person's page goes by what holds for the tool as a whole.
    expect(personalChoices(bash)).toMatchObject({
      value: "deny",
      closed: LOCKED_REASON,
    });
  });

  it("says whether a rule is set, and whether it is locked", () => {
    expect(workspaceSummary(row())).toBe(
      "No rule is set, so the default holds: Allow.",
    );
    expect(workspaceSummary(row({ workspaceRule: "deny", locked: true }))).toBe(
      "Set for the workspace. The default is Allow. Locked: people's own rules are not used.",
    );
  });
});

describe("the sections of a Tools page", () => {
  const list: ToolsList = {
    threadId: "t1",
    groups: [
      {
        source: { kind: "builtin", id: "core", name: "Do Code" },
        tools: [
          tool("bash", "tool:bash", {
            abilities: ["tool:bash", "tool:files"],
            serverRule: "ask",
          }),
          tool("write", "tool:files"),
          tool("edit", "tool:files", { personalRule: "off", locked: true }),
        ],
      },
      {
        source: { kind: "connector", id: "c1", name: "Linear" },
        tools: [tool("linear_search", "tool:linear_search")],
      },
      { source: { kind: "plugin", id: "empty", name: "Empty" }, tools: [] },
    ],
  };
  const workspace: RulesState = {
    scope: "workspace",
    rules: { "tool:bash": "ask", "tool:spend": "ask", "machine:box": "deny" },
    locked: ["tool:files", "tool:spend"],
    subjects: [
      {
        id: "tool:bash",
        label: "Run commands",
        kind: "tool",
        default: "allow",
      },
      {
        id: "tool:files",
        label: "Create and change files",
        kind: "tool",
        default: "allow",
      },
      {
        id: "tool:spend",
        label: "Spend money",
        description: "Paid calls.",
        kind: "tool",
        default: "ask",
      },
      { id: "machine:box", label: "box", kind: "machine", default: "allow" },
    ],
  };
  const personal: RulesState = {
    scope: "personal",
    rules: { "tool:spend": "off" },
    locked: [],
    subjects: [],
  };

  it("groups tools by where they come from, then abilities without a tool, then machines", () => {
    const sections = toolSections(list, workspace, personal, {
      machines: true,
    });
    expect(sections.map((section) => [section.title, section.origin])).toEqual([
      ["Do Code", "Built in"],
      ["Linear", "Connector"],
      ["More the agent can do", null],
      ["The workspace's machines", null],
    ]);
    const [core, , more, machines] = sections;
    expect(
      core!.rows.map((item) => [
        item.name,
        item.subject,
        item.shares,
        item.follows,
      ]),
    ).toEqual([
      ["bash", "tool:bash", [], ["Create and change files"]],
      ["write", "tool:files", ["edit"], []],
      ["edit", "tool:files", ["write"], []],
    ]);
    expect(core!.rows[0]).toMatchObject({
      workspaceRule: "ask",
      subjectRule: "ask",
      subjectLocked: false,
    });
    expect(core!.rows[2]).toMatchObject({
      personalRule: "off",
      locked: true,
      subjectLocked: true,
    });
    expect(more!.rows).toMatchObject([
      {
        kind: "ability",
        name: "Spend money",
        workspaceRule: "ask",
        personalRule: "off",
        locked: true,
        default: "ask",
      },
    ]);
    expect(machines!.rows).toMatchObject([
      { kind: "machine", name: "box", workspaceRule: "deny" },
    ]);
  });

  it("shows a tool once where a plugin replaced one of the same name", () => {
    const twice: ToolsList = {
      threadId: "t1",
      groups: [
        {
          source: { kind: "builtin", id: "coding-tools", name: "Coding tools" },
          tools: [tool("bash", "tool:bash")],
        },
        {
          source: {
            kind: "builtin",
            id: "commands",
            name: "Background commands",
          },
          tools: [
            tool("bash", "tool:bash"),
            tool("background", "tool:background"),
          ],
        },
        {
          source: { kind: "builtin", id: "again", name: "Again" },
          tools: [tool("bash", "tool:bash")],
        },
      ],
    };
    const sections = toolSections(twice, { ...workspace, subjects: [] }, null, {
      machines: false,
    });
    expect(
      sections.map((section) => [
        section.title,
        section.rows.map((item) => item.name),
      ]),
    ).toEqual([
      ["Coding tools", ["bash"]],
      ["Background commands", ["background"]],
    ]);
    expect(sections[0]!.rows[0]!.shares).toEqual([]);
  });

  it("does not describe a whole tool by an ability that is only part of it", () => {
    const none: ToolsList = {
      threadId: null,
      groups: [
        {
          source: { kind: "builtin", id: "core", name: "Do Code" },
          tools: [
            tool("push", "tool:push", { description: "Spend money" }),
            tool("bash", "tool:bash", { description: "Run commands" }),
          ],
        },
      ],
    };
    const [core, more] = toolSections(none, workspace, null, {
      machines: false,
    });
    expect(core!.rows.map((item) => [item.name, item.description])).toEqual([
      ["push", ""],
      ["bash", "Run commands"],
    ]);
    expect(more!.rows.map((item) => item.name)).toEqual([
      "Create and change files",
      "Spend money",
    ]);
    // With a thread the description is the tool's own, whatever it says.
    const [threaded] = toolSections(
      { ...none, threadId: "t1" },
      workspace,
      null,
      {
        machines: false,
      },
    );
    expect(threaded!.rows[0]!.description).toBe("Spend money");
  });

  it("leaves the machines to the workspace's page", () => {
    const sections = toolSections(list, workspace, personal, {
      machines: false,
    });
    expect(sections.map((section) => section.key)).toEqual([
      "builtin:core",
      "connector:c1",
      "abilities",
    ]);
  });

  it("shows a tool's description as one sentence", () => {
    expect(
      shortDescription(
        "Run a shell command on the machine. It returns the output.\n\nMore.",
      ),
    ).toBe("Run a shell command on the machine.");
    expect(shortDescription("Run commands")).toBe("Run commands");
    expect(shortDescription(`${"x".repeat(300)}`)).toHaveLength(180);
    const long = shortDescription(`Pin a page ${"word ".repeat(60)}`.trim());
    expect(long.endsWith("word…")).toBe(true);
    expect(long.length).toBeLessThanOrEqual(180);
  });
});
