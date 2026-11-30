import type {
  AvailableModel,
  ProviderErrorInfo,
  ProviderRateLimitState,
} from "@bb/domain";
import type { DeltaItemShape } from "@bb/provider-bridge-protocol";
import { basename } from "node:path";
import { z } from "zod";
import {
  CURSOR_ACP_MAINTENANCE,
  type AcpMaintenanceDialect,
} from "./bridge/provider-maintenance.js";
import { delegationPresentation } from "./presentation.js";
import {
  commandRawOutputSchema,
  type AcpClassifiedToolCall,
  type AcpCommandResult,
} from "./tool-classification.js";
import {
  acpToolKindSchema,
  type AcpToolCallUpdateEvent,
  type AcpToolKind,
} from "./wire.js";

export interface AcpToolIdentity {
  name?: string;
  kind?: AcpToolKind;
}

export interface AcpDelegationReport {
  toolCallId: string;
  childRef: string;
  label: string;
  detail?: string;
}

type AcpCompactionOutcome =
  | { status: "completed" }
  | { status: "skipped"; detail: string }
  | { status: "failed"; error: string };

export interface AcpReplyFailure {
  detail: string;
  errorInfo: ProviderErrorInfo;
  rateLimits: ProviderRateLimitState;
}

export interface AcpDialect {
  readonly id: string;
  toolIdentity?(event: AcpToolCallUpdateEvent): AcpToolIdentity | undefined;
  classifyToolCall?(
    event: AcpToolCallUpdateEvent,
  ): AcpClassifiedToolCall | undefined;
  commandResult?(event: AcpToolCallUpdateEvent): AcpCommandResult | undefined;
  normalizeCommandEvent?(
    event: AcpToolCallUpdateEvent,
    call: AcpToolCallUpdateEvent,
  ): AcpToolCallUpdateEvent;
  normalizeToolCallEvent?(
    event: AcpToolCallUpdateEvent,
    call: AcpToolCallUpdateEvent,
  ): AcpToolCallUpdateEvent;
  readonly clientRequestMethods?: readonly string[];
  handleClientRequest?(
    method: string,
    params: unknown,
  ): AcpClientRequestOutcome | undefined;
  maintenance?: AcpMaintenanceDialect;
  presentModel?(model: AvailableModel): AvailableModel;
  readonly elicitationDescriptionIsHeading?: boolean;
  systemPromptParams?(instructions: string): Record<string, unknown>;
  replyFailure?(reply: string, nowMs: number): AcpReplyFailure | undefined;
}

export interface AcpClientRequestOutcome {
  result: Record<string, unknown>;
  delegation?: AcpDelegationReport;
}

export const GENERIC_ACP_DIALECT: AcpDialect = { id: "acp" };

