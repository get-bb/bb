import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  customAcpAgentDefinition,
  formatCustomAcpProviderId,
  parseCustomAcpAgents,
  type AcpAgentDefinition,
  type CustomAcpAgent,
} from "./agents.js";
import { acpProviderDeclaration } from "./declaration.js";
import { KNOWN_ACP_AGENTS, RESERVED_ACP_PROVIDER_IDS } from "./known-agents.js";
import { REGISTRY_ICON_AGENT_IDS } from "./registry-icons.js";
import { experimental_acpLaunchSpecSchema } from "@get-bb/plugin-sdk/provider-bridge/acp";

const reserved = RESERVED_ACP_PROVIDER_IDS;

describe("parseCustomAcpAgents", () => {
  it("keeps a well-formed agent and defaults what it left out", () => {
    const parsed = parseCustomAcpAgents({
      entries: [{ id: "amp", displayName: "Amp", command: "amp" }],
      reservedProviderIds: reserved,
    });

    expect(parsed.problems).toEqual([]);
    expect(parsed.agents).toEqual([
      {
        id: "amp",
        displayName: "Amp",
        command: "amp",
        args: [],
        env: {},
        supportsManualCompaction: false,
      },
    ]);
  });

  it("reports a malformed entry, a shadowed built-in, and a duplicate", () => {
    const parsed = parseCustomAcpAgents({
      entries: [
        { id: "Bad Slug", displayName: "x", command: "x" },
        { id: "grok", displayName: "Mine", command: "mine" },
        { id: "amp", displayName: "Amp", command: "amp" },
        { id: "amp", displayName: "Amp again", command: "amp" },
      ],
      reservedProviderIds: reserved,
    });

    expect(parsed.agents.map((agent) => agent.id)).toEqual(["amp"]);
    expect(parsed.problems).toHaveLength(3);
    expect(parsed.problems[1]).toContain(
      'resolves to built-in provider "acp-grok"',
    );
    expect(parsed.problems[2]).toContain("configured more than once");
  });

  it("rejects the legacy logo field the setting never had", () => {
    const parsed = parseCustomAcpAgents({
      entries: [
        {
          id: "amp",
          displayName: "Amp",
          command: "amp",
          logo: "/home/user/amp.svg",
        },
      ],
      reservedProviderIds: reserved,
    });

    expect(parsed.agents).toEqual([]);
    expect(parsed.problems[0]).toContain("is not a valid agent");
  });

  it("only accepts entries whose launch spec the bridge will parse", () => {
    const parsed = parseCustomAcpAgents({
      entries: [
        {
          id: "amp",
          displayName: "Amp",
          command: "amp",
          args: ["acp"],
          env: { AMP_TOKEN: "x" },
          modelCli: { listArgs: ["--models"], primaryModels: ["amp-1"] },
          reasoningCli: {
            flag: "--effort",
            supportedLevels: ["low", "high"],
            levelValues: { low: "cheap", high: "deep" },
            defaultLevel: "high",
          },
          nativeReasoning: {
            configId: "effort",
            supportedLevels: ["medium"],
            levelValues: { medium: "balanced" },
          },
          nativeSkillRoots: { user: [".amp/skills"], project: [".amp"] },
          permissionCli: { full: ["--dangerous"] },
        },
      ],
      reservedProviderIds: reserved,
    });

    expect(parsed.problems).toEqual([]);
    const [agent] = parsed.agents;
    if (agent === undefined) throw new Error("expected the agent to parse");
    const launch = customAcpAgentDefinition(agent).launch;
    expect(experimental_acpLaunchSpecSchema.safeParse(launch).success).toBe(
      true,
    );
    expect(launch.nativeSkillRoots).toEqual({
      user: [".amp/skills"],
      project: [".amp"],
    });
  });

  it.each([
    ["an absolute skill root", { nativeSkillRoots: { user: ["/etc/skills"] } }],
    [
      "an empty level id",
      { reasoningCli: { flag: "-e", supportedLevels: [""] } },
    ],
    [
      "a default level it does not support",
      {
        reasoningCli: {
          flag: "-e",
          supportedLevels: ["low"],
          defaultLevel: "high",
        },
      },
    ],
    ["an unknown skill-root shape", { nativeSkillRoots: { argFlag: "-s" } }],
  ])("rejects %s", (_label, extra) => {
    const parsed = parseCustomAcpAgents({
      entries: [{ id: "amp", displayName: "Amp", command: "amp", ...extra }],
      reservedProviderIds: reserved,
    });

    expect(parsed.agents).toEqual([]);
    expect(parsed.problems).toHaveLength(1);
  });
});

