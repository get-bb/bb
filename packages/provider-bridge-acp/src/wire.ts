import { z } from "zod";
import { isJsonObject } from "./session/decode.js";

const acpTextContentBlockSchema = z
  .object({
    type: z.literal("text"),
    text: z.string(),
  })
  .passthrough();

const acpOtherContentBlockSchema = z
  .object({
    type: z.string(),
  })
  .passthrough();

const acpContentBlockSchema = z.union([
  acpTextContentBlockSchema,
  acpOtherContentBlockSchema,
]);
export type AcpContentBlock = z.infer<typeof acpContentBlockSchema>;

export function extractAcpContentText(
  content: AcpContentBlock | undefined,
): string | undefined {
  if (!content) {
    return undefined;
  }
  const parsed = acpTextContentBlockSchema.safeParse(content);
  return parsed.success ? parsed.data.text : undefined;
}

export const ACP_TOOL_KINDS = [
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
] as const;
export const acpToolKindSchema = z.enum(ACP_TOOL_KINDS);
export type AcpToolKind = z.infer<typeof acpToolKindSchema>;
const ACP_TOOL_KIND_SET: ReadonlySet<string> = new Set(ACP_TOOL_KINDS);

export const ACP_TOOL_CALL_STATUSES = [
  "pending",
  "in_progress",
  "completed",
  "failed",
  "cancelled",
] as const;
const acpToolCallStatusSchema = z.enum(ACP_TOOL_CALL_STATUSES);
export type AcpToolCallStatus = z.infer<typeof acpToolCallStatusSchema>;
const ACP_TOOL_CALL_STATUS_SET: ReadonlySet<string> = new Set(
  ACP_TOOL_CALL_STATUSES,
);

const acpToolCallContentSchema = z.union([
  z
    .object({
      type: z.literal("content"),
      content: acpContentBlockSchema,
    })
    .passthrough(),
  z
    .object({
      type: z.literal("diff"),
      path: z.string(),
      oldText: z.string().nullable().optional(),
      newText: z.string(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("terminal"),
      terminalId: z.string(),
    })
    .passthrough(),
]);
export type AcpToolCallContent = z.infer<typeof acpToolCallContentSchema>;

const acpToolCallContentListSchema = z.array(z.unknown()).transform((entries) =>
  entries.flatMap((entry) => {
    const parsed = acpToolCallContentSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  }),
);

const acpToolCallLocationSchema = z
  .object({
    path: z.string(),
    line: z.number().optional().nullable(),
  })
  .passthrough();

function acpNullAsAbsent<Schema extends z.ZodType>(schema: Schema) {
  return schema
    .nullable()
    .transform((value) => value ?? undefined)
    .optional();
}

const acpOptionalString = acpNullAsAbsent(z.string());

const acpToolCallFieldsSchema = z.object({
  toolCallId: z.string(),
  title: acpOptionalString,
  name: acpOptionalString,
  kind: acpToolKindSchema.optional(),
  rawKind: z.string().optional(),
  status: acpToolCallStatusSchema.optional(),
  content: acpNullAsAbsent(acpToolCallContentListSchema),
  locations: acpNullAsAbsent(z.array(acpToolCallLocationSchema)),
  rawInput: z.unknown().optional(),
  rawOutput: z.unknown().optional(),
});

function openAcpToolCallEnums(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return value;
  }
  const fields = value as Record<string, unknown>;
  const { kind, status, ...rest } = fields;
  const next: Record<string, unknown> = rest;
  if (typeof kind === "string") {
    if (ACP_TOOL_KIND_SET.has(kind)) {
      next["kind"] = kind;
    } else {
      next["kind"] = "other";
      next["rawKind"] = kind;
    }
  } else if (kind !== undefined && kind !== null) {
    next["kind"] = kind;
  }
  if (typeof status === "string") {
    next["status"] = ACP_TOOL_CALL_STATUS_SET.has(status) ? status : "pending";
  } else if (status !== undefined && status !== null) {
    next["status"] = status;
  }
  return next;
}

