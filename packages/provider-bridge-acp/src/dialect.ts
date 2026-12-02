import type {
  AvailableModel,
  ProviderErrorInfo,
  ProviderRateLimitState,
} from "@bb/domain";
import type { DeltaItemShape } from "@bb/provider-bridge-protocol";
import { basename } from "node:path";
import {
  presentationTitle,
  withTitle,
} from "@bb/provider-bridge-protocol/bridge-kit";
import { z } from "zod";
import {
  buildAcpNativeReasoningSupport,
  type AcpNativeModelSupport,
} from "./bridge/model-catalog.js";
import {
  GROK_ACP_MAINTENANCE,
  type AcpMaintenanceDialect,
} from "./bridge/provider-maintenance.js";
import type { AcpElicitationResponse } from "./elicitation.js";
import type { AcpAgentCapabilities } from "./client/capabilities.js";
import { AcpAgentResponseError } from "./bridge/agent-connection.js";
import type { AcpSessionSteering } from "./steering.js";
import { delegationPresentation } from "./presentation.js";
import {
  acpToolItem,
  commandRawOutputSchema,
  type AcpClassifiedToolCall,
  type AcpCommandResult,
} from "./tool-classification.js";
import {
  acpToolKindSchema,
  type AcpContentBlock,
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
  modelSupportFromSessionModels?(
    models: unknown,
  ): ReadonlyMap<string, AcpNativeModelSupport>;
  readonly modelCatalogUpdateTimeoutMs?: number;
  readonly elicitationDescriptionIsHeading?: boolean;
  readonly nativeQuestion?: AcpNativeQuestion;
  systemPromptParams?(
    instructions: string,
    capabilities: AcpAgentCapabilities,
  ): Record<string, unknown> | undefined;
  readonly deferBridgeTools?: boolean;
  steering?(capabilities: AcpAgentCapabilities): AcpSessionSteering | undefined;
  classifyReplyFailure?(
    reply: AcpTurnReply,
    nowMs: number,
  ): AcpTurnReplyClassification | undefined;
}

export interface AcpTurnReply {
  readonly text: string;
  readonly standalone: boolean;
}

export interface AcpTurnReplyClassification {
  readonly message: string;
  readonly detail: string;
  readonly errorInfo: ProviderErrorInfo;
  readonly rateLimits?: ProviderRateLimitState;
}