describe("custom agent icons", () => {
  const iconFor = (id: string) => {
    const [agent] = parseCustomAcpAgents({
      entries: [{ id, displayName: id, command: id }],
      reservedProviderIds: reserved,
    }).agents;
    if (agent === undefined) throw new Error(`agent ${id} did not parse`);
    return customAcpAgentDefinition(agent).icon;
  };

  it("gives an agent from the ACP registry its registry icon and any other agent the toolbox", () => {
    expect(iconFor("pi-acp")).toBe("provider-acp/registry-pi-acp");
    expect(iconFor("my-own-agent")).toBe("Toolbox");
  });

  it("ships and declares an icon file for every registry agent it names", () => {
    const manifest = z
      .object({
        bb: z.object({
          branding: z.object({
            experimental_icons: z.record(z.string(), z.string()),
          }),
        }),
      })
      .parse(
        JSON.parse(
          readFileSync(new URL("../package.json", import.meta.url), "utf8"),
        ),
      );
    const declared = manifest.bb.branding.experimental_icons;
    for (const agentId of REGISTRY_ICON_AGENT_IDS) {
      const path = declared[`registry-${agentId}`];
      expect(path).toBe(`./icons/registry-${agentId}.svg`);
      expect(
        existsSync(
          new URL(`../icons/registry-${agentId}.svg`, import.meta.url),
        ),
      ).toBe(true);
    }
    expect(
      Object.keys(declared).filter((name) => name.startsWith("registry-")),
    ).toHaveLength(REGISTRY_ICON_AGENT_IDS.length);
  });
});

describe("customAcpAgentDefinition", () => {
  it("carries the launch spec and drops a model CLI with nothing to list", () => {
    const [agent] = parseCustomAcpAgents({
      entries: [
        {
          id: "amp",
          displayName: "Amp",
          command: "amp",
          args: ["acp"],
          env: { AMP_TOKEN: "x" },
          cwd: "/srv/amp",
          modelCli: { listArgs: [], primaryModels: [] },
          supportsManualCompaction: true,
        },
      ],
      reservedProviderIds: reserved,
    }).agents;
    if (agent === undefined) throw new Error("expected the agent to parse");
    const definition = customAcpAgentDefinition(agent);

    expect(definition.id).toBe(formatCustomAcpProviderId("amp"));
    expect(definition.launch).toEqual({
      displayName: "Amp",
      command: "amp",
      args: ["acp"],
      env: { AMP_TOKEN: "x" },
      cwd: "/srv/amp",
    });
    expect(definition.supportsManualCompaction).toBe(true);
    expect(definition.fork).toBe("none");
  });
});