export const acpAgentMessageChunkUpdateSchema = z
  .object({
    sessionUpdate: z.literal("agent_message_chunk"),
    content: acpContentBlockSchema,
    messageId: z.string().min(1).optional(),
  })
  .passthrough();

export const acpAgentThoughtChunkUpdateSchema = z
  .object({
    sessionUpdate: z.literal("agent_thought_chunk"),
    content: acpContentBlockSchema,
    messageId: z.string().min(1).optional(),
  })
  .passthrough();

export const OPENCODE_CHILD_SESSION_META_KEY = "opencode/child-session";

export function isProjectedChildSessionUpdate(update: unknown): boolean {
  if (!isJsonObject(update)) return false;
  const meta = update["_meta"];
  return (
    isJsonObject(meta) && isJsonObject(meta[OPENCODE_CHILD_SESSION_META_KEY])
  );
}

export const acpToolCallUpdateEventSchema = z.preprocess(
  openAcpToolCallEnums,
  acpToolCallFieldsSchema
    .extend({
      sessionUpdate: z.enum(["tool_call", "tool_call_update"]),
    })
    .passthrough(),
);
export type AcpToolCallUpdateEvent = z.infer<
  typeof acpToolCallUpdateEventSchema
>;

const acpPlanEntryStatusSchema = z.enum([
  "pending",
  "in_progress",
  "completed",
]);