export interface AcpNativeQuestion {
  readonly method: string;
  toElicitation(params: unknown): Record<string, unknown> | null;
  toResponse(params: unknown, response: AcpElicitationResponse): unknown;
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

const GROK_TOOL_KINDS: Readonly<Record<string, AcpToolKind>> = {
  web_fetch: "fetch",
  web_search: "search",
};

function grokToolIdentity(
  event: AcpToolCallUpdateEvent,
): AcpToolIdentity | undefined {
  const meta = grokToolMetaSchema.safeParse(event["_meta"]);
  if (!meta.success) {
    return undefined;
  }
  const tool = meta.data["x.ai/tool"];
  const kind = acpToolKindSchema.safeParse(
    GROK_TOOL_KINDS[tool.kind ?? ""] ?? tool.kind,
  );
  return {
    ...(tool.name !== undefined && tool.name.length > 0
      ? { name: tool.name }
      : {}),
    ...(kind.success ? { kind: kind.data } : {}),
  };
}

const GROK_SPAWN_SUBAGENT_TOOL = "spawn_subagent";
const GROK_ASK_USER_QUESTION_TOOL = "ask_user_question";
const grokAskUserQuestionInputSchema = z
  .object({
    questions: z
      .array(z.object({ question: z.string() }).passthrough())
      .optional(),
  })
  .passthrough();

function grokAskUserQuestionItem(
  event: AcpToolCallUpdateEvent,
): AcpClassifiedToolCall {
  const parsed = grokAskUserQuestionInputSchema.safeParse(event.rawInput);
  const question = parsed.success
    ? parsed.data.questions?.[0]?.question
    : undefined;
  return acpToolItem(
    event,
    GROK_ASK_USER_QUESTION_TOOL,
    withTitle(
      {
        label: { pending: "Asking a question", completed: "Asked a question" },
        icon: { glyph: "MessageQuestion" },
      },
      question === undefined ? undefined : presentationTitle(question),
    ),
  );
}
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
  const name = grokToolIdentity(event)?.name;
  if (name === GROK_ASK_USER_QUESTION_TOOL) {
    return grokAskUserQuestionItem(event);
  }
  if (name !== GROK_SPAWN_SUBAGENT_TOOL) {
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

const grokReasoningEffortSchema = z
  .object({
    value: z.string().min(1),
    label: z.string().nullish(),
    description: z.string().nullish(),
    default: z.boolean().nullish(),
  })
  .passthrough();

const grokModelOptionSchema = z
  .object({
    id: z.string(),
    values: z.array(z.object({ value: z.string() }).passthrough()).nullish(),
  })
  .passthrough();

const grokModelSupportMetaSchema = z
  .object({
    supportsReasoningEffort: z.boolean().nullish(),
    reasoningEfforts: z.array(grokReasoningEffortSchema).nullish(),
    reasoningEffort: z.string().nullish(),
    modelOptions: z.array(grokModelOptionSchema).nullish(),
  })
  .passthrough();

const grokModelSupportListSchema = z
  .object({
    availableModels: z.array(
      z
        .object({
          modelId: z.string().min(1),
          _meta: grokModelSupportMetaSchema.nullish(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

function grokModelSupportFromSessionModels(
  models: unknown,
): ReadonlyMap<string, AcpNativeModelSupport> {
  const parsed = grokModelSupportListSchema.safeParse(models);
  const supportByModel = new Map<string, AcpNativeModelSupport>();
  if (!parsed.success) {
    return supportByModel;
  }
  for (const model of parsed.data.availableModels) {
    const meta = model._meta;
    if (meta === null || meta === undefined) {
      continue;
    }
    const efforts =
      meta.supportsReasoningEffort === false
        ? []
        : (meta.reasoningEfforts ?? []);
    const currentValue =
      meta.reasoningEffort ??
      efforts.find((effort) => effort.default === true)?.value;
    const fast = (meta.modelOptions ?? []).some(
      (option) =>
        option.id === "fast" &&
        (option.values ?? []).some((value) => value.value === "true"),
    );
    supportByModel.set(model.modelId, {
      ...buildAcpNativeReasoningSupport({
        id: "reasoning_effort",
        category: "thought_level",
        type: "select",
        ...(currentValue === undefined || currentValue === null
          ? {}
          : { currentValue }),
        options: efforts.map((effort) => ({
          value: effort.value,
          ...(effort.label ? { name: effort.label } : {}),
          ...(effort.description ? { description: effort.description } : {}),
        })),
      }),
      supportedServiceTiers: fast ? [{ id: "fast" }] : [],
    });
  }
  return supportByModel;
}

const GROK_ASK_USER_QUESTION_METHOD = "_x.ai/ask_user_question";
const GROK_OTHER_SUFFIX = "__other";

const grokAskUserQuestionParamsSchema = z
  .object({
    questions: z
      .array(
        z
          .object({
            id: z.string().min(1).optional(),
            question: z.string().min(1),
            multiSelect: z.boolean().optional(),
            options: z
              .array(
                z
                  .object({
                    label: z.string().min(1),
                    description: z.string().optional(),
                  })
                  .passthrough(),
              )
              .default([]),
          })
          .passthrough(),
      )
      .min(1),
  })
  .passthrough();

type GrokQuestion = z.infer<
  typeof grokAskUserQuestionParamsSchema
>["questions"][number];

function grokQuestionKey(question: GrokQuestion, index: number): string {
  return question.id ?? `question_${index + 1}`;
}

const GROK_OTHER_CHOICE = "other";

function grokQuestionHasOther(question: GrokQuestion): boolean {
  return (
    question.options.length > 0 &&
    !question.options.some((option) => option.label === GROK_OTHER_CHOICE)
  );
}

function grokQuestionField(question: GrokQuestion): Record<string, unknown> {
  const choices = [
    ...question.options.map((option) => ({
      const: option.label,
      title: option.label,
      ...(option.description ? { description: option.description } : {}),
    })),
    ...(grokQuestionHasOther(question)
      ? [{ const: GROK_OTHER_CHOICE, title: "Other" }]
      : []),
  ];
  if (choices.length === 0) {
    return { title: question.question, type: "string" };
  }
  return question.multiSelect === true
    ? { title: question.question, type: "array", items: { anyOf: choices } }
    : { title: question.question, type: "string", oneOf: choices };
}

const GROK_NATIVE_QUESTION: AcpNativeQuestion = {
  method: GROK_ASK_USER_QUESTION_METHOD,
  toElicitation(params) {
    const parsed = grokAskUserQuestionParamsSchema.safeParse(params);
    if (!parsed.success) {
      return null;
    }
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    parsed.data.questions.forEach((question, index) => {
      const key = grokQuestionKey(question, index);
      properties[key] = grokQuestionField(question);
      if (grokQuestionHasOther(question)) {
        properties[`${key}${GROK_OTHER_SUFFIX}`] = {
          type: "string",
          title: "Other",
        };
      }
      if (question.options.length === 0 || grokQuestionHasOther(question)) {
        required.push(key);
      }
    });
    return {
      mode: "form",
      requestedSchema: { type: "object", properties, required },
    };
  },
  toResponse(params, response) {
    const parsed = grokAskUserQuestionParamsSchema.safeParse(params);
    if (!parsed.success || response.action !== "accept") {
      return { outcome: "cancelled" };
    }
    const answers: Record<string, string> = {};
    parsed.data.questions.forEach((question, index) => {
      const key = grokQuestionKey(question, index);
      const value = response.content[key];
      const other = response.content[`${key}${GROK_OTHER_SUFFIX}`];
      const hasOther = grokQuestionHasOther(question);
      const picked = [
        ...(Array.isArray(value) ? value : [value]).filter(
          (entry): entry is string =>
            typeof entry === "string" &&
            entry !== "" &&
            !(hasOther && entry === GROK_OTHER_CHOICE),
        ),
        ...(typeof other === "string" && other.trim() !== ""
          ? [other.trim()]
          : []),
      ];
      if (picked.length > 0) {
        answers[question.question] = picked.join(", ");
      }
    });
    return Object.keys(answers).length === 0
      ? { outcome: "cancelled" }
      : { outcome: "accepted", answers };
  },
};

function steerText(prompt: readonly AcpContentBlock[]): string {
  return prompt
    .map((block) => (typeof block["text"] === "string" ? block["text"] : ""))
    .join("\n");
}

const grokInterjectResultSchema = z
  .object({
    status: z.string().optional(),
    result: z.object({ status: z.string() }).passthrough().optional(),
  })
  .passthrough();

const GROK_STEERING: AcpSessionSteering = {
  takes: () => true,
  async send(agent, message) {
    const result = await agent.request(
      "_x.ai/interject",
      {
        sessionId: agent.sessionId,
        text: steerText(message.prompt),
        content: message.prompt,
      },
      grokInterjectResultSchema,
    );
    const status = result.result?.status ?? result.status;
    return status === "queued" ? "injected" : "refused";
  },
};

export const GROK_ACP_DIALECT: AcpDialect = {
  id: "grok",
  toolIdentity: grokToolIdentity,
  classifyToolCall: grokClassifyToolCall,
  maintenance: GROK_ACP_MAINTENANCE,
  modelSupportFromSessionModels: grokModelSupportFromSessionModels,
  nativeQuestion: GROK_NATIVE_QUESTION,
  steering: () => GROK_STEERING,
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
  if (dialect.id === "omp") {
    const text = agentMessage.trim();
    if (!OMP_COMPACTION_FAILURE_PATTERN.test(text)) {
      return { status: "completed" };
    }
    return OMP_COMPACTION_NOOP_PATTERN.test(text)
      ? { status: "skipped", detail: text }
      : { status: "failed", error: text };
  }
  const replyFailure = dialect.classifyReplyFailure?.(
    { text: agentMessage, standalone: true },
    0,
  );
  if (replyFailure !== undefined) {
    return { status: "failed", error: replyFailure.detail };
  }
  return { status: "completed" };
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
  modelCatalogUpdateTimeoutMs: 10_000,
};

const FX_STEER_MAX_BYTES = 64 * 1024;
const FX_TURN_ENDED_CODE = -32600;
const fxSteeringCapabilitySchema = z.object({
  fx: z.object({ steering: z.literal(true) }).passthrough(),
});
const fxSteerResultSchema = z
  .object({
    _meta: z
      .object({
        fx: z
          .object({ steering: z.string().optional() })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const FX_STEERING: AcpSessionSteering = {
  takes: (prompt) =>
    prompt.every((block) => block.type === "text") &&
    Buffer.byteLength(steerText(prompt)) <= FX_STEER_MAX_BYTES,
  async send(agent, message) {
    const response = agent.request(
      "session/prompt",
      {
        sessionId: agent.sessionId,
        prompt: message.prompt,
        _meta: { fx: { steer: true } },
      },
      fxSteerResultSchema,
    );
    message.accept();
    try {
      const result = await response;
      return result._meta?.fx?.steering === "dropped"
        ? "promptRequired"
        : "injected";
    } catch (error) {
      return error instanceof AcpAgentResponseError &&
        error.code === FX_TURN_ENDED_CODE
        ? "promptRequired"
        : "refused";
    }
  },
};

export const FX_ACP_DIALECT: AcpDialect = {
  id: "fx",
  steering: (capabilities) =>
    fxSteeringCapabilitySchema.safeParse(capabilities.meta).success
      ? FX_STEERING
      : undefined,
  systemPromptParams: (instructions, capabilities) =>
    capabilities.session.systemPrompt
      ? { systemPrompt: [{ type: "text", text: instructions }] }
      : undefined,
};

const antigravitySystemPromptAppendSchema = z.object({
  antigravity: z.object({
    systemPrompt: z.object({ append: z.literal(true) }),
  }),
});

const ANTIGRAVITY_QUOTA_MAX_CHARS = 300;
const ANTIGRAVITY_WARNING_PREFIX_PATTERN = /^\u26a0\ufe0f?\s+/u;
const ANTIGRAVITY_RESETS_LINE_PATTERN = /^resets?\s+in\b/i;
const ANTIGRAVITY_QUOTA_HEAD_PATTERN =
  /^individual quota reached(?:\s+for\s+[^\n]+?)?(?:[.,:;!(]|\s*[\-\u2013\u2014]|\s+resets?\s+in\b|$)/i;
const ANTIGRAVITY_QUOTA_BARE_PATTERN =
  /^individual quota reached(?:\s+for\s+[^\n]+?)?[.!]?$/i;
const ANTIGRAVITY_RESETS_IN_PATTERN =
  /\bresets?\s+in\s+((?:\d+(?:\.\d+)?\s*(?:d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:utes?|s)?)?|s(?:ec(?:onds?|s)?)?)(?=\d|[\s,.;:!?)]|$)[\s,]*)+)/i;
const DURATION_TOKEN_PATTERN =
  /(\d+(?:\.\d+)?)\s*(d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:utes?|s)?)?|s(?:ec(?:onds?|s)?)?)/gi;

function durationUnitMs(unit: string): number {
  switch (unit[0]?.toLowerCase()) {
    case "d":
      return 86_400_000;
    case "h":
      return 3_600_000;
    case "m":
      return 60_000;
    case "s":
      return 1_000;
    default:
      return 0;
  }
}

function parseAntigravityResetAtMs(text: string, nowMs: number): number | null {
  const match = ANTIGRAVITY_RESETS_IN_PATTERN.exec(text);
  const clause = match?.[1];
  if (clause === undefined) {
    return null;
  }
  let totalMs = 0;
  for (const token of clause.matchAll(DURATION_TOKEN_PATTERN)) {
    const amount = Number(token[1]);
    const unit = token[2];
    if (!Number.isFinite(amount) || unit === undefined) {
      continue;
    }
    totalMs += amount * durationUnitMs(unit);
  }
  return Number.isFinite(totalMs) && totalMs > 0
    ? Math.round(nowMs + totalMs)
    : null;
}

function extractAntigravityQuotaNotice(
  reply: AcpTurnReply,
): string | undefined {
  const trimmed = reply.text.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return undefined;
  }
  const lastLine = lines[lines.length - 1] ?? "";
  if (ANTIGRAVITY_WARNING_PREFIX_PATTERN.test(lastLine)) {
    const notice = lastLine.replace(ANTIGRAVITY_WARNING_PREFIX_PATTERN, "");
    return notice.length <= ANTIGRAVITY_QUOTA_MAX_CHARS ? notice : undefined;
  }
  if (lines.length >= 2 && ANTIGRAVITY_RESETS_LINE_PATTERN.test(lastLine)) {
    const prevLine = lines[lines.length - 2] ?? "";
    if (ANTIGRAVITY_WARNING_PREFIX_PATTERN.test(prevLine)) {
      const notice = `${prevLine.replace(ANTIGRAVITY_WARNING_PREFIX_PATTERN, "")}\n${lastLine}`;
      return notice.length <= ANTIGRAVITY_QUOTA_MAX_CHARS ? notice : undefined;
    }
  }
  if (
    !reply.standalone ||
    trimmed.length > ANTIGRAVITY_QUOTA_MAX_CHARS ||
    trimmed.startsWith(">") ||
    trimmed.includes("```") ||
    /\r?\n\s*\r?\n/.test(trimmed) ||
    lines.length > 2 ||
    (lines.length === 2 && !ANTIGRAVITY_RESETS_LINE_PATTERN.test(lastLine))
  ) {
    return undefined;
  }
  return trimmed;
}

function classifyAntigravityReplyFailure(
  reply: AcpTurnReply,
  nowMs: number,
): AcpTurnReplyClassification | undefined {
  const notice = extractAntigravityQuotaNotice(reply);
  if (notice === undefined || !ANTIGRAVITY_QUOTA_HEAD_PATTERN.test(notice)) {
    return undefined;
  }
  const resetsAtMs = parseAntigravityResetAtMs(notice, nowMs);
  if (resetsAtMs === null && !ANTIGRAVITY_QUOTA_BARE_PATTERN.test(notice)) {
    return undefined;
  }
  return {
    message: "Individual quota reached",
    detail: notice,
    errorInfo: {
      category: "rate-limit",
      providerCode: "individual_quota_reached",
      httpStatusCode: null,
    },
    rateLimits: {
      providerId: "antigravity",
      status: "blocked",
      kind: "subscription-window",
      windows: [
        {
          providerKey: "individual_quota",
          label: "Individual quota",
          status: "blocked",
          resetsAtMs,
        },
      ],
      reachedReason: "rate_limit_reached",
      overageStatus: null,
      overageReason: null,
    },
  };
}

export const ANTIGRAVITY_ACP_DIALECT: AcpDialect = {
  id: "antigravity",
  deferBridgeTools: true,
  systemPromptParams: (instructions, capabilities) =>
    antigravitySystemPromptAppendSchema.safeParse(capabilities.meta).success
      ? { _meta: { antigravity: { systemPrompt: { append: instructions } } } }
      : undefined,
  classifyReplyFailure: classifyAntigravityReplyFailure,
};

const BUILT_IN_DIALECTS: readonly AcpDialect[] = [
  GENERIC_ACP_DIALECT,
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
