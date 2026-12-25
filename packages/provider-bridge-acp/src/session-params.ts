import type {
  DynamicTool,
  PermissionMode,
  ReasoningLevel,
  ServiceTier,
} from "@bb/domain";
import type { BridgeMcpServer } from "@bb/provider-bridge-protocol";
import { withoutThreadIdentityEnv } from "@bb/provider-bridge-protocol/bridge-kit";
import path from "node:path";

import {
  ACP_DEFAULT_MODEL_ID,
  type AcpBridgeNativeReasoning,
  type AcpBridgePermissionCli,
  type AcpBridgeReasoningCli,
} from "./bridge-protocol.js";
import type { AcpLaunchSpec } from "./launch-spec.js";
import {
  deferredToolInstructions,
  planBridgeToolListing,
  type BridgeToolListing,
} from "./bridge/deferred-tools.js";
import { resolveAcpDialect } from "./dialect.js";

export interface AcpSessionExecutionOptions {
  model?: string | undefined;
  serviceTier?: ServiceTier | undefined;
  reasoningLevel?: ReasoningLevel | undefined;
  instructions?: string | undefined;
  envVars?: Record<string, string> | undefined;
  permissionMode: PermissionMode;
  skillRoots?: readonly AcpSkillRoot[] | undefined;
}

export interface AcpSkillRoot {
  id: string;
  skillDirectoryRootPath: string;
  skills: readonly { name: string; description: string }[];
}

export interface AcpAgentCommandParam {
  command: string;
  args: string[];
  cwd?: string;
  envVars?: Record<string, string>;
}

export interface AcpModelListParams {
  listCommand?: AcpAgentCommandParam;
  agent?: AcpAgentCommandParam;
  optionsAgent?: AcpAgentCommandParam;
  primaryModels: string[];
  reasoningCli?: AcpBridgeReasoningCli;
  nativeReasoning?: AcpBridgeNativeReasoning;
}

type AcpModelSelection =
  | {
      listCommand: AcpAgentCommandParam;
      selectFlag: string;
      model: string;
      reasoningLevel?: ReasoningLevel;
      serviceTier?: ServiceTier;
    }
  | {
      modelId: string;
      reasoningLevel?: ReasoningLevel;
      serviceTier?: ServiceTier;
    };

export interface AcpSessionParams {
  threadId: string;
  cwd: string;
  agent: { command: string; args: string[] };
  dialectId?: string | undefined;
  modelSelection?: AcpModelSelection | undefined;
  launchReasoningLevel?: ReasoningLevel | undefined;
  reasoningCli?: AcpBridgeReasoningCli;
  nativeReasoning?: AcpBridgeNativeReasoning;
  permissionCli?: AcpBridgePermissionCli;
  systemPromptCli?: AcpLaunchSpec["systemPromptCli"];
  permissionMode: "accept-edits" | "full";
  workspaceWriteRoots: string[];
  additionalDirectories: string[];
  envVars?: Record<string, string>;
  instructions?: string;
  dynamicTools?: readonly DynamicTool[];
  deferBridgeTools: boolean;
  mcpServers?: readonly BridgeMcpServer[];
}

function sanitizeAcpSkillDescription(description: string): string {
  const sanitized = description
    .replace(/[\r\n]+/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/[<>]/gu, "")
    .trim();
  return sanitized.length > 0 ? sanitized : "(description unavailable)";
}

function buildAcpSkillsInstructions(
  skillRoots: readonly AcpSkillRoot[] | undefined,
): string | undefined {
  if (!skillRoots || skillRoots.length === 0) {
    return undefined;
  }

  const skillLines = skillRoots.flatMap((skillRoot) => {
    return skillRoot.skills.map((skill) => {
      const skillFilePath = path.join(
        skillRoot.skillDirectoryRootPath,
        skill.name,
        "SKILL.md",
      );
      return `- ${skill.name}: ${sanitizeAcpSkillDescription(skill.description)} (SKILL.md: ${skillFilePath})`;
    });
  });
  if (skillLines.length === 0) {
    return undefined;
  }

  return [
    "bb skills are reusable instruction folders. When the current task matches a listed skill description, read that skill's SKILL.md at the absolute path before proceeding; you may read supporting files in the same skill directory that SKILL.md references. If a listed path does not exist, the list is stale and should be ignored.",
    "",
    "Available bb skills:",
    ...skillLines,
  ].join("\n");
}

