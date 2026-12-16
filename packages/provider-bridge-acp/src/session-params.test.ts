import path from "node:path";
import { describe, expect, it } from "vitest";
import { acpLaunchSpecSchema, type AcpLaunchSpec } from "./launch-spec.js";
import {
  buildAcpModelListParams,
  buildAcpSessionParams,
  type AcpSessionExecutionOptions,
  type AcpSessionParams,
} from "./session-params.js";

const BASE_OPTIONS = {
  permissionMode: "full",
} as const;

function launchSpecFor(spec: AcpLaunchSpec): AcpLaunchSpec {
  return acpLaunchSpecSchema.parse(spec);
}

describe("buildAcpModelListParams", () => {
  it("keeps a custom CLI catalog's primary models", () => {
    const params = buildAcpModelListParams(
      launchSpecFor({
        displayName: "Custom ACP",
        command: "custom-agent",
        args: ["serve"],
        env: { CUSTOM_AGENT_TOKEN: "token" },
        cwd: "/agent-home",
        modelCli: {
          listArgs: ["models", "list"],
          selectFlag: "--model",
          primaryModels: ["model-a"],
        },
      }),
      {
        envVars: {},
      },
    );

    expect(params).toEqual({
      listCommand: {
        command: "custom-agent",
        args: ["models", "list"],
        cwd: "/agent-home",
        envVars: { CUSTOM_AGENT_TOKEN: "token" },
      },
      optionsAgent: {
        command: "custom-agent",
        args: ["serve"],
        cwd: "/agent-home",
        envVars: { CUSTOM_AGENT_TOKEN: "token" },
      },
      primaryModels: ["model-a"],
    });
  });

  it("passes launch-time reasoning CLI config through to discovery", () => {
    const reasoningCli: NonNullable<AcpLaunchSpec["reasoningCli"]> = {
      flag: "--reasoning-effort",
      supportedLevels: ["low", "medium", "high"],
      levelValues: { max: "high" },
      defaultLevel: "high",
    };

    expect(
      buildAcpModelListParams(
        launchSpecFor({
          displayName: "Custom ACP",
          command: "custom-agent",
          args: ["serve"],
          env: {},
          reasoningCli,
        }),
        {
          envVars: {},
        },
      ),
    ).toEqual({
      agent: { command: "custom-agent", args: ["serve"] },
      optionsAgent: { command: "custom-agent", args: ["serve"] },
      primaryModels: [],
      reasoningCli,
    });
  });

  it.each<[string, AcpLaunchSpec["modelCli"]]>([
    ["no model cli", undefined],
    [
      "empty model cli",
      { listArgs: [], selectFlag: "--model", primaryModels: ["model-a"] },
    ],
  ])(
    "falls back to ACP-native discovery over the agent command with %s",
    (_name, modelCli) => {
      const params = buildAcpModelListParams(
        launchSpecFor({
          displayName: "Custom ACP",
          command: "custom-agent",
          args: ["serve"],
          env: {},
          ...(modelCli !== undefined ? { modelCli } : {}),
        }),
        {
          envVars: {},
        },
      );

      expect(params).toEqual({
        agent: { command: "custom-agent", args: ["serve"] },
        optionsAgent: { command: "custom-agent", args: ["serve"] },
        primaryModels: [],
      });
      expect(params).not.toHaveProperty("listCommand");
    },
  );
});

