import { z } from "zod";

export const CODEX_MCP_ELICITATION_KIND = "provider-codex/mcp-elicitation";

export const CODEX_COMPUTER_USE_SERVER_NAME = "cua_repl";

export const TOOL_APPROVAL_MAX_PARAMS = 50;
export const TOOL_APPROVAL_MAX_TEXT_LENGTH = 2000;
export const TOOL_APPROVAL_PARAMS_BYTE_BUDGET = 32 * 1024;

export function truncateCodePoints(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  let truncated = "";
  for (const codePoint of text) {
    if (truncated.length + codePoint.length > maxLength - 1) break;
    truncated += codePoint;
  }
  return `${truncated.trimEnd()}…`;
}

export const scopeSchema = z.enum(["session", "always"]);
const uniqueScopes = (scopes: string[]) =>
  new Set(scopes).size === scopes.length;
export const scopesSchema = z
  .array(scopeSchema)
  .min(1)
  .max(2)
  .refine(uniqueScopes, {
    message: "Computer Use permission scopes must be unique",
  });
export const toolApprovalScopesSchema = z
  .array(scopeSchema)
  .max(2)
  .refine(uniqueScopes, { message: "Tool approval scopes must be unique" });
const common = {
  serverName: z.string().min(1),
  message: z.string().trim().min(1),
};

export const codexComputerUsePermissionSchema = z.strictObject({
  ...common,
  kind: z.literal("computer_use"),
  app: z.strictObject({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1),
    iconDataUrl: z
      .string()
      .max(200_000)
      .regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/)
      .nullable(),
  }),
  scopes: scopesSchema,
  warning: z.string().trim().min(1).nullable(),
  riskLevel: z.enum(["low", "high"]),
});
export type CodexComputerUsePermission = z.infer<
  typeof codexComputerUsePermissionSchema
>;

export const codexMcpToolApprovalSchema = z.strictObject({
  ...common,
  kind: z.literal("tool_approval"),
  toolName: z.string().trim().min(1).nullable(),
  toolDescription: z.string().trim().min(1).nullable(),
  params: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        label: z.string().min(1),
        value: z.string(),
      }),
    )
    .max(TOOL_APPROVAL_MAX_PARAMS),
  omittedParamCount: z.number().int().min(0),
  scopes: toolApprovalScopesSchema,
});
export type CodexMcpToolApproval = z.infer<typeof codexMcpToolApprovalSchema>;

export const codexMcpPermissionSchema = z.discriminatedUnion("kind", [
  codexComputerUsePermissionSchema,
  codexMcpToolApprovalSchema,
]);
export type CodexMcpPermission = z.infer<typeof codexMcpPermissionSchema>;

export const codexMcpPermissionResponseSchema = z.union([
  z.strictObject({ action: z.literal("accept"), persist: scopeSchema }),
  z.strictObject({ action: z.literal("accept") }),
  z.strictObject({ action: z.literal("decline") }),
  z.strictObject({ action: z.literal("cancel") }),
]);
export type CodexMcpPermissionResponse = z.infer<
  typeof codexMcpPermissionResponseSchema
>;
