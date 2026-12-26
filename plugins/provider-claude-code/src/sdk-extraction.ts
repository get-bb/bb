import {
  type ThreadEventContextWindowUsage,
  type ThreadEventTokenUsageBreakdown,
  ZERO_TOKEN_USAGE,
  addTokenUsage,
  toPositiveNumber,
  extractResultText,
  normalizeProviderCommandOutput,
  textBlockSchema,
  toNonNegativeNumber,
} from "@get-bb/plugin-sdk/provider-bridge";
import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  claudeAssistantUsageMessageSchema,
  claudeModelTokenCountsSchema,
  claudeModelUsageSchema,
  messageContentSchema,
  sdkUsageSchema,
  streamEventSchema,
  thinkingBlockSchema,
  toolResultBlockSchema,
  toolUseBlockSchema,
  type ClaudeAssistantMessage,
  type ClaudeMessageContentBlock,
  type ClaudeResultMessage,
  type ClaudeSdkUsage,
  type ClaudeStreamEventMessage,
  type ClaudeToolUseResult,
  type ClaudeUserMessage,
} from "./schemas.js";

interface ClaudeContextWindowUsageArgs {
  fallbackModelContextWindow: number | null;
  latestRequestContextTokens: number | undefined;
  message: ClaudeResultMessage | SDKResultMessage;
}

interface ClaudeToolUseBlockData {
  id: string;
  input: unknown;
  name: string;
}

interface ClaudeToolResultBlockData {
  content: unknown;
  isError: boolean;
  toolName?: string;
  toolUseId: string;
  toolUseResult: ClaudeToolUseResult | null;
}

interface ParseClaudeMessageContentArgs {
  message: unknown;
}

interface ClaudeProcessOutputStreams {
  stderr: string;
  stdout: string;
}

interface ClaudeCommandExecutionOutputArgs {
  content: unknown;
  toolUseResult: ClaudeToolUseResult | null;
}

interface ClaudeCommandExitCodeArgs extends ClaudeCommandExecutionOutputArgs {
  isError: boolean;
}

const CLAUDE_EXIT_CODE_HEADER_PATTERN = /^(?:Error: )?Exit code ([1-9]\d*)$/;

const CLAUDE_EMPTY_BASH_OUTPUT_PLACEHOLDERS = [
  "(Bash completed with no output)",
] as const;
const LARGE_CLAUDE_CONTEXT_WINDOW = 1_000_000;
const LARGE_CLAUDE_CONTEXT_MODELS = new Set([
  "best",
  "claude-fable-5",
  "claude-fable-5-1",
  "claude-mythos-5",
  "claude-mythos-5-1",
  "fable",
]);

export function getNestedParentToolUseId(message: unknown): string | undefined {
  if (typeof message !== "object" || message === null) {
    return undefined;
  }
  if (!("parent_tool_use_id" in message)) {
    return undefined;
  }
  return typeof message.parent_tool_use_id === "string"
    ? message.parent_tool_use_id
    : undefined;
}

function parseMessageContent(
  message: ParseClaudeMessageContentArgs,
): ClaudeMessageContentBlock[] {
  const parsed = messageContentSchema.safeParse(message.message);
  return parsed.success ? (parsed.data.content ?? []) : [];
}

export function extractAssistantText(
  message: ClaudeAssistantMessage,
): string | undefined {
  const chunks: string[] = [];
  for (const block of parseMessageContent(message)) {
    const text = textBlockSchema.safeParse(block);
    if (text.success) chunks.push(text.data.text);
  }
  const joined = chunks.join("\n").trim();
  return joined.length > 0 ? joined : undefined;
}

export function extractToolUses(
  message: ClaudeAssistantMessage,
): ClaudeToolUseBlockData[] {
  const uses: ClaudeToolUseBlockData[] = [];
  for (const block of parseMessageContent(message)) {
    const tool = toolUseBlockSchema.safeParse(block);
    if (tool.success)
      uses.push({
        id: tool.data.id,
        name: tool.data.name,
        input: tool.data.input,
      });
  }
  return uses;
}

export function extractStreamTextDelta(
  message: ClaudeStreamEventMessage,
): string | undefined {
  const parsed = streamEventSchema.safeParse(message.event);
  if (!parsed.success) return undefined;

  if (parsed.data.type === "content_block_delta") {
    if (parsed.data.delta.type !== "text_delta") {
      return undefined;
    }
    return parsed.data.delta.text || undefined;
  }
  if (parsed.data.content_block.type !== "text") {
    return undefined;
  }
  return parsed.data.content_block.text || undefined;
}

export function extractStreamThinkingDelta(
  message: ClaudeStreamEventMessage,
): string | undefined {
  const parsed = streamEventSchema.safeParse(message.event);
  if (!parsed.success) return undefined;

  if (parsed.data.type === "content_block_delta") {
    if (parsed.data.delta.type !== "thinking_delta") {
      return undefined;
    }
    return parsed.data.delta.thinking || undefined;
  }
  if (parsed.data.content_block.type !== "thinking") {
    return undefined;
  }
  return parsed.data.content_block.thinking || undefined;
}