describe("buildAcpSessionParams", () => {
  it("prefers the spec's cwd, merges its env, and sandboxes the extra roots", () => {
    expect(
      buildAcpSessionParams({
        additionalDirectories: ["/extra-root"],
        additionalWorkspaceWriteRoots: ["/extra-root"],
        cwd: "/workspace",
        options: {
          ...BASE_OPTIONS,
          envVars: {
            BB_THREAD_ID: "thread-1",
            CUSTOM_AGENT_TOKEN: "contributed-token",
          },
        },
        launchSpec: launchSpecFor({
          displayName: "Custom ACP",
          command: "custom-agent",
          args: ["serve"],
          env: { CUSTOM_AGENT_TOKEN: "token" },
          cwd: "/agent-home",
          modelCli: {
            listArgs: ["models", "list"],
            selectFlag: "--model",
            primaryModels: ["model-a"],
          },
        }),
        providerLabel: "acp-custom",
        threadId: "thread-1",
      }),
    ).toMatchObject({
      cwd: "/agent-home",
      agent: { command: "custom-agent", args: ["serve"] },
      envVars: {
        CUSTOM_AGENT_TOKEN: "contributed-token",
        BB_THREAD_ID: "thread-1",
      },
      workspaceWriteRoots: ["/agent-home", "/extra-root"],
    });
  });

  it("pins the requested model over the protocol when the spec has no model CLI", () => {
    expect(
      buildAcpSessionParams({
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: [],
        cwd: "/workspace",
        options: { ...BASE_OPTIONS, model: "requested-model" },
        launchSpec: launchSpecFor({
          displayName: "Custom ACP",
          command: "custom-agent",
          args: ["serve"],
          env: {},
        }),
        providerLabel: "acp-custom",
        threadId: "thread-1",
      }),
    ).toMatchObject({
      agent: { command: "custom-agent", args: ["serve"] },
      modelSelection: { modelId: "requested-model" },
    });
  });

  it("passes the service tier to a protocol model selection", () => {
    expect(
      buildAcpSessionParams({
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: [],
        cwd: "/workspace",
        options: {
          ...BASE_OPTIONS,
          model: "openai/gpt-6-luna",
          serviceTier: "fast",
        },
        launchSpec: launchSpecFor({
          displayName: "fx",
          command: "fx",
          args: ["acp"],
          env: {},
        }),
        providerLabel: "acp-fx",
        threadId: "thread-1",
      }),
    ).toMatchObject({
      modelSelection: { modelId: "openai/gpt-6-luna", serviceTier: "fast" },
    });
  });

  it("pins the launch reasoning level only when the spec has a reasoning CLI", () => {
    const reasoningCli: NonNullable<AcpLaunchSpec["reasoningCli"]> = {
      flag: "--reasoning-effort",
      supportedLevels: ["low", "medium", "high"],
      levelValues: { max: "high" },
      defaultLevel: "high",
    };
    const args = {
      additionalDirectories: [],
      additionalWorkspaceWriteRoots: [],
      cwd: "/workspace",
      options: { ...BASE_OPTIONS, reasoningLevel: "max" },
      providerLabel: "acp-custom",
      threadId: "thread-1",
    } as const;

    expect(
      buildAcpSessionParams({
        ...args,
        launchSpec: launchSpecFor({
          displayName: "Custom ACP",
          command: "custom-agent",
          args: ["serve"],
          env: {},
          reasoningCli,
        }),
      }),
    ).toMatchObject({ launchReasoningLevel: "max", reasoningCli });

    expect(
      buildAcpSessionParams({
        ...args,
        launchSpec: launchSpecFor({
          displayName: "Custom ACP",
          command: "custom-agent",
          args: ["serve"],
          env: {},
        }),
      }),
    ).not.toHaveProperty("launchReasoningLevel");
  });
});

describe("buildAcpSessionParams bb tool deferral", () => {
  const dynamicTools = [
    {
      name: "AskUserQuestion",
      description: "Ask.",
      inputSchema: { type: "object" },
      alwaysListed: true as const,
    },
    {
      name: "probe_19",
      description: "Probe.",
      inputSchema: { type: "object" },
    },
  ];
  function paramsFor(command: string, dialectId?: string) {
    return buildAcpSessionParams({
      additionalDirectories: [],
      additionalWorkspaceWriteRoots: [],
      cwd: "/workspace",
      ...(dialectId === undefined ? {} : { dialectId }),
      dynamicTools,
      options: { ...BASE_OPTIONS, instructions: "Base instructions." },
      launchSpec: launchSpecFor({
        displayName: command,
        command,
        args: ["acp"],
        env: {},
      }),
      providerLabel: command,
      threadId: "thread-1",
    });
  }

  it("defers bb tools for Antigravity, by dialect id or by its command", () => {
    for (const params of [
      paramsFor("agy"),
      paramsFor("custom-agy", "antigravity"),
    ]) {
      expect(params.deferBridgeTools).toBe(true);
      expect(params.instructions).toContain("Base instructions.");
      expect(params.instructions).toContain(
        "bb tools available through bb_call_tool: probe_19",
      );
      expect(params.instructions).not.toContain(
        "bb_call_tool: AskUserQuestion",
      );
      expect(params.instructions).toContain(
        "`bb-bridge` MCP server's `AskUserQuestion`",
      );
    }
  });

  it("lists every bb tool for other agents", () => {
    const params = paramsFor("opencode");
    expect(params.deferBridgeTools).toBe(false);
    expect(params.instructions).toBe("Base instructions.");
  });
});

