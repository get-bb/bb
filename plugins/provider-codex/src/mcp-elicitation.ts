import { z } from "zod";
import {
  experimental_buildMcpElicitationResult as buildMcpElicitationResult,
  experimental_mcpElicitationResponseSchema as mcpElicitationResponseSchema,
  experimental_mcpElicitationSchema as mcpElicitationSchema,
  experimental_normalizeMcpElicitation as normalizeMcpElicitation,
  type McpElicitation,
  type McpFormContent,
} from "@get-bb/plugin-sdk/provider-bridge";
import {
  CODEX_COMPUTER_USE_SERVER_NAME,
  TOOL_APPROVAL_MAX_PARAMS,
  TOOL_APPROVAL_MAX_TEXT_LENGTH,
  TOOL_APPROVAL_PARAMS_BYTE_BUDGET,
  codexMcpPermissionResponseSchema,
  codexMcpPermissionSchema,
  scopeSchema,
  scopesSchema,
  toolApprovalScopesSchema,
  truncateCodePoints,
  type CodexMcpPermission,
  type CodexMcpToolApproval,
} from "./mcp-elicitation-permission.js";

export type CodexMcpElicitation = CodexMcpPermission | McpElicitation;

export function parseCodexMcpElicitation(value: unknown): CodexMcpElicitation {
  const permission = codexMcpPermissionSchema.safeParse(value);
  return permission.success
    ? permission.data
    : mcpElicitationSchema.parse(value);
}

const envelopeSchema = z.object({
  threadId: z.string().min(1),
  turnId: z.string().min(1).nullable(),
  serverName: z.string().min(1),
  message: z.string().trim().min(1),
  mode: z.string(),
  requestedSchema: z.unknown().optional(),
  url: z.unknown().optional(),
  elicitationId: z.unknown().optional(),
  _meta: z.unknown().optional(),
});
const computerUseMarkerSchema = z.object({
  connector_id: z.literal("computer-use"),
});
const toolApprovalMarkerSchema = z.object({
  codex_approval_kind: z.literal("mcp_tool_call"),
});
const optionalTextSchema = z
  .string()
  .nullish()
  .transform((value) => {
    const trimmed = value?.trim() ?? "";
    return trimmed === "" ? null : trimmed;
  });
const toolApprovalMetadataSchema = z.object({
  persist: z
    .array(z.string())
    .nullish()
    .transform((scopes) => [
      ...new Set(
        (scopes ?? []).filter((scope) => scopeSchema.safeParse(scope).success),
      ),
    ])
    .pipe(toolApprovalScopesSchema),
  tool_title: optionalTextSchema,
  tool_name: optionalTextSchema,
  tool_description: optionalTextSchema,
  tool_params: z.record(z.string(), z.unknown()).nullish(),
  tool_params_display: z
    .array(
      z.object({
        name: z.string().min(1),
        display_name: z.string().nullish(),
        value: z.unknown(),
      }),
    )
    .nullish(),
});
const computerUseMetadataSchema = z.object({
  codex_approval_kind: z.literal("mcp_tool_call"),
  codex_request_type: z.unknown().optional(),
  connector_id: z.literal("computer-use"),
  connector_name: z.literal("Computer Use"),
  persist: scopesSchema,
  riskLevel: z.enum(["low", "high"]),
  subtitle: z.string().trim().min(1).optional(),
  tool_name: z.string().min(1).optional(),
  tool_call_id: z.string().min(1).optional(),
  tool_params: z.strictObject({ app: z.string().trim().min(1) }),
  tool_params_display: z.tuple([
    z.strictObject({
      name: z.literal("app"),
      display_name: z.literal("App"),
      value: z.string().trim().min(1),
    }),
  ]),
});
const emptyFormSchema = z.strictObject({
  type: z.literal("object"),
  properties: z.strictObject({}),
});
const computerUseRequestSchema = z
  .object({
    message: z.string(),
    requestedSchema: emptyFormSchema,
    _meta: computerUseMetadataSchema,
  })
  .refine(({ message, _meta: metadata }) => {
    if (metadata.tool_name !== undefined) return true;
    const appName = metadata.tool_params_display[0].value;
    return (
      metadata.codex_request_type === undefined &&
      message === `Allow Codex to use ${appName}?`
    );
  });

function displayToolParamValue(value: unknown): string {
  const text =
    typeof value === "string"
      ? value
      : (JSON.stringify(value) ?? String(value));
  return truncateCodePoints(text, TOOL_APPROVAL_MAX_TEXT_LENGTH);
}

