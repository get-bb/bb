import {
  ProtocolError,
  ProtocolErrorCode,
  isSpecType,
} from "@modelcontextprotocol/client";
import type {
  InputRequest,
  JSONRPCRequest,
  Result,
} from "@modelcontextprotocol/client";
import { z } from "zod";

export type RelayMethod = "sampling/createMessage" | "roots/list";
export type RelayCapability = "sampling" | "roots";
export type RelayRequest = Exclude<
  InputRequest,
  { method: "elicitation/create" }
>;

export interface RelayCaller {
  era: "modern" | "legacy" | "direct";
  sampling: boolean;
  roots: boolean;
  send?: (request: RelayRequest, signal: AbortSignal) => Promise<unknown>;
}

export class MissingCapabilityError extends Error {
  constructor(
    readonly capability: RelayCapability,
    connectionName: string,
  ) {
    super(
      `${connectionName} needs the client's ${capability} capability, which this client did not declare. bb passes ${capability} through only to a client that declared it.`,
    );
    this.name = "MissingCapabilityError";
  }
}

const resultSchema = z.looseObject({});

export function relayMethod(method: string): RelayMethod | null {
  return method === "sampling/createMessage" || method === "roots/list"
    ? method
    : null;
}

export function capabilityOf(method: RelayMethod): RelayCapability {
  return method === "sampling/createMessage" ? "sampling" : "roots";
}

export function refused(method: string): ProtocolError {
  return new ProtocolError(
    ProtocolErrorCode.MethodNotFound,
    `Method not found: ${method}`,
  );
}

export function relayedCapabilities(caller: RelayCaller): {
  sampling: boolean;
  roots: boolean;
} {
  const reachable =
    caller.era === "modern" ||
    (caller.era === "legacy" && caller.send !== undefined);
  return {
    sampling: reachable && caller.sampling,
    roots: reachable && caller.roots,
  };
}

export function relayRequestOf(method: string, params: unknown): RelayRequest {
  const relayed = relayMethod(method);
  if (relayed === null) throw refused(method);
  if (relayed === "roots/list") {
    const read = z.looseObject({}).optional().safeParse(params);
    if (!read.success) throw unreadable();
    return read.data === undefined
      ? { method: relayed }
      : { method: relayed, params: read.data };
  }
  if (!isSpecType.CreateMessageRequestParams(params)) throw unreadable();
  return { method: relayed, params };
}

export function relayResult(response: unknown): Result {
  const read = resultSchema.safeParse(response);
  if (!read.success) {
    throw new ProtocolError(
      ProtocolErrorCode.InternalError,
      "the client's answer could not be read",
    );
  }
  return read.data;
}

export function noAnswer(): ProtocolError {
  return new ProtocolError(
    ProtocolErrorCode.InternalError,
    "the client did not answer",
  );
}

export function failedForMissing(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    "isError" in result &&
    result.isError === true
  );
}

export async function relayToScope(
  request: JSONRPCRequest,
  signal: AbortSignal,
  scope: () => {
    relay?: (
      method: string,
      params: unknown,
      withdrawn?: AbortSignal,
    ) => Promise<unknown>;
  },
): Promise<Result> {
  if (relayMethod(request.method) === null) throw refused(request.method);
  const { relay } = scope();
  if (relay === undefined) throw refused(request.method);
  return relayResult(await relay(request.method, request.params, signal));
}

function unreadable(): ProtocolError {
  return new ProtocolError(
    ProtocolErrorCode.InvalidParams,
    "a server sent a request bb cannot read",
  );
}