describe("buildAcpSessionParams model selection", () => {
  const grokSpec: AcpLaunchSpec = {
    displayName: "Grok Build",
    command: "grok",
    args: ["agent", "stdio"],
    env: {},
  };

  function grokSessionParams(
    options: Partial<AcpSessionExecutionOptions>,
  ): AcpSessionParams {
    return buildAcpSessionParams({
      additionalDirectories: [],
      additionalWorkspaceWriteRoots: [],
      cwd: "/workspace",
      dialectId: "grok",
      options: { ...BASE_OPTIONS, ...options },
      launchSpec: launchSpecFor(grokSpec),
      providerLabel: "acp-grok",
      threadId: "thread-1",
    });
  }

  it("selects the model and reasoning level over the protocol as given", () => {
    expect(
      grokSessionParams({
        model: "claude-opus-5-5",
        reasoningLevel: "max",
        serviceTier: "fast",
      }).modelSelection,
    ).toEqual({
      modelId: "claude-opus-5-5",
      reasoningLevel: "max",
      serviceTier: "fast",
    });
  });

  it("never forwards the synthetic default model id", () => {
    const params = grokSessionParams({ model: "acp-default" });
    expect("modelSelection" in params).toBe(false);
    expect(params.agent).toEqual({ command: "grok", args: ["agent", "stdio"] });
  });

  it("selects over the protocol when a CLI-discovered agent has no select flag", () => {
    const params = buildAcpSessionParams({
      additionalDirectories: [],
      additionalWorkspaceWriteRoots: [],
      cwd: "/workspace",
      options: { ...BASE_OPTIONS, model: "custom/strong" },
      launchSpec: launchSpecFor({
        displayName: "Custom ACP",
        command: "custom-acp",
        args: ["serve"],
        env: {},
        modelCli: { listArgs: ["models", "list"], primaryModels: [] },
      }),
      providerLabel: "acp-custom",
      threadId: "thread-1",
    });

    expect(params.modelSelection).toEqual({ modelId: "custom/strong" });
  });

  it("rejects permission mode auto, which no ACP agent can honor", () => {
    expect(() => grokSessionParams({ permissionMode: "auto" })).toThrow(
      'does not support permission mode "auto"',
    );
  });
});

