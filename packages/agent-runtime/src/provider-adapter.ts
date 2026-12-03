import type {
  ClientTurnRequestId,
  DynamicTool,
  InstructionMode,
  JsonObject,
  PromptInput,
  PromptMode,
  ReasoningLevel,
  RuntimePermissionPolicy,
  ServiceTier,
  SessionOptionSelections,
} from "@bb/domain";
import type { BridgeMcpServer } from "@bb/provider-bridge-protocol";
import type {
  AgentRuntimeBridgeLaunch,
  AgentRuntimeSkillRoot,
} from "./types.js";

export interface CreateBridgeAdapterOptions {
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  bridgeBundleDir?: string;
  bridgeNodeEnv?: Record<string, string>;
  bridgeNodeExecutablePath?: string;
}

export type ProviderExecutionContext = {
  model?: string;
  serviceTier?: ServiceTier;
  reasoningLevel?: ReasoningLevel;
  promptMode?: PromptMode;
  sessionOptions?: SessionOptionSelections;
  providerOptions: JsonObject;
  instructions?: string;
  envVars?: Record<string, string>;
  additionalWorkspaceWriteRoots: readonly string[];
  additionalDirectories: readonly string[];
} & RuntimePermissionPolicy;

export type AdapterCommand =
  | {
      type: "skills/configure" | "skills/reconfigure";
      skillRoots: readonly AgentRuntimeSkillRoot[];
    }
  | {
      type: "model/list";
      cwd?: string;
      selectedModel?: string;
      envVars: Record<string, string>;
    }
  | { type: "commands/list"; cwd: string; envVars: Record<string, string> }
  | {
      type: "provider/health";
      cwd?: string;
      envVars: Record<string, string>;
    }
  | { type: "provider/usage"; cwd?: string }
  | {
      type: "provider/installation/status";
      cwd?: string;
      requirement?: "thread_rewind";
      checkUpdates: boolean;
      envVars: Record<string, string>;
    }
  | {
      type: "provider/installation/run";
      action: "install" | "update";
      cwd?: string;
      envVars: Record<string, string>;
    }
  | {
      type: "thread/start";
      threadId: string;
      cwd: string;
      options: ProviderExecutionContext;
      dynamicTools?: DynamicTool[];
      mcpServers?: BridgeMcpServer[];
      instructionMode: InstructionMode;
    }
  | {
      type: "thread/resume";
      threadId: string;
      cwd: string;
      providerThreadId: string;
      providerThreadPrompted: boolean;
      options: ProviderExecutionContext;
      dynamicTools?: DynamicTool[];
      mcpServers?: BridgeMcpServer[];
      instructionMode: InstructionMode;
    }
  | {
      type: "thread/fork";
      threadId: string;
      cwd: string;
      sourceProviderThreadId: string;
      sourceProviderCheckpointId?: string;
      options: ProviderExecutionContext;
      dynamicTools?: DynamicTool[];
      mcpServers?: BridgeMcpServer[];
      instructionMode: InstructionMode;
    }
  | {
      type: "turn/start";
      threadId: string;
      providerThreadId: string;
      input: PromptInput[];
      clientRequestId: ClientTurnRequestId;
      options: ProviderExecutionContext;
    }
  | {
      type: "turn/steer";
      threadId: string;
      providerThreadId: string;
      expectedTurnId: string;
      input: PromptInput[];
      clientRequestId: ClientTurnRequestId;
      options: ProviderExecutionContext;
      interrupt: boolean;
    }
  | {
      type: "thread/stop";
      threadId: string;
      providerThreadId: string;
      activeTurnId: string | null;
    }
  | {
      type: "thread/discard";
      threadId: string;
      providerThreadId: string;
    }
  | {
      type: "thread/goal/clear";
      threadId: string;
      providerThreadId: string;
    }
  | {
      type: "thread/mcpSignIn/start";
      threadId: string;
      providerThreadId: string;
      server: string;
      scope: string | null;
    }
  | {
      type: "thread/mcpSignIn/complete";
      threadId: string;
      providerThreadId: string;
      server: string;
      scope: string | null;
      callbackUrl: string | null;
    }
  | {
      type: "thread/backgroundTask/stop";
      threadId: string;
      providerThreadId: string;
      familyId: string;
    }
  | {
      type: "thread/name/set";
      threadId: string;
      providerThreadId: string;
      title: string;
    }
  | {
      type: "thread/archive";
      threadId: string;
      providerThreadId: string;
    }
  | {
      type: "thread/unarchive";
      threadId: string;
      providerThreadId: string;
    };