export const acpPlanUpdateSchema = z
  .object({
    sessionUpdate: z.literal("plan"),
    entries: z.array(
      z
        .object({
          content: z.string(),
          status: acpPlanEntryStatusSchema.optional(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export const acpUsageUpdateSchema = z
  .object({
    sessionUpdate: z.literal("usage_update"),
    used: z.number().int().nonnegative(),
    size: z.number().int().nonnegative(),
  })
  .passthrough();
export type AcpUsageUpdate = z.infer<typeof acpUsageUpdateSchema>;

export const acpCompactionUpdateSchema = z
  .object({
    sessionUpdate: z.literal("compaction_update"),
    compactionId: z.string().min(1),
    status: z.string(),
    error: z.string().nullable().optional(),
  })
  .passthrough();
export type AcpCompactionUpdate = z.infer<typeof acpCompactionUpdateSchema>;

const EXTENSION_COMPACTION_SUFFIX = "/compaction";

const acpExtensionCompactionSchema = z.object({
  status: z.enum([
    "started",
    "in_progress",
    "completed",
    "failed",
    "cancelled",
  ]),
  compactionId: z.string().min(1).optional(),
  messageId: z.string().min(1).optional(),
  error: z.union([z.string(), z.object({ message: z.string() })]).nullish(),
});

export interface AcpExtensionCompaction {
  extension: string;
  compactionId: string | undefined;
  status: "in_progress" | "completed" | "failed" | "cancelled";
  error: string | undefined;
}

function readExtensionCompaction(
  extension: string,
  value: unknown,
): AcpExtensionCompaction | undefined {
  const parsed = acpExtensionCompactionSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const { status, compactionId, messageId, error } = parsed.data;
  return {
    extension,
    compactionId: compactionId ?? messageId,
    status: status === "started" ? "in_progress" : status,
    error: typeof error === "string" ? error || undefined : error?.message,
  };
}

export function readAcpMetaCompaction(
  update: AcpSessionUpdate,
): AcpExtensionCompaction | undefined {
  if (update.sessionUpdate !== "session_info_update") return undefined;
  const meta = update["_meta"];
  if (!isJsonObject(meta)) return undefined;
  for (const [key, value] of Object.entries(meta)) {
    if (!key.endsWith(EXTENSION_COMPACTION_SUFFIX)) continue;
    const compaction = readExtensionCompaction(key, value);
    if (compaction !== undefined) return compaction;
  }
  return undefined;
}

const acpExtensionNotificationParamsSchema = z
  .object({ sessionId: z.string().min(1) })
  .passthrough();

export function readAcpExtensionCompactionNotification(
  method: string,
  params: unknown,
): { sessionId: string; compaction: AcpExtensionCompaction } | undefined {
  if (
    !method.startsWith("_") ||
    !method.endsWith(EXTENSION_COMPACTION_SUFFIX)
  ) {
    return undefined;
  }
  const parsed = acpExtensionNotificationParamsSchema.safeParse(params);
  if (!parsed.success) return undefined;
  const compaction = readExtensionCompaction(method.slice(1), parsed.data);
  return compaction === undefined
    ? undefined
    : { sessionId: parsed.data.sessionId, compaction };
}

const acpOtherSessionUpdateSchema = z
  .object({
    sessionUpdate: z.string(),
  })
  .passthrough();

export const acpSessionUpdateSchema = z.union([
  acpAgentMessageChunkUpdateSchema,
  acpAgentThoughtChunkUpdateSchema,
  acpToolCallUpdateEventSchema,
  acpPlanUpdateSchema,
  acpUsageUpdateSchema,
  acpOtherSessionUpdateSchema,
]);
export type AcpSessionUpdate = z.infer<typeof acpSessionUpdateSchema>;

export const opencodeChildSessionStatusSchema = z.enum([
  "created",
  "running",
  "completed",
  "failed",
  "interrupted",
]);
export type OpenCodeChildSessionStatus = z.infer<
  typeof opencodeChildSessionStatusSchema
>;

export const opencodeChildSessionUpdateSchema = z
  .object({
    rootSessionId: z.string().min(1),
    childSessionId: z.string().min(1),
    parentSessionId: z.string().optional(),
    depth: z.number().int().optional(),
    title: z.string().optional(),
    type: z.enum(["update", "status"]),
    status: opencodeChildSessionStatusSchema.optional(),
    error: z
      .object({
        message: z.string(),
      })
      .passthrough()
      .optional(),
    update: acpSessionUpdateSchema.optional(),
  })
  .passthrough();
export type OpenCodeChildSessionUpdate = z.infer<
  typeof opencodeChildSessionUpdateSchema
>;

export const acpSessionNotificationParamsSchema = z
  .object({
    sessionId: z.string(),
    update: acpSessionUpdateSchema,
  })
  .passthrough();

const acpConfigOptionSelectOptionSchema = z
  .object({
    value: z.string(),
    name: acpOptionalString,
  })
  .passthrough();

const acpConfigOptionSchema = z
  .object({
    id: z.string(),
    name: acpOptionalString,
    category: acpOptionalString,
    type: z.string(),
    currentValue: acpOptionalString,
    options: z.array(acpConfigOptionSelectOptionSchema).optional(),
  })
  .passthrough();
export type AcpConfigOption = z.infer<typeof acpConfigOptionSchema>;

const acpSessionModelSchema = z
  .object({
    modelId: z.string(),
    name: acpOptionalString,
    description: acpOptionalString,
  })
  .passthrough();

const acpSessionModelsSchema = z
  .object({
    currentModelId: acpOptionalString,
    availableModels: z.array(acpSessionModelSchema).optional(),
  })
  .passthrough();
export type AcpSessionModels = z.infer<typeof acpSessionModelsSchema>;

const acpLooseConfigOptionSchema = z
  .object({
    id: z.string().optional(),
    name: z.unknown().optional(),
    category: acpOptionalString,
    type: z.unknown().optional(),
    currentValue: z.unknown().optional(),
    options: z.unknown().optional(),
  })
  .passthrough();

const acpConfigOptionSelectGroupSchema = z
  .object({
    group: z.string(),
    options: z.array(z.unknown()),
  })
  .passthrough();

function flattenAcpConfigOptionGroups(option: unknown): unknown {
  if (typeof option !== "object" || option === null) {
    return option;
  }
  const { options } = option as { options?: unknown };
  if (!Array.isArray(options)) {
    return option;
  }
  return {
    ...option,
    options: options.flatMap((entry) => {
      const group = acpConfigOptionSelectGroupSchema.safeParse(entry);
      return group.success ? group.data.options : [entry];
    }),
  };
}

function parseAcpConfigOptions(
  options: unknown[] | null | undefined,
  ctx: z.RefinementCtx,
): AcpConfigOption[] | undefined {
  if (options == null) {
    return undefined;
  }
  const parsedOptions: AcpConfigOption[] = [];
  for (const rawOption of options) {
    const option = flattenAcpConfigOptionGroups(rawOption);
    const loose = acpLooseConfigOptionSchema.safeParse(option);
    if (!loose.success) {
      continue;
    }
    const isModelOption =
      loose.data.category === "model" || loose.data.id === "model";
    if (isModelOption) {
      const strict = acpConfigOptionSchema.safeParse(option);
      if (strict.success) {
        parsedOptions.push(strict.data);
        continue;
      }
      ctx.addIssue({
        code: "custom",
        message: `Invalid ACP model config option: ${strict.error.message}`,
      });
      continue;
    }
    if (loose.data.id === undefined) {
      continue;
    }
    parsedOptions.push({
      id: loose.data.id,
      ...(typeof loose.data.name === "string" ? { name: loose.data.name } : {}),
      ...(loose.data.category !== undefined
        ? { category: loose.data.category }
        : {}),
      type: typeof loose.data.type === "string" ? loose.data.type : "",
      ...(typeof loose.data.currentValue === "string"
        ? { currentValue: loose.data.currentValue }
        : {}),
      ...(Array.isArray(loose.data.options)
        ? {
            options: loose.data.options.flatMap((selectOption) => {
              const parsed =
                acpConfigOptionSelectOptionSchema.safeParse(selectOption);
              return parsed.success ? [parsed.data] : [];
            }),
          }
        : {}),
    });
  }
  return parsedOptions;
}

export const acpSessionNewResultSchema = z
  .object({
    sessionId: z.string(),
    models: acpSessionModelsSchema.optional(),
    configOptions: z
      .array(z.unknown())
      .nullable()
      .optional()
      .transform((options, ctx) => parseAcpConfigOptions(options, ctx)),
  })
  .passthrough();

export const acpConfigStateResultSchema = z
  .object({
    models: acpSessionModelsSchema.optional(),
    configOptions: z
      .array(z.unknown())
      .nullable()
      .optional()
      .transform((options, ctx) => parseAcpConfigOptions(options, ctx)),
  })
  .passthrough();
export type AcpConfigStateResult = z.infer<typeof acpConfigStateResultSchema>;

export const acpSessionForkResultSchema = acpConfigStateResultSchema.extend({
  sessionId: z.string(),
});

export const acpStopReasonSchema = z.string();
export type AcpStopReason = z.infer<typeof acpStopReasonSchema>;

export const acpPromptResultSchema = z
  .object({
    stopReason: acpStopReasonSchema,
  })
  .passthrough();

const acpPermissionOptionKindSchema = z.enum([
  "allow_once",
  "allow_always",
  "reject_once",
  "reject_always",
]);
export type AcpPermissionOptionKind = z.infer<
  typeof acpPermissionOptionKindSchema
>;

const acpPermissionOptionSchema = z
  .object({
    optionId: z.string(),
    name: z.string(),
    kind: acpPermissionOptionKindSchema,
  })
  .passthrough();
export type AcpPermissionOption = z.infer<typeof acpPermissionOptionSchema>;

export const acpRequestPermissionParamsSchema = z
  .object({
    sessionId: z.string(),
    toolCall: z
      .preprocess(
        openAcpToolCallEnums,
        acpToolCallFieldsSchema.partial().passthrough(),
      )
      .optional(),
    options: z.array(acpPermissionOptionSchema).min(1),
  })
  .passthrough();

export const acpReadTextFileParamsSchema = z
  .object({
    sessionId: z.string(),
    path: z.string(),
    line: z.number().nullable().optional(),
    limit: z.number().nullable().optional(),
  })
  .passthrough();

export const acpWriteTextFileParamsSchema = z
  .object({
    sessionId: z.string(),
    path: z.string(),
    content: z.string(),
  })
  .passthrough();
