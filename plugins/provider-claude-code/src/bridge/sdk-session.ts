import { experimental_spawnHostProcess as spawn } from "@get-bb/plugin-sdk/process";
import {
  query,
  type CanUseTool,
  type McpHttpServerConfig,
  type McpSdkServerConfigWithInstance,
  type McpServerStatus,
  type OnElicitation,
  type Options,
  type Query,
  type Settings,
  type SDKMessage,
  type SDKUserMessage,
  type SlashCommand,
  type SpawnedProcess,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import {
  experimental_compareVersions as compareVersions,
  experimental_isProviderBridgeRecording,
  experimental_recordProviderChildIo,
} from "@get-bb/plugin-sdk/provider-bridge";
import { z } from "zod";
import type { ClaudePermissionMode } from "../interactive-contract.js";
import {
  isMissingClaudeCliMessage,
  missingClaudeCliGuidance,
  translateMissingClaudeCliError,
} from "./missing-cli-error.js";

export interface SdkSessionOptions {
  cwd: string;
  systemPrompt: Exclude<Options["systemPrompt"], undefined>;
  model?: string;
  additionalDirectories?: readonly string[];
  effort?: Options["effort"];
  sessionId?: string;
  permissionMode?: ClaudePermissionMode;
  allowBypassPermissions: boolean;
  sandbox?: Options["sandbox"];
  hooks?: Options["hooks"];
  mcpServers?: Record<
    string,
    McpSdkServerConfigWithInstance | McpHttpServerConfig
  >;
  allowedTools?: string[];
  disallowedTools?: string[];
  canUseTool?: CanUseTool;
  onElicitation?: OnElicitation;
  env?: NodeJS.ProcessEnv;
  pathToClaudeCodeExecutable?: Options["pathToClaudeCodeExecutable"];
  plugins?: Options["plugins"];
  thinking?: Options["thinking"];
  settings?: Options["settings"];
  extraArgs?: Options["extraArgs"];
  recordThreadId?: () => string;
}

export type ClaudeSdkReasoningEffort =
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export type ClaudeMutableFlagSettings = {
  autoMemoryEnabled: boolean;
  enableWorkflows: boolean;
  effortLevel?: ClaudeSdkReasoningEffort;
  ultracode: boolean;
  fastMode: boolean;
};

type SdkSessionMessageHandler = (message: SDKMessage) => void;
type SdkSessionDoneHandler = (error?: unknown) => void;

interface QueuedSdkInputMessage {
  message: SDKUserMessage;
  rejectConsumed: (error: Error) => void;
  resolveConsumed: () => void;
}

interface SdkPermissionOptions {
  allowDangerouslySkipPermissions?: true;
  permissionMode: ClaudePermissionMode;
}

interface BuildSdkPermissionOptionsArgs {
  allowBypassPermissions: boolean;
  permissionMode: ClaudePermissionMode | undefined;
}

interface AppendBoundedTextArgs {
  chunk: string;
  current: string;
}

interface BuildSdkDoneErrorMessageArgs {
  error: unknown;
  stderrTail: string;
}

const SDK_STDERR_TAIL_MAX_CHARS = 4_000;

export function isBypassPermissionsAvailable(): boolean {
  return process.getuid?.() !== 0;
}

function appendBoundedText(args: AppendBoundedTextArgs): string {
  const next = `${args.current}${args.chunk}`;
  if (next.length <= SDK_STDERR_TAIL_MAX_CHARS) {
    return next;
  }
  return next.slice(next.length - SDK_STDERR_TAIL_MAX_CHARS);
}

function getErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return isMissingClaudeCliMessage(message)
    ? missingClaudeCliGuidance()
    : message;
}

function buildSdkDoneErrorMessage(args: BuildSdkDoneErrorMessageArgs): string {
  const errorMessage = getErrorMessage(args.error);
  const stderrTail = args.stderrTail.trim();
  if (stderrTail.length === 0 || errorMessage.includes(stderrTail)) {
    return errorMessage;
  }
  return `${errorMessage}\n\nClaude Code stderr:\n${stderrTail}`;
}

