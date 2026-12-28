import type {
  SystemExecutionOptionsQuery,
  SystemExecutionOptionsResponse,
} from "@bb/server-contract";
import type { BbSdkTransport } from "../transport.js";

export interface CreateSdkAreaArgs {
  transport: BbSdkTransport;
}

type SignalRequestOptions = { init: { signal: AbortSignal } };

export function signalRequestArgs(
  signal: AbortSignal | undefined,
): [] | [SignalRequestOptions] {
  return signal === undefined ? [] : [{ init: { signal } }];
}

export function decimalQueryValue(value: number | string): string;
export function decimalQueryValue(
  value: number | string | undefined,
): string | undefined;
export function decimalQueryValue(
  value: number | string | undefined,
): string | undefined {
  return value === undefined ? undefined : String(value);
}

export function booleanQueryValue(
  value: boolean | "true" | "false",
): "true" | "false";
export function booleanQueryValue(
  value: boolean | "true" | "false" | undefined,
): "true" | "false" | undefined;
export function booleanQueryValue(
  value: boolean | "true" | "false" | undefined,
): "true" | "false" | undefined {
  if (typeof value !== "boolean") {
    return value;
  }
  return value ? "true" : "false";
}

export async function readExecutionOptions(
  transport: BbSdkTransport,
  input: Omit<SystemExecutionOptionsQuery, "preferCached"> & {
    preferCached?: boolean;
    signal?: AbortSignal;
  },
): Promise<SystemExecutionOptionsResponse> {
  return transport.readJson(
    transport.api.v1.system["execution-options"].$get(
      {
        query: {
          environmentId: input.environmentId,
          hostId: input.hostId,
          projectId: input.projectId,
          providerId: input.providerId,
          selectedModel: input.selectedModel,
          threadId: input.threadId,
          modelScope: input.modelScope,
          preferCached:
            input.preferCached === undefined
              ? undefined
              : input.preferCached
                ? "true"
                : "false",
        },
      },
      ...signalRequestArgs(input.signal),
    ),
  );
}