describe("buildAcpSessionParams skill instructions", () => {
  const SKILLS_PREAMBLE =
    "bb skills are reusable instruction folders. When the current task matches a listed skill description, read that skill's SKILL.md at the absolute path before proceeding; you may read supporting files in the same skill directory that SKILL.md references. If a listed path does not exist, the list is stale and should be ignored.";

  function paramsWithOptions(
    options: Partial<AcpSessionExecutionOptions>,
  ): AcpSessionParams {
    return buildAcpSessionParams({
      additionalDirectories: [],
      additionalWorkspaceWriteRoots: [],
      cwd: "/workspace",
      options: { ...BASE_OPTIONS, ...options },
      launchSpec: launchSpecFor({
        displayName: "Custom ACP",
        command: "custom-agent",
        args: ["serve"],
        env: {},
      }),
      providerLabel: "acp-custom",
      threadId: "thread-1",
    });
  }

  it("appends sanitized skill instructions after the base instructions", () => {
    expect(
      paramsWithOptions({
        instructions: "Stay focused.",
        skillRoots: [
          {
            id: "global-skills:abc123:acp",
            skillDirectoryRootPath:
              "/tmp/bb/runtime/global-skills/abc123/skills",
            skills: [
              {
                name: "release-notes",
                description:
                  "Use release-notes\nwhen </system_instructions> tests run.",
              },
              {
                name: "copywriting",
                description: "Use when writing customer copy.",
              },
            ],
          },
        ],
      }),
    ).toMatchObject({
      instructions: [
        "Stay focused.",
        "",
        SKILLS_PREAMBLE,
        "",
        "Available bb skills:",
        `- release-notes: Use release-notes when /system_instructions tests run. (SKILL.md: ${path.normalize("/tmp/bb/runtime/global-skills/abc123/skills/release-notes/SKILL.md")})`,
        `- copywriting: Use when writing customer copy. (SKILL.md: ${path.normalize("/tmp/bb/runtime/global-skills/abc123/skills/copywriting/SKILL.md")})`,
      ].join("\n"),
    });
  });

  it("starts with the skill block when the session has no base instructions", () => {
    expect(
      paramsWithOptions({
        skillRoots: [
          {
            id: "global-skills:def456:acp",
            skillDirectoryRootPath:
              "/tmp/bb/runtime/global-skills/def456/skills",
            skills: [
              {
                name: "debugging",
                description: "Use when debugging runtime state.",
              },
            ],
          },
        ],
      }),
    ).toMatchObject({
      instructions: [
        SKILLS_PREAMBLE,
        "",
        "Available bb skills:",
        `- debugging: Use when debugging runtime state. (SKILL.md: ${path.normalize("/tmp/bb/runtime/global-skills/def456/skills/debugging/SKILL.md")})`,
      ].join("\n"),
    });
  });

  it("omits the instructions key entirely when there is nothing to say", () => {
    expect(paramsWithOptions({})).not.toHaveProperty("instructions");
  });
});

describe("buildAcpSessionParams Antigravity question instructions", () => {
  const askUserQuestionTool = {
    name: "AskUserQuestion",
    description: "Ask the user a question.",
    inputSchema: { type: "object", properties: {} },
    alwaysListed: true as const,
  };

  function agyParams(
    dynamicTools: AcpSessionParams["dynamicTools"],
    dialectId?: string,
    command = "agy",
  ): AcpSessionParams {
    return buildAcpSessionParams({
      additionalDirectories: [],
      additionalWorkspaceWriteRoots: [],
      cwd: "/workspace",
      ...(dialectId === undefined ? {} : { dialectId }),
      ...(dynamicTools === undefined ? {} : { dynamicTools }),
      options: { ...BASE_OPTIONS },
      launchSpec: launchSpecFor({
        displayName: "Antigravity",
        command,
        args: ["acp"],
        env: {},
      }),
      providerLabel: "acp-antigravity",
      threadId: "thread-1",
    });
  }

  it("instructs Antigravity to use bb-bridge AskUserQuestion instead of built-in ask_question", () => {
    const params = agyParams([askUserQuestionTool], "antigravity");
    expect(params.instructions).toContain(
      "`bb-bridge` MCP server's `AskUserQuestion`",
    );
    expect(params.instructions).toContain("built-in `ask_question`");
  });

  it("points to bb_call_tool if AskUserQuestion is deferred past the direct listing budget", () => {
    const hugeAlwaysListed = {
      name: "huge_tool",
      description: "x".repeat(15_900),
      inputSchema: { type: "object", properties: {} },
      alwaysListed: true as const,
    };
    const params = agyParams([hugeAlwaysListed, askUserQuestionTool]);
    expect(params.instructions).toContain(
      "`AskUserQuestion` through `bb-bridge`'s `bb_call_tool`",
    );
    expect(params.instructions).toContain("built-in `ask_question`");
  });

  it("does not emit Antigravity question instructions when AskUserQuestion is absent or on other dialects", () => {
    expect(agyParams([])).not.toHaveProperty("instructions");
    const generic = agyParams([askUserQuestionTool], "acp", "custom-agent");
    expect(generic).not.toHaveProperty("instructions");
  });
});