function buildAcpSessionInstructions(
  options: AcpSessionExecutionOptions,
  toolListing: BridgeToolListing,
): string | undefined {
  const baseInstructions = options.instructions?.trim();
  const skillsInstructions = buildAcpSkillsInstructions(options.skillRoots);
  const instructions = [
    baseInstructions,
    skillsInstructions,
    deferredToolInstructions(toolListing),
  ].filter((value): value is string => value !== undefined && value.length > 0);
  return instructions.length > 0 ? instructions.join("\n\n") : undefined;
}

function launchEnvVars(
  launchSpec: AcpLaunchSpec,
  envVars: Readonly<Record<string, string>>,
): {
  envVars?: Record<string, string>;
} {
  const merged = { ...launchSpec.env, ...envVars };
  return Object.keys(merged).length > 0 ? { envVars: merged } : {};
}

function buildAcpModelListCommand(
  launchSpec: AcpLaunchSpec,
  envVars: Readonly<Record<string, string>>,
): AcpAgentCommandParam | undefined {
  if (!launchSpec.modelCli || launchSpec.modelCli.listArgs.length === 0) {
    return undefined;
  }
  return {
    command: launchSpec.command,
    args: [...launchSpec.modelCli.listArgs],
    ...(launchSpec.cwd !== undefined ? { cwd: launchSpec.cwd } : {}),
    ...launchEnvVars(launchSpec, envVars),
  };
}

function buildAcpAgentCommand(
  launchSpec: AcpLaunchSpec,
  envVars: Readonly<Record<string, string>>,
): AcpAgentCommandParam {
  return {
    command: launchSpec.command,
    args: [...launchSpec.args],
    ...(launchSpec.cwd !== undefined ? { cwd: launchSpec.cwd } : {}),
    ...launchEnvVars(launchSpec, envVars),
  };
}

function buildAcpModelDiscoveryAgentCommand(
  launchSpec: AcpLaunchSpec,
  envVars: Readonly<Record<string, string>>,
): AcpAgentCommandParam | undefined {
  return buildAcpModelListCommand(launchSpec, envVars) !== undefined
    ? undefined
    : buildAcpAgentCommand(launchSpec, envVars);
}

interface AcpModelListOptions {
  envVars: Readonly<Record<string, string>>;
}

export function buildAcpModelListParams(
  launchSpec: AcpLaunchSpec | null,
  options: AcpModelListOptions,
): AcpModelListParams {
  const primaryModels = [...(launchSpec?.modelCli?.primaryModels ?? [])];
  if (launchSpec === null) {
    return { primaryModels };
  }
  const listCommand = buildAcpModelListCommand(launchSpec, options.envVars);
  const agent = buildAcpModelDiscoveryAgentCommand(launchSpec, options.envVars);
  return {
    ...(listCommand !== undefined ? { listCommand } : {}),
    ...(agent !== undefined ? { agent } : {}),
    optionsAgent: buildAcpAgentCommand(launchSpec, options.envVars),
    primaryModels,
    ...(launchSpec.reasoningCli !== undefined
      ? { reasoningCli: launchSpec.reasoningCli }
      : {}),
    ...(launchSpec.nativeReasoning !== undefined
      ? { nativeReasoning: launchSpec.nativeReasoning }
      : {}),
  };
}

export function buildAcpModelSelectionParams(
  launchSpec: AcpLaunchSpec,
  options: Pick<
    AcpSessionExecutionOptions,
    "model" | "reasoningLevel" | "serviceTier" | "envVars"
  >,
): Pick<AcpSessionParams, "modelSelection" | "launchReasoningLevel"> {
  const modelSelection = buildAcpModelSelection(launchSpec, options);
  return {
    ...(modelSelection !== undefined ? { modelSelection } : {}),
    ...(launchSpec.reasoningCli !== undefined &&
    options.reasoningLevel !== undefined
      ? { launchReasoningLevel: options.reasoningLevel }
      : {}),
  };
}

