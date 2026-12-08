import { providerRecoveryKindSchema } from "@bb/domain";
import { z } from "zod";

export const BRIDGE_JSON_RPC_ERRORS = {
  INVALID_PARAMS: -32602,
  METHOD_NOT_FOUND: -32601,
  BRIDGE_ERROR: -32000,
  NO_ACTIVE_TURN: -32001,
  SESSION_NOT_RESTORABLE: -32002,
  FORK_CHECKPOINT_UNSUPPORTED: -32003,
  MISSING_EXECUTABLE: -32004,
  PROVIDER_TIMEOUT: -32005,
} as const;

export type BridgeJsonRpcErrorCode =
  (typeof BRIDGE_JSON_RPC_ERRORS)[keyof typeof BRIDGE_JSON_RPC_ERRORS];

const BRIDGE_JSON_RPC_ERROR_CODES = new Set<number>(
  Object.values(BRIDGE_JSON_RPC_ERRORS),
);

export function isBridgeJsonRpcErrorCode(
  code: unknown,
): code is BridgeJsonRpcErrorCode {
  return typeof code === "number" && BRIDGE_JSON_RPC_ERROR_CODES.has(code);
}

export const providerRecoveryHintSchema = z.object({
  kind: providerRecoveryKindSchema,
  message: z.string().min(1),
  retryable: z.boolean(),
});
export type ProviderRecoveryHint = z.infer<typeof providerRecoveryHintSchema>;

export const bridgeErrorDataSchema = z
  .object({ recovery: providerRecoveryHintSchema.optional() })
  .passthrough();
export type BridgeErrorData = z.infer<typeof bridgeErrorDataSchema>;