export function extractThinkingBlocks(
  message: ClaudeAssistantMessage,
): string[] {
  const thinkingBlocks: string[] = [];
  for (const block of parseMessageContent(message)) {
    const thinkingBlock = thinkingBlockSchema.safeParse(block);
    if (thinkingBlock.success && thinkingBlock.data.thinking.length > 0) {
      thinkingBlocks.push(thinkingBlock.data.thinking);
    }
  }
  return thinkingBlocks;
}

export function extractToolResults(
  message: ClaudeUserMessage,
): ClaudeToolResultBlockData[] {
  const results: ClaudeToolResultBlockData[] = [];
  for (const block of parseMessageContent(message)) {
    const result = toolResultBlockSchema.safeParse(block);
    if (result.success) {
      results.push({
        toolUseId: result.data.tool_use_id,
        toolName: result.data.tool_name,
        content: result.data.content,
        isError: result.data.is_error ?? false,
        toolUseResult: result.data.tool_use_result ?? null,
      });
    }
  }
  return results;
}

function combineClaudeProcessOutput(
  streams: ClaudeProcessOutputStreams,
): string | undefined {
  if (streams.stdout.length === 0) {
    return streams.stderr.length > 0 ? streams.stderr : undefined;
  }
  if (streams.stderr.length === 0) {
    return streams.stdout;
  }
  return streams.stdout.endsWith("\n")
    ? `${streams.stdout}${streams.stderr}`
    : `${streams.stdout}\n${streams.stderr}`;
}

export function extractClaudeCommandExitCode(
  args: ClaudeCommandExitCodeArgs,
): number {
  if (!args.isError) {
    return 0;
  }
  const headerSources = [
    extractResultText(args.content),
    typeof args.toolUseResult === "string" ? args.toolUseResult : "",
  ];
  for (const text of headerSources) {
    const firstLine = text.split(/\r?\n/, 1)[0]?.trim() ?? "";
    const exitCode = Number(
      CLAUDE_EXIT_CODE_HEADER_PATTERN.exec(firstLine)?.[1],
    );
    if (Number.isSafeInteger(exitCode)) {
      return exitCode;
    }
  }
  return 1;
}

export function extractClaudeCommandExecutionOutput(
  args: ClaudeCommandExecutionOutputArgs,
): string | undefined {
  const normalizedContentOutput = normalizeProviderCommandOutput({
    text: extractResultText(args.content),
    emptyPlaceholders: CLAUDE_EMPTY_BASH_OUTPUT_PLACEHOLDERS,
  });
  if (args.toolUseResult !== null) {
    if (typeof args.toolUseResult === "string") {
      return (
        normalizeProviderCommandOutput({
          text: args.toolUseResult,
          emptyPlaceholders: CLAUDE_EMPTY_BASH_OUTPUT_PLACEHOLDERS,
        }) ?? normalizedContentOutput
      );
    }
    return (
      combineClaudeProcessOutput({
        stdout: args.toolUseResult.stdout ?? "",
        stderr: args.toolUseResult.stderr ?? "",
      }) ?? normalizedContentOutput
    );
  }
  return normalizedContentOutput;
}

interface ClaudeResultTokenUsage {
  last: ThreadEventTokenUsageBreakdown;
  modelContextWindow: number | null;
  promptCacheTtlMs: number | undefined;
}

const CLAUDE_ONE_HOUR_CACHE_TTL_MS = 60 * 60_000;
const CLAUDE_FIVE_MINUTE_CACHE_TTL_MS = 5 * 60_000;

export function extractClaudeResultTokenUsage(
  message: ClaudeResultMessage | SDKResultMessage,
): ClaudeResultTokenUsage | undefined {
  const parsed = sdkUsageSchema.safeParse(message.usage);
  const last = parsed.success ? toTokenUsageBreakdown(parsed.data) : undefined;
  const parsedModelUsage = claudeModelUsageSchema.safeParse(message.modelUsage);
  const modelContextWindow = parsedModelUsage.success
    ? extractModelContextWindow(parsedModelUsage.data)
    : null;

  if (!last && modelContextWindow === null) {
    return undefined;
  }

  return {
    last: last ?? {
      totalTokens: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0,
    },
    modelContextWindow,
    promptCacheTtlMs: parsed.success
      ? toPromptCacheTtlMs(parsed.data)
      : undefined,
  };
}

export function extractClaudeCumulativeTokenUsage(
  message: ClaudeResultMessage,
): ThreadEventTokenUsageBreakdown | undefined {
  const parsed = claudeModelTokenCountsSchema.safeParse(message.modelUsage);
  if (!parsed.success) {
    return undefined;
  }
  let total = ZERO_TOKEN_USAGE;
  for (const usage of Object.values(parsed.data)) {
    total = addTokenUsage(
      total,
      toTokenUsageBreakdown({
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
        cache_read_input_tokens: usage.cacheReadInputTokens,
        cache_creation_input_tokens: usage.cacheCreationInputTokens,
      }),
    );
  }
  return total.totalTokens > 0 ? total : undefined;
}

