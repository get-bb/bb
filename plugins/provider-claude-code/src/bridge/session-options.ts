import { experimental_hostToolchain as hostToolchain } from "@get-bb/plugin-sdk/process";
import {
  type InstructionMode,
  type ReasoningLevel,
  type ServiceTier,
  type RuntimePermissionScope,
} from "@get-bb/plugin-sdk/provider-bridge";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Options, Settings } from "@anthropic-ai/claude-agent-sdk";
import type { ClaudePermissionMode } from "../interactive-contract.js";
import type {
  ClaudeMutableFlagSettings,
  ClaudeSdkReasoningEffort,
  SdkSessionOptions,
} from "./sdk-session.js";

export interface BuildSessionOptionsArgs {
  additionalWorkspaceWriteRoots?: readonly string[];
  baseInstructions?: string;
  userInstructions?: string;
  cwd: string;
  instructionMode: InstructionMode;
  model?: string;
  permissionMode: ClaudePermissionMode;
  permissionScope: RuntimePermissionScope;
  plugins?: Options["plugins"];
  reasoningLevel?: ReasoningLevel;
  serviceTier: ServiceTier;
  workflowsEnabled: boolean;
  chromeEnabled: boolean;
  disable1MContext: boolean;
  artifactsEnabled: boolean;
  sandboxEnabled: boolean;
  memoryEnabled?: boolean;
}

type WorkspaceWriteSandboxArgs = Pick<
  BuildSessionOptionsArgs,
  | "additionalWorkspaceWriteRoots"
  | "permissionMode"
  | "permissionScope"
  | "sandboxEnabled"
>;

export interface PermissionEscalationWorkContext {
  agentId?: string;
  promptId?: string;
  toolUseId?: string;
}

interface ResolveClaudeCodeExecutableArgs {
  env: NodeJS.ProcessEnv;
}

const SUMMARIZED_ADAPTIVE_THINKING = {
  type: "adaptive",
  display: "summarized",
} satisfies Exclude<Options["thinking"], undefined>;
const CLAUDE_CODE_EXECUTABLE_ENV = "BB_CLAUDE_CODE_EXECUTABLE";

export function toSdkEffort(
  reasoningLevel: ReasoningLevel,
): ClaudeSdkReasoningEffort | undefined {
  switch (reasoningLevel) {
    case "ultracode":
      return "xhigh";
    case "none":
      return "low";
    case "ultra":
      return "max";
    case "low":
    case "medium":
    case "high":
    case "xhigh":
    case "max":
      return reasoningLevel;
    default:
      return undefined;
  }
}

function addClaudeMdExcludePath(excludes: Set<string>, filePath: string): void {
  excludes.add(filePath);
  if (process.platform === "win32") {
    excludes.add(filePath.replaceAll("\\", "/"));
  }
}

function buildDataDirClaudeMdExcludes(
  env: NodeJS.ProcessEnv,
): string[] | undefined {
  const dataDir = env.BB_DATA_DIR?.trim();
  if (!dataDir) {
    return undefined;
  }
  const excludes = new Set<string>();
  const logicalPath = join(dataDir, "AGENTS.md");
  addClaudeMdExcludePath(excludes, logicalPath);
  try {
    addClaudeMdExcludePath(excludes, realpathSync(logicalPath));
  } catch {
    try {
      addClaudeMdExcludePath(
        excludes,
        join(realpathSync(dataDir), "AGENTS.md"),
      );
    } catch {
      return [...excludes];
    }
  }
  return [...excludes];
}

function buildFlagSettings(
  params: BuildSessionOptionsArgs,
  env: NodeJS.ProcessEnv,
): Settings {
  const claudeMdExcludes = buildDataDirClaudeMdExcludes(env);
  return {
    autoMemoryEnabled: params.memoryEnabled ?? true,
    enableWorkflows: params.workflowsEnabled,
    ultracode: params.reasoningLevel === "ultracode",
    fastMode: params.serviceTier === "fast",
    ...(claudeMdExcludes ? { claudeMdExcludes } : {}),
  };
}

export function buildClaudeFeatureEnv(
  params: Pick<
    BuildSessionOptionsArgs,
    "artifactsEnabled" | "disable1MContext"
  >,
): Record<string, string> {
  return {
    CLAUDE_CODE_DISABLE_1M_CONTEXT: params.disable1MContext ? "1" : "0",
    ...(params.artifactsEnabled ? { CLAUDE_CODE_ARTIFACT: "1" } : {}),
  };
}

export function buildChromeExtraArgs(
  chromeEnabled: boolean,
): Options["extraArgs"] | undefined {
  return chromeEnabled ? { chrome: null } : undefined;
}

export function buildMutableFlagSettings(args: {
  memoryEnabled: boolean;
  reasoningLevel: ReasoningLevel | undefined;
  workflowsEnabled: boolean;
  serviceTier: ServiceTier;
}): ClaudeMutableFlagSettings {
  const effortLevel =
    args.reasoningLevel === undefined
      ? undefined
      : toSdkEffort(args.reasoningLevel);
  return {
    autoMemoryEnabled: args.memoryEnabled,
    enableWorkflows: args.workflowsEnabled,
    ...(effortLevel !== undefined ? { effortLevel } : {}),
    ultracode: args.reasoningLevel === "ultracode",
    fastMode: args.serviceTier === "fast",
  };
}