function normalizeToolApproval(
  base: { serverName: string; message: string },
  meta: unknown,
): CodexMcpToolApproval {
  const metadata = toolApprovalMetadataSchema.parse(meta);
  const allParams =
    metadata.tool_params_display?.map((param) => ({
      name: param.name,
      label: param.display_name?.trim() || param.name,
      value: displayToolParamValue(param.value),
    })) ??
    Object.entries(metadata.tool_params ?? {}).map(([name, value]) => ({
      name,
      label: name,
      value: displayToolParamValue(value),
    }));
  const encoder = new TextEncoder();
  const shownParams: CodexMcpToolApproval["params"] = [];
  let usedBytes = 0;
  for (const param of allParams.slice(0, TOOL_APPROVAL_MAX_PARAMS)) {
    usedBytes += encoder.encode(JSON.stringify(param)).length;
    if (usedBytes > TOOL_APPROVAL_PARAMS_BYTE_BUDGET) break;
    shownParams.push(param);
  }
  return {
    ...base,
    kind: "tool_approval",
    toolName: metadata.tool_title ?? metadata.tool_name,
    toolDescription:
      metadata.tool_description === null
        ? null
        : truncateCodePoints(
            metadata.tool_description,
            TOOL_APPROVAL_MAX_TEXT_LENGTH,
          ),
    params: shownParams,
    omittedParamCount: allParams.length - shownParams.length,
    scopes: metadata.persist,
  };
}

export function normalizeCodexMcpElicitation(input: unknown): {
  threadId: string;
  turnId: string | null;
  elicitation: CodexMcpElicitation;
} {
  const params = envelopeSchema.parse(input);
  const base = { serverName: params.serverName, message: params.message };
  const isComputerUse =
    params.serverName === CODEX_COMPUTER_USE_SERVER_NAME &&
    computerUseMarkerSchema.safeParse(params._meta).success;
  const isToolApproval =
    !isComputerUse &&
    params.mode === "form" &&
    toolApprovalMarkerSchema.safeParse(params._meta).success &&
    emptyFormSchema.safeParse(params.requestedSchema).success;
  const result = (elicitation: CodexMcpElicitation) => ({
    threadId: params.threadId,
    turnId: params.turnId,
    elicitation,
  });
  if (!isComputerUse && !isToolApproval) {
    return result(
      normalizeMcpElicitation({
        ...base,
        mode:
          params.mode === "openai/form" || params.mode === "openaiForm"
            ? "form"
            : params.mode,
        requestedSchema: params.requestedSchema,
        url: params.url,
        elicitationId: params.elicitationId,
      }),
    );
  }
  try {
    if (isToolApproval)
      return result(normalizeToolApproval(base, params._meta));
    if (params.mode !== "form")
      throw new Error("Computer Use requires its native form mode.");
    const { _meta: metadata } = computerUseRequestSchema.parse(params);
    return result({
      ...base,
      kind: "computer_use",
      app: {
        id: metadata.tool_params.app,
        name: metadata.tool_params_display[0].value,
        iconDataUrl: null,
      },
      scopes: metadata.persist,
      warning: metadata.subtitle ?? null,
      riskLevel: metadata.riskLevel,
    });
  } catch (error) {
    return result({
      ...base,
      kind: "unsupported",
      nativeMode: params.mode,
      reason:
        error instanceof z.ZodError
          ? isComputerUse
            ? "The app permission details are incomplete or unsupported."
            : "The tool approval details are incomplete or unsupported."
          : error instanceof Error
            ? error.message
            : "The requested elicitation cannot be represented.",
    });
  }
}

export const CODEX_MCP_ELICITATION_CANCEL_RESPONSE = {
  action: "cancel",
  content: null,
  _meta: null,
} as const satisfies CodexNativeMcpElicitationResponse;

export type CodexNativeMcpElicitationResponse =
  | {
      action: "accept";
      content: McpFormContent | null;
      _meta: { persist: "session" | "always" } | null;
    }
  | { action: "decline" | "cancel"; content: null; _meta: null };

export function buildCodexMcpElicitationResponse(
  elicitation: CodexMcpElicitation,
  value: unknown,
): CodexNativeMcpElicitationResponse {
  if (
    elicitation.kind !== "computer_use" &&
    elicitation.kind !== "tool_approval"
  ) {
    const response = buildMcpElicitationResult(
      elicitation,
      mcpElicitationResponseSchema.parse(value),
    );
    return response.action === "accept"
      ? { action: "accept", content: response.content, _meta: null }
      : { action: response.action, content: null, _meta: null };
  }
  const response = codexMcpPermissionResponseSchema.parse(value);
  if (response.action !== "accept")
    return { action: response.action, content: null, _meta: null };
  if (elicitation.kind === "computer_use") {
    if (!("persist" in response))
      throw new Error(
        "Computer Use permission requires an offered persistence scope.",
      );
    if (!elicitation.scopes.includes(response.persist))
      throw new Error(
        `Computer Use permission did not offer the requested scope: ${response.persist}`,
      );
    return {
      action: "accept",
      content: {},
      _meta: { persist: response.persist },
    };
  }
  if ("persist" in response && !elicitation.scopes.includes(response.persist))
    throw new Error(
      `Tool approval did not offer the requested scope: ${response.persist}`,
    );
  return {
    action: "accept",
    content: {},
    _meta: "persist" in response ? { persist: response.persist } : null,
  };
}