describe("ACP registry agent hints", () => {
  const definitionFor = (id: string): AcpAgentDefinition => {
    const [agent] = parseCustomAcpAgents({
      entries: [
        {
          id,
          displayName: "Qoder CLI",
          command: "npx",
          args: ["-y", "@qoder-ai/qodercli@1.1.104", "--acp"],
        },
      ],
      reservedProviderIds: reserved,
    }).agents;
    if (agent === undefined) throw new Error(`agent ${id} did not parse`);
    return customAcpAgentDefinition(agent);
  };

  it("merges Qoder's sign-in, install, fork and skill roots into a configured agent", () => {
    expect(definitionFor("qoder")).toEqual({
      id: "acp-qoder",
      displayName: "Qoder CLI",
      icon: "provider-acp/registry-qoder",
      launch: {
        displayName: "Qoder CLI",
        command: "npx",
        args: ["-y", "@qoder-ai/qodercli@1.1.104", "--acp"],
        env: {},
        nativeSkillRoots: {
          user: [".qoder/skills"],
          project: [
            ".qoder/skills",
            { path: ".agents/skills", ancestors: true },
          ],
        },
      },
      signInCommand: "qoder login",
      installUrl: "https://docs.qoder.com/cli/acp",
      visibility: "always",
      fork: "tip",
      supportsManualCompaction: false,
    });
  });

  it("declares Qoder's hints through the provider declaration", () => {
    const declaration = acpProviderDeclaration(definitionFor("qoder"));

    expect(declaration.id).toBe("acp-qoder");
    expect(declaration.strings?.signInHint).toBe(
      "Run `qoder login` on the machine to sign in.",
    );
    expect(declaration.strings?.expiredHint).toBe(
      "Your Qoder CLI session expired. Run `qoder login`, then reload.",
    );
    expect(declaration.strings?.installUrl).toBe(
      "https://docs.qoder.com/cli/acp",
    );
    expect(declaration.capabilities.fork).toBe("tip");
    expect(declaration.experimental_nativeSkillRoots).toEqual({
      user: [".qoder/skills"],
      project: [".qoder/skills", { path: ".agents/skills", ancestors: true }],
    });
  });

  it("lets a configured agent's own skill roots win over the Qoder hint", () => {
    const definition = customAcpAgentDefinition({
      id: "qoder",
      displayName: "Qoder CLI (custom)",
      command: "qoder-custom",
      args: ["--acp"],
      env: {},
      nativeSkillRoots: { user: [".private/skills"], project: [] },
      supportsManualCompaction: false,
    });

    expect(definition.launch.nativeSkillRoots).toEqual({
      user: [".private/skills"],
      project: [],
    });
    expect(definition.signInCommand).toBe("qoder login");
  });

  it("leaves an agent without a hint alone", () => {
    const definition = customAcpAgentDefinition({
      id: "amp",
      displayName: "Amp",
      command: "amp",
      args: ["acp"],
      env: {},
      supportsManualCompaction: false,
    });

    expect(definition.signInCommand).toBeUndefined();
    expect(definition.installUrl).toBeUndefined();
    expect(definition.launch.nativeSkillRoots).toBeUndefined();
    expect(definition.fork).toBe("none");
  });
});

describe("custom agents that report usage", () => {
  const parse = (entry: Record<string, unknown>) => {
    const [agent] = parseCustomAcpAgents({
      entries: [entry],
      reservedProviderIds: reserved,
    }).agents;
    if (agent === undefined) throw new Error("expected the agent to parse");
    return agent;
  };

  it("declares the usage capability when the entry asks for it", () => {
    const agent = parse({
      id: "grok-pooled",
      displayName: "Grok Build (pooled)",
      command: "grok-route",
      args: ["agent", "stdio"],
      dialect: "grok",
      providerUsage: true,
    });

    expect(customAcpAgentDefinition(agent).providerUsage).toBe(true);
    expect(
      acpProviderDeclaration(customAcpAgentDefinition(agent)).maintenance
        ?.usage,
    ).toBe(true);
  });

  it("stays out of the usage surface by default", () => {
    const agent = parse({
      id: "amp-plain",
      displayName: "Amp",
      command: "amp",
      args: ["acp"],
    });

    expect(customAcpAgentDefinition(agent).providerUsage).toBeUndefined();
    expect(
      acpProviderDeclaration(customAcpAgentDefinition(agent)).maintenance
        ?.usage,
    ).toBe(false);
  });

  it("reads an opencode agent's models and modes per workspace and any other agent's once per machine", () => {
    const scopeOf = (agent: AcpAgentDefinition) =>
      acpProviderDeclaration(agent).models?.scope;
    const custom = (dialect: string | undefined) =>
      customAcpAgentDefinition(
        parse({
          id: "routed",
          displayName: "Routed",
          command: "routed",
          args: ["acp"],
          ...(dialect === undefined ? {} : { dialect }),
        }),
      );

    expect(
      KNOWN_ACP_AGENTS.filter((agent) => scopeOf(agent) === "workspace").map(
        (agent) => agent.id,
      ),
    ).toEqual(["acp-opencode"]);
    expect(scopeOf(custom("opencode"))).toBe("workspace");
    expect(scopeOf(custom("grok"))).toBe("host");
    expect(scopeOf(custom(undefined))).toBe("host");
  });
});