export function buildReadonlyDenialMessage(): string {
  return "bb readonly mode allows reading and analysis only. Continue with a read-only answer; do not modify files, run mutating shell commands, use network, or use mutating tools.";
}

export function buildWorkspaceWriteDenialMessage(): string {
  return "bb's folder sandbox allows work inside the thread's folders only. Stay inside them or explain why extra access is needed.";
}

function isWorkspaceWriteSession(params: WorkspaceWriteSandboxArgs): boolean {
  return (
    params.permissionScope === "workspace" &&
    (params.permissionMode === "acceptEdits" ||
      params.permissionMode === "auto")
  );
}

export function buildWorkspaceWriteSandbox(
  params: WorkspaceWriteSandboxArgs,
): Options["sandbox"] | undefined {
  if (!params.sandboxEnabled || !isWorkspaceWriteSession(params)) {
    return undefined;
  }

  const allowWrite = params.additionalWorkspaceWriteRoots ?? [];
  return {
    enabled: true,
    failIfUnavailable: false,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: true,
    network: { allowLocalBinding: true },
    ...(allowWrite.length > 0
      ? { filesystem: { allowWrite: [...allowWrite] } }
      : {}),
  };
}

const CLAUDE_WINDOWS_EXECUTABLE_NAME = "claude.exe";

function isExistingDirectory(candidatePath: string): boolean {
  try {
    return statSync(candidatePath).isDirectory();
  } catch {
    return false;
  }
}

function isExecutableFile(candidatePath: string): boolean {
  try {
    accessSync(candidatePath, constants.X_OK);
    return statSync(candidatePath).isFile();
  } catch {
    return false;
  }
}

function wellKnownClaudeExecutablePaths(env: NodeJS.ProcessEnv): string[] {
  if (process.getuid?.() === 0) {
    return [];
  }
  if (process.platform === "win32") {
    const userProfile = env.USERPROFILE?.trim();
    return userProfile
      ? [join(userProfile, ".local", "bin", CLAUDE_WINDOWS_EXECUTABLE_NAME)]
      : [];
  }
  const candidatePaths: string[] = [];
  const home = env.HOME?.trim();
  if (home) {
    candidatePaths.push(
      join(home, ".local", "bin", "claude"),
      join(home, ".claude", "local", "claude"),
    );
  }
  candidatePaths.push("/opt/homebrew/bin/claude", "/usr/local/bin/claude");
  return candidatePaths;
}

export function resolveClaudeCodeExecutable(
  args: ResolveClaudeCodeExecutableArgs,
): string | null {
  const explicitPath = args.env[CLAUDE_CODE_EXECUTABLE_ENV];
  const trimmedExplicitPath = explicitPath?.trim();
  if (trimmedExplicitPath && trimmedExplicitPath.length > 0) {
    try {
      accessSync(trimmedExplicitPath, constants.X_OK);
      return trimmedExplicitPath;
    } catch {
      throw new Error(
        `${CLAUDE_CODE_EXECUTABLE_ENV} must point to an executable Claude CLI path: ${trimmedExplicitPath}`,
      );
    }
  }

  return (
    hostToolchain.resolve(
      process.platform === "win32" ? CLAUDE_WINDOWS_EXECUTABLE_NAME : "claude",
      { env: args.env },
    ) ??
    wellKnownClaudeExecutablePaths(args.env).find(isExecutableFile) ??
    null
  );
}

export function buildSessionOptions(
  params: BuildSessionOptionsArgs,
  env: NodeJS.ProcessEnv,
): SdkSessionOptions {
  const systemPrompt: Exclude<Options["systemPrompt"], undefined> =
    params.instructionMode === "replace"
      ? (params.baseInstructions ?? "You are a helpful coding assistant.")
      : {
          type: "preset",
          preset: "claude_code",
          ...(params.baseInstructions && params.baseInstructions.length > 0
            ? { append: params.baseInstructions }
            : {}),
        };
  const model = params.model;
  const sandbox = buildWorkspaceWriteSandbox(params);
  const additionalDirectories = isWorkspaceWriteSession(params)
    ? (params.additionalWorkspaceWriteRoots ?? []).filter(isExistingDirectory)
    : [];
  const pathToClaudeCodeExecutable = resolveClaudeCodeExecutable({ env });
  const flagSettings = buildFlagSettings(params, env);
  const effort =
    params.reasoningLevel === undefined
      ? undefined
      : toSdkEffort(params.reasoningLevel);
  const extraArgs = buildChromeExtraArgs(params.chromeEnabled);

  return {
    cwd: params.cwd,
    systemPrompt,
    model,
    env: {
      ...env,
      ...buildClaudeFeatureEnv(params),
    },
    permissionMode: params.permissionMode,
    allowBypassPermissions: params.permissionScope === "full",
    ...(effort !== undefined ? { effort } : {}),
    ...(effort !== undefined ? { thinking: SUMMARIZED_ADAPTIVE_THINKING } : {}),
    settings: flagSettings,
    ...(extraArgs ? { extraArgs } : {}),
    ...(pathToClaudeCodeExecutable ? { pathToClaudeCodeExecutable } : {}),
    ...(params.plugins ? { plugins: params.plugins } : {}),
    ...(sandbox ? { sandbox } : {}),
    ...(additionalDirectories.length > 0
      ? { additionalDirectories: [...additionalDirectories] }
      : {}),
  };
}