const grokToolMetaSchema = z
  .object({
    "x.ai/tool": z
      .object({
        name: z.string().optional(),
        kind: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

function grokToolIdentity(
  event: AcpToolCallUpdateEvent,
): AcpToolIdentity | undefined {
  const meta = grokToolMetaSchema.safeParse(event["_meta"]);
  if (!meta.success) {
    return undefined;
  }
  const tool = meta.data["x.ai/tool"];
  const kind = acpToolKindSchema.safeParse(tool.kind);
  return {
    ...(tool.name !== undefined && tool.name.length > 0
      ? { name: tool.name }
      : {}),
    ...(kind.success ? { kind: kind.data } : {}),
  };
}

const GROK_SPAWN_SUBAGENT_TOOL = "spawn_subagent";
const grokSpawnSubagentInputSchema = z
  .object({
    description: z.string().optional(),
    prompt: z.string().optional(),
    subagent_type: z.string().optional(),
  })
  .passthrough();

function grokClassifyToolCall(
  event: AcpToolCallUpdateEvent,
): AcpClassifiedToolCall | undefined {
  if (grokToolIdentity(event)?.name !== GROK_SPAWN_SUBAGENT_TOOL) {
    return undefined;
  }
  const parsed = grokSpawnSubagentInputSchema.safeParse(event.rawInput);
  const input = parsed.success ? parsed.data : undefined;
  const label =
    input?.description ?? input?.prompt ?? event.title ?? "Subagent";
  const shape: DeltaItemShape = {
    type: "delegation",
    childRef: event.toolCallId,
    label,
    background: false,
  };
  return {
    item: shape,
    presentation: delegationPresentation({
      label,
      ...(input?.subagent_type === undefined
        ? {}
        : { detail: input.subagent_type }),
    }),
  };
}

export const GROK_ACP_DIALECT: AcpDialect = {
  id: "grok",
  toolIdentity: grokToolIdentity,
  classifyToolCall: grokClassifyToolCall,
};

const grokModelMetaSchema = z
  .object({
    totalContextTokens: z.number().int().positive(),
  })
  .passthrough();

const grokPromptMetaSchema = z
  .object({
    inputTokens: z.number().int().nonnegative().optional(),
    totalTokens: z.number().int().nonnegative().optional(),
    usage: z
      .object({
        inputTokens: z.number().int().nonnegative().optional(),
        totalTokens: z.number().int().nonnegative().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const grokPromptResultSchema = z
  .object({
    _meta: grokPromptMetaSchema.optional(),
  })
  .passthrough();

const grokSessionModelSchema = z
  .object({
    modelId: z.string(),
    _meta: grokModelMetaSchema.optional(),
  })
  .passthrough();

const grokSessionModelsSchema = z
  .object({
    currentModelId: z.string().optional(),
    availableModels: z.array(grokSessionModelSchema).optional(),
  })
  .passthrough();

export function grokContextWindowSizeFromSessionModels(
  models: unknown,
): number | undefined {
  const parsed = grokSessionModelsSchema.safeParse(models);
  if (!parsed.success) {
    return undefined;
  }
  const available = parsed.data.availableModels ?? [];
  const currentId = parsed.data.currentModelId;
  const ordered = [
    ...(currentId === undefined
      ? []
      : available.filter((model) => model.modelId === currentId)),
    ...available,
  ];
  for (const model of ordered) {
    if (model._meta !== undefined) {
      return model._meta.totalContextTokens;
    }
  }
  return undefined;
}

export function grokContextUsageFromPromptResult(
  result: unknown,
): { used: number } | undefined {
  const parsed = grokPromptResultSchema.safeParse(result);
  if (!parsed.success) {
    return undefined;
  }
  const meta = parsed.data._meta;
  const used =
    meta?.usage?.inputTokens ??
    meta?.inputTokens ??
    meta?.usage?.totalTokens ??
    meta?.totalTokens;
  return used === undefined ? undefined : { used };
}

const CURSOR_TASK_TOOL = "task";
const cursorTaskRawInputSchema = z
  .object({ _toolName: z.string().optional() })
  .passthrough();

const CURSOR_TASK_METHOD = "cursor/task";
const cursorTaskParamsSchema = z
  .object({
    toolCallId: z.string(),
    description: z.string().optional(),
    prompt: z.string().optional(),
    agentId: z.string().optional(),
    model: z.string().optional(),
  })
  .passthrough();

function cursorClassifyToolCall(
  event: AcpToolCallUpdateEvent,
): AcpClassifiedToolCall | undefined {
  const parsed = cursorTaskRawInputSchema.safeParse(event.rawInput);
  if (!parsed.success || parsed.data._toolName !== CURSOR_TASK_TOOL) {
    return undefined;
  }
  const label = event.title ?? "Subagent task";
  const shape: DeltaItemShape = {
    type: "delegation",
    childRef: event.toolCallId,
    label,
    background: false,
  };
  return {
    item: shape,
    presentation: delegationPresentation({ label }),
  };
}

function cursorHandleClientRequest(
  method: string,
  params: unknown,
): AcpClientRequestOutcome | undefined {
  if (method !== CURSOR_TASK_METHOD) {
    return undefined;
  }
  const parsed = cursorTaskParamsSchema.safeParse(params);
  if (!parsed.success) {
    return { result: {} };
  }
  const task = parsed.data;
  const label = task.description ?? task.prompt;
  if (label === undefined) {
    return { result: {} };
  }
  return {
    result: {},
    delegation: {
      toolCallId: task.toolCallId,
      childRef: task.agentId ?? task.toolCallId,
      label,
      ...(task.model === undefined ? {} : { detail: `model ${task.model}` }),
    },
  };
}

export const CURSOR_ACP_DIALECT: AcpDialect = {
  id: "cursor",
  classifyToolCall: cursorClassifyToolCall,
  clientRequestMethods: [CURSOR_TASK_METHOD],
  handleClientRequest: cursorHandleClientRequest,
  maintenance: CURSOR_ACP_MAINTENANCE,
};

const ompBashRawInputSchema = z
  .object({
    command: z.string(),
    async: z.boolean().optional(),
  })
  .passthrough();

const ompBashRawOutputSchema = commandRawOutputSchema.extend({
  content: z.array(
    z
      .object({
        type: z.literal("text"),
        text: z.string(),
      })
      .passthrough(),
  ),
  details: z
    .object({
      exitCode: z.number().int().optional(),
      wallTimeMs: z.number().nonnegative().optional(),
      timedOut: z.boolean().optional(),
      signal: z.unknown().optional(),
      async: z.unknown().optional(),
    })
    .passthrough(),
});

function stripOmpTrailingNotice(text: string, notice: string): string {
  const suffix = `\n\n${notice}`;
  return text.endsWith(suffix) ? text.slice(0, -suffix.length) : text;
}

function ompCommandResult(
  event: AcpToolCallUpdateEvent,
): AcpCommandResult | undefined {
  if (event.kind !== "execute") {
    return undefined;
  }
  const parsedInput = ompBashRawInputSchema.safeParse(event.rawInput);
  const parsedOutput = ompBashRawOutputSchema.safeParse(event.rawOutput);
  if (
    !parsedInput.success ||
    parsedInput.data.command.trim().length === 0 ||
    !parsedOutput.success
  ) {
    return undefined;
  }
  const rawOutput = parsedOutput.data;
  const details = rawOutput.details;
  const hasGenericCommandResult =
    rawOutput.exitCode !== undefined ||
    rawOutput.exit_code !== undefined ||
    rawOutput.stdout !== undefined ||
    rawOutput.stderr !== undefined ||
    rawOutput.output_for_prompt !== undefined ||
    (rawOutput.signal !== undefined && rawOutput.signal !== null) ||
    rawOutput.timed_out === true;
  if (
    parsedInput.data.async === true ||
    details.async !== undefined ||
    hasGenericCommandResult
  ) {
    return undefined;
  }
  if (details.exitCode === undefined && details.wallTimeMs === undefined) {
    return undefined;
  }

  let output = rawOutput.content.map((block) => block.text).join("\n");
  if (details.exitCode !== undefined) {
    output = stripOmpTrailingNotice(
      output,
      `Command exited with code ${String(details.exitCode)}`,
    );
  }
  if (details.wallTimeMs !== undefined) {
    output = stripOmpTrailingNotice(
      output,
      `Wall time: ${(details.wallTimeMs / 1_000).toFixed(2)} seconds`,
    );
  }

  const isCompletedForegroundBash =
    event.status === "completed" &&
    details.timedOut !== true &&
    (details.signal === undefined || details.signal === null);
  const exitCode =
    details.exitCode ?? (isCompletedForegroundBash ? 0 : undefined);
  return {
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(output.length === 0 ? {} : { output }),
  };
}

const OMP_COMPACTION_FAILURE_PATTERN = /\bcompaction failed\b/i;
const OMP_COMPACTION_NOOP_PATTERN =
  /\b(?:nothing to compact|already compacted)\b/i;

export function compactionOutcomeForEndTurn(
  dialect: AcpDialect,
  agentMessage: string,
): AcpCompactionOutcome {
  if (dialect.id !== "omp") {
    return { status: "completed" };
  }
  const text = agentMessage.trim();
  if (!OMP_COMPACTION_FAILURE_PATTERN.test(text)) {
    return { status: "completed" };
  }
  return OMP_COMPACTION_NOOP_PATTERN.test(text)
    ? { status: "skipped", detail: text }
    : { status: "failed", error: text };
}

function presentProviderPrefixedModel(model: AvailableModel): AvailableModel {
  const separator = model.id.indexOf("/");
  if (separator <= 0) {
    return model;
  }
  const routeProviderId = model.id.slice(0, separator);
  const prefix = `${routeProviderId}/`;
  return {
    ...model,
    displayName: model.displayName.startsWith(prefix)
      ? model.displayName.slice(prefix.length)
      : model.displayName,
    routeProviderId,
  };
}

export const OMP_ACP_DIALECT: AcpDialect = {
  id: "omp",
  commandResult: ompCommandResult,
  presentModel: presentProviderPrefixedModel,
  elicitationDescriptionIsHeading: true,
};

const openCodeCommandRawOutputSchema = z
  .object({
    output: z.unknown().optional(),
    metadata: z
      .object({
        exit: z.number().int().nullable().optional(),
        output: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

function normalizeOpenCodeCommandEvent(
  event: AcpToolCallUpdateEvent,
): AcpToolCallUpdateEvent {
  const parsed = openCodeCommandRawOutputSchema.safeParse(event.rawOutput);
  if (!parsed.success) {
    return event;
  }
  const rawOutput = parsed.data;
  const output =
    typeof rawOutput.output === "string"
      ? rawOutput.output
      : rawOutput.metadata?.output;
  const hasSharedOutput =
    rawOutput["stdout"] !== undefined ||
    rawOutput["stderr"] !== undefined ||
    rawOutput["output_for_prompt"] !== undefined;
  const hasSharedExitCode =
    rawOutput["exitCode"] !== undefined || rawOutput["exit_code"] !== undefined;
  const exitCode = rawOutput.metadata?.exit ?? undefined;
  if (
    (output === undefined || hasSharedOutput) &&
    (exitCode === undefined || hasSharedExitCode)
  ) {
    return event;
  }
  return {
    ...event,
    rawOutput: {
      ...rawOutput,
      ...(output === undefined || hasSharedOutput ? {} : { stdout: output }),
      ...(exitCode === undefined || hasSharedExitCode ? {} : { exitCode }),
    },
  };
}

export const OPENCODE_ACP_DIALECT: AcpDialect = {
  id: "opencode",
  normalizeCommandEvent: normalizeOpenCodeCommandEvent,
  presentModel: presentProviderPrefixedModel,
};

export const FX_ACP_DIALECT: AcpDialect = {
  id: "fx",
  systemPromptParams: (instructions) => ({
    systemPrompt: [{ type: "text", text: instructions }],
  }),
};

const ANTIGRAVITY_QUOTA_NOTICE =
  /(?:^|\n)⚠\uFE0F? (Individual quota reached\.[^\n]*?)\s*$/u;
const ANTIGRAVITY_RESET_DURATION =
  /Resets in (?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?\.?$/u;

function antigravityResetDelayMs(notice: string): number | null {
  const parts = ANTIGRAVITY_RESET_DURATION.exec(notice)?.slice(1) ?? [];
  if (parts.every((part) => part === undefined)) {
    return null;
  }
  const [days = 0, hours = 0, minutes = 0, seconds = 0] = parts.map((part) =>
    part === undefined ? 0 : Number(part),
  );
  return (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1_000;
}

function antigravityReplyFailure(
  reply: string,
  nowMs: number,
): AcpReplyFailure | undefined {
  const notice = ANTIGRAVITY_QUOTA_NOTICE.exec(reply)?.[1];
  if (notice === undefined) {
    return undefined;
  }
  const resetDelayMs = antigravityResetDelayMs(notice);
  return {
    detail: notice,
    errorInfo: {
      category: "rate-limit",
      providerCode: "individual_quota_reached",
      httpStatusCode: null,
    },
    rateLimits: {
      providerId: "acp-antigravity",
      status: "blocked",
      kind: "subscription-window",
      windows: [
        {
          providerKey: "individual-quota",
          label: "Individual quota",
          status: "blocked",
          resetsAtMs: resetDelayMs === null ? null : nowMs + resetDelayMs,
        },
      ],
      reachedReason: null,
      overageStatus: null,
      overageReason: null,
    },
  };
}

export const ANTIGRAVITY_ACP_DIALECT: AcpDialect = {
  id: "antigravity",
  replyFailure: antigravityReplyFailure,
};

const BUILT_IN_DIALECTS: readonly AcpDialect[] = [
  GENERIC_ACP_DIALECT,
  CURSOR_ACP_DIALECT,
  GROK_ACP_DIALECT,
  OMP_ACP_DIALECT,
  OPENCODE_ACP_DIALECT,
  FX_ACP_DIALECT,
  ANTIGRAVITY_ACP_DIALECT,
];

const DIALECTS_BY_ID = new Map<string, AcpDialect>(
  BUILT_IN_DIALECTS.map((dialect) => [dialect.id, dialect]),
);

export function registerAcpDialect(dialect: AcpDialect): void {
  if (dialect.id.trim() === "") {
    throw new Error("An ACP dialect needs a non-empty id.");
  }
  if (BUILT_IN_DIALECTS.some((builtIn) => builtIn.id === dialect.id)) {
    throw new Error(
      `ACP dialect id "${dialect.id}" is reserved by a built-in dialect.`,
    );
  }
  DIALECTS_BY_ID.set(dialect.id, dialect);
}

const DIALECT_IDS_BY_COMMAND: Readonly<Record<string, string>> = {
  agy: ANTIGRAVITY_ACP_DIALECT.id,
  "cursor-agent": CURSOR_ACP_DIALECT.id,
  fx: FX_ACP_DIALECT.id,
  grok: GROK_ACP_DIALECT.id,
  omp: OMP_ACP_DIALECT.id,
  opencode: OPENCODE_ACP_DIALECT.id,
};

export function resolveAcpDialect(launch: {
  dialectId?: string | undefined;
  command: string;
}): AcpDialect {
  if (launch.dialectId !== undefined) {
    return DIALECTS_BY_ID.get(launch.dialectId) ?? GENERIC_ACP_DIALECT;
  }
  const byCommand = DIALECT_IDS_BY_COMMAND[basename(launch.command)];
  return byCommand === undefined
    ? GENERIC_ACP_DIALECT
    : (DIALECTS_BY_ID.get(byCommand) ?? GENERIC_ACP_DIALECT);
}