export function subtractClaudeTokenUsage(
  total: ThreadEventTokenUsageBreakdown,
  previous: ThreadEventTokenUsageBreakdown,
): ThreadEventTokenUsageBreakdown | undefined {
  const inputTokens = total.inputTokens - previous.inputTokens;
  const outputTokens = total.outputTokens - previous.outputTokens;
  const cacheReadTokens =
    (total.cacheReadInputTokens ?? 0) - (previous.cacheReadInputTokens ?? 0);
  const cacheCreationTokens =
    (total.cacheWriteInputTokens ?? 0) - (previous.cacheWriteInputTokens ?? 0);
  if (
    Math.min(inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens) <
    0
  ) {
    return undefined;
  }
  return toTokenUsageBreakdown({
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cache_read_input_tokens: cacheReadTokens,
    cache_creation_input_tokens: cacheCreationTokens,
  });
}

export function extractClaudeContextWindowUsage(
  args: ClaudeContextWindowUsageArgs,
): ThreadEventContextWindowUsage | undefined {
  const parsedModelUsage = claudeModelUsageSchema.safeParse(
    args.message.modelUsage,
  );
  const modelContextWindow = parsedModelUsage.success
    ? (extractModelContextWindow(parsedModelUsage.data) ??
      args.fallbackModelContextWindow)
    : args.fallbackModelContextWindow;
  const usedTokens = args.latestRequestContextTokens ?? null;

  if (usedTokens === null && modelContextWindow === null) {
    return undefined;
  }

  return {
    usedTokens,
    modelContextWindow,
    estimated: true,
  };
}

export function extractClaudeRequestContextTokens(
  message: ClaudeAssistantMessage,
): number | null {
  const parsedMessage = claudeAssistantUsageMessageSchema.safeParse(
    message.message,
  );
  if (!parsedMessage.success || !parsedMessage.data.usage) {
    return null;
  }

  return toClaudeCurrentContextTokens(parsedMessage.data.usage);
}

function toTokenUsageBreakdown(
  usage: ClaudeSdkUsage,
): ThreadEventTokenUsageBreakdown {
  const inputTokens = toNonNegativeNumber(usage.input_tokens);
  const outputTokens = toNonNegativeNumber(usage.output_tokens);
  const cacheReadTokens = toNonNegativeNumber(usage.cache_read_input_tokens);
  const cacheCreationTokens = toNonNegativeNumber(
    usage.cache_creation_input_tokens,
  );
  const cachedInputTokens = cacheReadTokens + cacheCreationTokens;

  return {
    totalTokens: inputTokens + outputTokens + cachedInputTokens,
    inputTokens,
    cachedInputTokens,
    ...(usage.cache_read_input_tokens === undefined
      ? {}
      : { cacheReadInputTokens: usage.cache_read_input_tokens }),
    ...(usage.cache_creation_input_tokens === undefined
      ? {}
      : { cacheWriteInputTokens: usage.cache_creation_input_tokens }),
    outputTokens,
    reasoningOutputTokens: 0,
  };
}

function toPromptCacheTtlMs(usage: ClaudeSdkUsage): number | undefined {
  const writes = usage.cache_creation;
  if (toNonNegativeNumber(writes?.ephemeral_1h_input_tokens) > 0) {
    return CLAUDE_ONE_HOUR_CACHE_TTL_MS;
  }
  if (toNonNegativeNumber(writes?.ephemeral_5m_input_tokens) > 0) {
    return CLAUDE_FIVE_MINUTE_CACHE_TTL_MS;
  }
  return undefined;
}

function toClaudeCurrentContextTokens(usage: ClaudeSdkUsage): number | null {
  return (
    toNonNegativeNumber(usage.input_tokens) +
    toNonNegativeNumber(usage.cache_read_input_tokens) +
    toNonNegativeNumber(usage.cache_creation_input_tokens)
  );
}

function extractModelContextWindow(
  modelUsage: Record<string, { contextWindow: number }> | undefined,
): number | null {
  if (!modelUsage) return null;

  let largestContextWindow: number | null = null;
  for (const [model, usage] of Object.entries(modelUsage)) {
    const reportedContextWindow = toPositiveNumber(usage.contextWindow);
    if (reportedContextWindow === undefined) continue;

    const modelContextWindow = resolveClaudeModelContextWindowHint(model);
    const contextWindow =
      modelContextWindow === null
        ? reportedContextWindow
        : Math.max(reportedContextWindow, modelContextWindow);
    if (largestContextWindow === null || contextWindow > largestContextWindow) {
      largestContextWindow = contextWindow;
    }
  }

  return largestContextWindow;
}

export function resolveClaudeModelContextWindowHint(
  selectedModel: string,
): number | null {
  if (
    selectedModel.endsWith("[1m]") ||
    LARGE_CLAUDE_CONTEXT_MODELS.has(selectedModel)
  ) {
    return LARGE_CLAUDE_CONTEXT_WINDOW;
  }
  return null;
}