function buildAcpModelSelection(
  launchSpec: AcpLaunchSpec,
  options: Pick<
    AcpSessionExecutionOptions,
    "model" | "reasoningLevel" | "serviceTier" | "envVars"
  >,
): AcpModelSelection | undefined {
  const model = options.model;
  const listCommand = buildAcpModelListCommand(
    launchSpec,
    withoutThreadIdentityEnv(options.envVars ?? {}),
  );
  if (!model || model === ACP_DEFAULT_MODEL_ID) {
    return undefined;
  }
  if (!listCommand || !launchSpec.modelCli?.selectFlag) {
    return {
      modelId: model,
      ...(options.reasoningLevel !== undefined
        ? { reasoningLevel: options.reasoningLevel }
        : {}),
      ...(options.serviceTier !== undefined
        ? { serviceTier: options.serviceTier }
        : {}),
    };
  }
  return {
    listCommand,
    selectFlag: launchSpec.modelCli.selectFlag,
    model,
    ...(options.reasoningLevel !== undefined
      ? { reasoningLevel: options.reasoningLevel }
      : {}),
    ...(options.serviceTier === "fast"
      ? { serviceTier: options.serviceTier }
      : {}),
  };
}

interface BuildAcpSessionParamsArgs {
  additionalDirectories: readonly string[];
  additionalWorkspaceWriteRoots: readonly string[];
  cwd: string;
  dialectId?: string | undefined;
  dynamicTools?: readonly DynamicTool[] | undefined;
  mcpServers?: readonly BridgeMcpServer[] | undefined;
  launchSpec: AcpLaunchSpec;
  options: AcpSessionExecutionOptions;
  providerLabel: string;
  threadId: string;
}

export function buildAcpSessionParams(
  args: BuildAcpSessionParamsArgs,
): AcpSessionParams {
  const { options, launchSpec } = args;
  const deferBridgeTools =
    resolveAcpDialect({
      ...(args.dialectId === undefined ? {} : { dialectId: args.dialectId }),
      command: launchSpec.command,
    }).deferBridgeTools === true;
  const instructions = buildAcpSessionInstructions(
    options,
    planBridgeToolListing(args.dynamicTools ?? [], deferBridgeTools),
  );
  const cwd = launchSpec.cwd ?? args.cwd;
  const envVars = {
    ...launchSpec.env,
    ...(options.envVars ?? {}),
  };
  if (options.permissionMode === "auto") {
    throw new Error(
      `Provider "${args.providerLabel}" does not support permission mode "auto".`,
    );
  }
  return {
    threadId: args.threadId,
    cwd,
    agent: {
      command: launchSpec.command,
      args: [...launchSpec.args],
    },
    ...(args.dialectId === undefined ? {} : { dialectId: args.dialectId }),
    ...buildAcpModelSelectionParams(launchSpec, options),
    ...(launchSpec.reasoningCli !== undefined
      ? { reasoningCli: launchSpec.reasoningCli }
      : {}),
    ...(launchSpec.nativeReasoning !== undefined
      ? { nativeReasoning: launchSpec.nativeReasoning }
      : {}),
    ...(launchSpec.permissionCli !== undefined
      ? { permissionCli: launchSpec.permissionCli }
      : {}),
    ...(launchSpec.systemPromptCli !== undefined
      ? { systemPromptCli: launchSpec.systemPromptCli }
      : {}),
    permissionMode: options.permissionMode,
    workspaceWriteRoots: [cwd, ...args.additionalWorkspaceWriteRoots],
    additionalDirectories: [...args.additionalDirectories],
    ...(Object.keys(envVars).length > 0 ? { envVars } : {}),
    ...(instructions ? { instructions } : {}),
    ...(args.dynamicTools && args.dynamicTools.length > 0
      ? { dynamicTools: args.dynamicTools }
      : {}),
    deferBridgeTools,
    ...(args.mcpServers && args.mcpServers.length > 0
      ? { mcpServers: args.mcpServers }
      : {}),
  };
}