function spawnRecordedClaudeProcess(args: {
  onStderr: (data: string) => void;
  spawnOptions: SpawnOptions;
  threadId: string | null;
}): SpawnedProcess {
  const child = spawn(args.spawnOptions.command, args.spawnOptions.args, {
    cwd: args.spawnOptions.cwd,
    env: args.spawnOptions.env,
    signal: args.spawnOptions.signal,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr?.setEncoding("utf8").on("data", (data: string) => {
    args.onStderr(data);
  });
  experimental_recordProviderChildIo(child, { threadId: args.threadId });
  return child as SpawnedProcess;
}

function buildSdkPermissionOptions(
  args: BuildSdkPermissionOptionsArgs,
): SdkPermissionOptions {
  const permissionMode = args.permissionMode ?? "default";
  if (!args.allowBypassPermissions) {
    return { permissionMode };
  }

  if (!isBypassPermissionsAvailable()) {
    return {
      permissionMode:
        permissionMode === "bypassPermissions" ? "default" : permissionMode,
    };
  }

  return {
    permissionMode,
    allowDangerouslySkipPermissions: true,
  };
}

interface ClaudeMcpAuthControls {
  mcpAuthenticate(serverName: string): Promise<unknown>;
  mcpSubmitOAuthCallbackUrl(
    serverName: string,
    callbackUrl: string,
  ): Promise<unknown>;
}

const claudeMcpAuthenticateReplySchema = z
  .object({
    authUrl: z.string().optional(),
    requiresUserAction: z.boolean().optional(),
  })
  .passthrough();

export const CLAUDE_CODE_MCP_SIGN_IN_MIN_VERSION = "2.1.63";

function claudeCodeVersionSupportsMcpSignIn(version: string | null): boolean {
  return (
    version !== null &&
    /^\d+\.\d+\.\d+/u.test(version) &&
    compareVersions(version, CLAUDE_CODE_MCP_SIGN_IN_MIN_VERSION) >= 0
  );
}

const claudeInitializeVersionSchema = z
  .object({ claude_code_version: z.string().optional() })
  .passthrough();

function hasMcpAuthControls(
  query: Query,
): query is Query & ClaudeMcpAuthControls {
  return (
    "mcpAuthenticate" in query &&
    typeof query.mcpAuthenticate === "function" &&
    "mcpSubmitOAuthCallbackUrl" in query &&
    typeof query.mcpSubmitOAuthCallbackUrl === "function"
  );
}

export class SdkSession {
  private query: Query | undefined;
  private sessionId: string | undefined;
  private inputResolve:
    | ((value: IteratorResult<SDKUserMessage>) => void)
    | null = null;
  private readonly inputQueue: QueuedSdkInputMessage[] = [];
  private inputDone = false;
  private readonly abortController = new AbortController();
  private readonly completion: Promise<void>;
  private complete: (() => void) | null = null;
  private stderrTail = "";
  private claudeCodeVersion: string | null = null;

  constructor(
    private readonly options: SdkSessionOptions,
    private readonly onMessage: SdkSessionMessageHandler,
    private readonly onDone: SdkSessionDoneHandler,
  ) {
    this.completion = new Promise((resolve) => {
      this.complete = resolve;
    });
  }

  getSessionId(): string | undefined {
    return this.sessionId;
  }

  canPushInput(): boolean {
    return !this.inputDone;
  }

  async waitForInitialization(): Promise<void> {
    const query = this.query;
    if (!query) {
      throw new Error("Claude SDK input stream is closed");
    }
    try {
      await query.initializationResult();
    } catch (error) {
      throw new Error(
        buildSdkDoneErrorMessage({ error, stderrTail: this.stderrTail }),
      );
    }
  }

  async setPermissionMode(mode: ClaudePermissionMode): Promise<void> {
    await this.query?.setPermissionMode(mode);
    this.options.permissionMode = mode;
  }

  async applyPermissionSettings(
    settings: Pick<Settings, "sandbox" | "permissions">,
  ): Promise<void> {
    await this.query?.applyFlagSettings(settings);
  }

  async supportedCommands(): Promise<SlashCommand[]> {
    return this.query ? this.query.supportedCommands() : [];
  }

  async mcpServerStatus(): Promise<McpServerStatus[]> {
    return this.query ? this.query.mcpServerStatus() : [];
  }

  supportsMcpSignIn(): boolean {
    return (
      this.query !== undefined &&
      hasMcpAuthControls(this.query) &&
      claudeCodeVersionSupportsMcpSignIn(this.claudeCodeVersion)
    );
  }

  async resolveMcpSignInSupport(): Promise<
    "supported" | "unsupported" | "version-unknown"
  > {
    const query = this.query;
    if (query === undefined || !hasMcpAuthControls(query)) {
      return "unsupported";
    }
    if (this.claudeCodeVersion === null) {
      const initialized = claudeInitializeVersionSchema.safeParse(
        await query.initializationResult().catch(() => null),
      );
      if (
        initialized.success &&
        initialized.data.claude_code_version !== undefined
      ) {
        this.claudeCodeVersion = initialized.data.claude_code_version;
      }
    }
    if (this.claudeCodeVersion === null) return "version-unknown";
    return claudeCodeVersionSupportsMcpSignIn(this.claudeCodeVersion)
      ? "supported"
      : "unsupported";
  }

  async authenticateMcpServer(
    serverName: string,
  ): Promise<{ authUrl: string | null }> {
    const query = this.requireMcpAuthControls();
    const reply = claudeMcpAuthenticateReplySchema.parse(
      (await query.mcpAuthenticate(serverName)) ?? {},
    );
    return {
      authUrl:
        reply.requiresUserAction === true && reply.authUrl !== undefined
          ? reply.authUrl
          : null,
    };
  }

  async submitMcpOAuthCallbackUrl(
    serverName: string,
    callbackUrl: string,
  ): Promise<void> {
    const query = this.requireMcpAuthControls();
    await query.mcpSubmitOAuthCallbackUrl(serverName, callbackUrl);
  }

  async reconnectMcpServer(serverName: string): Promise<void> {
    if (!this.query) {
      throw new Error("Claude SDK session is not running");
    }
    await this.query.reconnectMcpServer(serverName);
  }

  private requireMcpAuthControls(): Query & ClaudeMcpAuthControls {
    if (!this.query || !hasMcpAuthControls(this.query)) {
      throw new Error("This Claude Agent SDK cannot sign in to MCP servers");
    }
    return this.query;
  }

  async stopTask(taskId: string): Promise<void> {
    if (!this.query) {
      throw new Error("Claude SDK session is not running");
    }
    await this.query.stopTask(taskId);
  }

  async setModel(model: string | undefined): Promise<void> {
    await this.query?.setModel(model);
    this.options.model = model;
  }

  async applyMutableSettings(args: {
    effort: ClaudeSdkReasoningEffort | undefined;
    settings: ClaudeMutableFlagSettings;
  }): Promise<void> {
    await this.query?.applyFlagSettings(args.settings);
    this.options.effort = args.effort;
    const { effortLevel: _effortLevel, ...sessionSettings } = args.settings;
    const currentSettings =
      typeof this.options.settings === "object" ? this.options.settings : {};
    this.options.settings = {
      ...currentSettings,
      ...sessionSettings,
    };
  }

  start(resumeSessionId?: string): void {
    if (resumeSessionId) {
      this.sessionId = resumeSessionId;
    } else if (this.options.sessionId) {
      this.sessionId = this.options.sessionId;
    }

    this.stderrTail = "";
    const permissionOptions = buildSdkPermissionOptions({
      allowBypassPermissions: this.options.allowBypassPermissions,
      permissionMode: this.options.permissionMode,
    });
    const onStderr = (data: string): void => {
      this.stderrTail = appendBoundedText({
        current: this.stderrTail,
        chunk: data,
      });
    };
    const recordThreadId = this.options.recordThreadId;
    const sdkOptions: Options = {
      abortController: this.abortController,
      cwd: this.options.cwd,
      systemPrompt: this.options.systemPrompt,
      ...permissionOptions,
      ...(experimental_isProviderBridgeRecording()
        ? {
            spawnClaudeCodeProcess: (spawnOptions: SpawnOptions) =>
              spawnRecordedClaudeProcess({
                onStderr,
                spawnOptions,
                threadId: recordThreadId?.() ?? null,
              }),
          }
        : {}),
      includePartialMessages: true,
      settingSources: ["user", "project", "local"],
      persistSession: true,
      env: this.options.env ?? process.env,
      stderr: onStderr,
      ...(this.options.mcpServers
        ? { mcpServers: this.options.mcpServers }
        : {}),
      ...(this.options.allowedTools
        ? { allowedTools: this.options.allowedTools }
        : {}),
      ...(this.options.disallowedTools
        ? { disallowedTools: this.options.disallowedTools }
        : {}),
      ...(this.options.canUseTool
        ? { canUseTool: this.options.canUseTool }
        : {}),
      ...(this.options.onElicitation
        ? { onElicitation: this.options.onElicitation }
        : {}),
      ...(this.options.sandbox ? { sandbox: this.options.sandbox } : {}),
      ...(this.options.hooks ? { hooks: this.options.hooks } : {}),
      ...(resumeSessionId ? { resume: resumeSessionId } : {}),
      ...(!resumeSessionId && this.options.sessionId
        ? { sessionId: this.options.sessionId }
        : {}),
      ...(this.options.model ? { model: this.options.model } : {}),
      ...(this.options.additionalDirectories
        ? { additionalDirectories: [...this.options.additionalDirectories] }
        : {}),
      ...(this.options.effort ? { effort: this.options.effort } : {}),
      ...(this.options.pathToClaudeCodeExecutable
        ? {
            pathToClaudeCodeExecutable: this.options.pathToClaudeCodeExecutable,
          }
        : {}),
      ...(this.options.plugins ? { plugins: this.options.plugins } : {}),
      ...(this.options.thinking ? { thinking: this.options.thinking } : {}),
      ...(this.options.settings ? { settings: this.options.settings } : {}),
      extraArgs: {
        ...this.options.extraArgs,
        "replay-user-messages": null,
      },
    };

    try {
      this.query = query({
        prompt: this.createInputIterable(),
        options: sdkOptions,
      });
    } catch (error) {
      throw translateMissingClaudeCliError(error);
    }

    void this.consumeStream();
  }

  pushInput(
    text: string,
    promptId?: NonNullable<SDKUserMessage["uuid"]>,
  ): Promise<void> {
    const message: SDKUserMessage = {
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      session_id: this.sessionId ?? "",
      ...(promptId !== undefined ? { uuid: promptId } : {}),
    };

    if (this.inputDone) {
      return Promise.reject(new Error("Claude SDK input stream is closed"));
    }

    let resolveConsumed = (): void => {};
    let rejectConsumed = (_error: Error): void => {};
    const consumed = new Promise<void>((resolve, reject) => {
      resolveConsumed = resolve;
      rejectConsumed = reject;
    });

    if (this.inputResolve) {
      const resolve = this.inputResolve;
      this.inputResolve = null;
      resolve({ value: message, done: false });
      resolveConsumed();
      return consumed;
    }

    this.inputQueue.push({
      message,
      rejectConsumed,
      resolveConsumed,
    });
    return consumed;
  }

  stop(): void {
    this.inputDone = true;
    this.rejectQueuedInputs("Claude SDK session stopped before input consumed");
    this.resolveInputDone();
    this.abortController.abort();
    this.query?.close();
    this.query = undefined;
  }

  async closeGracefully(timeoutMs: number): Promise<void> {
    this.inputDone = true;
    this.rejectQueuedInputs("Claude SDK session closed before input consumed");

    const query = this.query;
    if (!query) {
      this.resolveInputDone();
      return;
    }

    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.interruptAndDrain(query),
        new Promise<void>((_, reject) => {
          timeout = setTimeout(() => {
            reject(
              new Error(
                `Claude SDK session did not close within ${timeoutMs}ms`,
              ),
            );
          }, timeoutMs);
        }),
      ]);
    } catch {
      this.stop();
    } finally {
      if (timeout) {
        clearTimeout(timeout);
      }
    }
  }

  private async interruptAndDrain(query: Query): Promise<void> {
    await query.interrupt();
    this.resolveInputDone();
    await this.completion;
  }

  private createInputIterable(): AsyncIterable<SDKUserMessage> {
    const self = this;
    return {
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<SDKUserMessage>> {
            if (self.inputQueue.length > 0) {
              const queued = self.inputQueue.shift();
              if (!queued) {
                return { value: undefined, done: true };
              }
              queued.resolveConsumed();
              return { value: queued.message, done: false };
            }
            if (self.inputDone) {
              return { value: undefined, done: true };
            }
            return new Promise<IteratorResult<SDKUserMessage>>((resolve) => {
              self.inputResolve = resolve;
            });
          },
          async return(): Promise<IteratorResult<SDKUserMessage>> {
            self.inputDone = true;
            self.rejectQueuedInputs(
              "Claude SDK input iterator closed before input consumed",
            );
            self.resolveInputDone();
            return { value: undefined, done: true };
          },
        };
      },
    };
  }

  private resolveInputDone(): void {
    if (!this.inputResolve) return;
    const resolve = this.inputResolve;
    this.inputResolve = null;
    resolve({ value: undefined, done: true });
  }

  private rejectQueuedInputs(message: string): void {
    const error = new Error(message);
    while (this.inputQueue.length > 0) {
      const queued = this.inputQueue.shift();
      if (!queued) {
        return;
      }
      queued.rejectConsumed(error);
    }
  }

  private async consumeStream(): Promise<void> {
    const q = this.query;
    if (!q) return;

    let sessionAnnounced = false;
    try {
      for await (const message of q) {
        if (message.type === "system" && message.subtype === "init") {
          sessionAnnounced = true;
          this.claudeCodeVersion = message.claude_code_version ?? null;
        }
        if (sessionAnnounced) this.captureSessionId(message);
        this.onMessage(message);
      }
      this.onDone();
    } catch (error) {
      this.onDone(
        new Error(
          buildSdkDoneErrorMessage({
            error,
            stderrTail: this.stderrTail,
          }),
        ),
      );
    } finally {
      this.inputDone = true;
      this.rejectQueuedInputs("Claude SDK stream ended before input consumed");
      this.resolveInputDone();
      this.query = undefined;
      if (this.complete) {
        this.complete();
        this.complete = null;
      }
    }
  }

  private captureSessionId(message: SDKMessage): void {
    const { session_id } = message;
    const providerThreadId = session_id?.trim() ?? "";
    if (providerThreadId.length > 0) {
      this.sessionId = providerThreadId;
    }
  }
}