describe("acpProviderDeclaration", () => {
  it("declares no skill roots for an agent that names none", () => {
    for (const agent of KNOWN_ACP_AGENTS) {
      if (agent.launch.nativeSkillRoots !== undefined) continue;
      expect(
        acpProviderDeclaration(agent).experimental_nativeSkillRoots,
      ).toBeUndefined();
    }
  });

  it("groups every agent under the acp family instead of an id prefix", () => {
    for (const agent of KNOWN_ACP_AGENTS) {
      expect(acpProviderDeclaration(agent).family).toBe("acp");
    }
  });

  it("declares each known agent's own fork support and dialect", () => {
    const byId = new Map(
      KNOWN_ACP_AGENTS.map((agent) => [
        agent.id,
        acpProviderDeclaration(agent),
      ]),
    );

    expect(byId.get("acp-grok")?.capabilities.fork).toBe("none");
    expect(byId.get("acp-opencode")?.capabilities.fork).toBe("tip");
    expect(byId.get("acp-grok")?.experimental_bridgeOptions).toMatchObject({
      acpDialect: "grok",
      acpLaunchSpec: {
        command: "grok",
        args: ["agent", "stdio"],
        permissionCli: {
          full: ["--always-approve"],
          insertAfterArgs: 1,
        },
      },
    });
    expect(
      byId.get("acp-grok")?.experimental_bridgeOptions?.["acpLaunchSpec"],
    ).not.toHaveProperty("modelCli");
    expect(
      byId.get("acp-grok")?.experimental_bridgeOptions?.["acpLaunchSpec"],
    ).not.toHaveProperty("reasoningCli");
    expect(byId.get("acp-opencode")?.experimental_bridgeOptions).toMatchObject({
      acpDialect: "opencode",
    });
    expect(byId.get("acp-opencode")?.maintenance).toEqual({
      health: true,
      usage: true,
      installation: false,
    });
    expect(
      byId.get("acp-opencode")?.capabilities.supportsManualCompaction,
    ).toBe(true);
    expect(byId.get("acp-fx")?.capabilities.supportsManualCompaction).toBe(
      false,
    );
  });

  it("lists Grok Build everywhere with its usage, installer and sign-in", () => {
    const grok = acpProviderDeclaration(
      KNOWN_ACP_AGENTS.find((agent) => agent.id === "acp-grok")!,
    );
    expect(grok.displayName).toBe("Grok Build");
    expect(grok.icon).toBe("provider-acp/grok-build");
    expect(grok.capabilities.reasoningLevels).toEqual([
      "none",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(grok.capabilities.supportsManualCompaction).toBe(true);
    expect(grok.experimental_visibility).toBeUndefined();
    expect(grok.maintenance).toEqual({
      health: true,
      usage: true,
      installation: true,
    });
    expect(grok.strings?.signInHint).toBe(
      "Run `grok login` on the machine to sign in.",
    );
    expect(grok.internal_DO_NOT_USE_guidedSignIn).toBeUndefined();
    expect(RESERVED_ACP_PROVIDER_IDS).toEqual(new Set(["acp-grok"]));
  });

  it("keeps an installed-only agent's own reasoning ladder", () => {
    const hermes = acpProviderDeclaration(
      KNOWN_ACP_AGENTS.find((agent) => agent.id === "acp-hermes-agent")!,
    );
    expect(hermes.capabilities.reasoningLevels).toEqual([
      "none",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(hermes.experimental_visibility).toBe("installed");
  });

  it("gives a configured agent honest copy when it names no sign-in command", () => {
    const declaration = acpProviderDeclaration(
      customAcpAgentDefinition({
        id: "amp",
        displayName: "Amp",
        command: "amp",
        args: [],
        env: {},
        supportsManualCompaction: false,
      }),
    );

    expect(declaration.strings?.signInHint).toBe(
      "Sign in to Amp on the machine, then reload.",
    );
    expect(declaration.maintenance?.usage).toBe(false);
  });
});
