import {
  PLUGIN_INTERACTION_MAX_TITLE_LENGTH,
  experimental_unansweredInteractionWarning,
  type ThreadDelta,
  type UnansweredInteractionCause,
} from "@get-bb/plugin-sdk/provider-bridge";
import { stripVTControlCharacters } from "node:util";
import type { z } from "zod";
import {
  PI_EXTENSION_STATUS_KIND,
  PI_EXTENSION_STATUS_MAX_ENTRIES,
  PI_EXTENSION_STATUS_MAX_TEXT_LENGTH,
  PI_EXTENSION_UI_KIND,
  piExtensionStatusRequestSchema,
  piExtensionUiPayloadDataSchema,
  piExtensionUiRequestSchema,
  piExtensionUiResolutionSchema,
  resolveExtensionUiResponseFields,
  type InteractionUiRequest,
  type PiExtensionStatusState,
  type PiExtensionUiRequest,
  type PiExtensionUiResponseFields,
  type RuntimeInteractionUiResponse,
} from "../extension-ui-contract.js";

export const EXTENSION_STATUS_FLUSH_INTERVAL_MS = 3_000;

const FIRE_AND_FORGET_METHODS = new Set([
  "notify",
  "setWidget",
  "setTitle",
  "set_editor_text",
]);

interface PendingExtensionUiRequest {
  scope: object;
  threadId: string;
  request: PiExtensionUiRequest;
  expiry: ReturnType<typeof setTimeout> | null;
  respond: (
    requestId: string | number,
    fields: PiExtensionUiResponseFields,
  ) => void;
}

interface ScopeExtensionStatuses {
  threadId: string;
  statuses: Map<string, string>;
  sent: string | null;
  sentAt: number;
  flushTimer: ReturnType<typeof setTimeout> | null;
}

export interface ExtensionUiCoordinatorOptions {
  sendInteractionRequest: (request: InteractionUiRequest) => void;
  sendThreadDeltas: (threadId: string, deltas: ThreadDelta[]) => void;
  sendRequestCancelled: (interactionId: string) => void;
}

export interface HandleExtensionUiRequestArgs {
  scope: object;
  request: Record<string, unknown>;
  threadId: string;
  providerThreadId: string;
  respond: (
    requestId: string | number,
    fields: PiExtensionUiResponseFields,
  ) => void;
}

export interface ExtensionUiCoordinator {
  handle(args: HandleExtensionUiRequestArgs): void;
  handleRuntimeResponse(response: RuntimeInteractionUiResponse): boolean;
  closeScope(scope: object): void;
}

function rawMethod(request: Record<string, unknown>): unknown {
  return request.method;
}

function rawId(request: Record<string, unknown>): string | number | null {
  const id = request.id;
  return typeof id === "string" || typeof id === "number" ? id : null;
}

function cardTitle(title: string): string {
  const trimmed = title.trim();
  if (trimmed.length <= PLUGIN_INTERACTION_MAX_TITLE_LENGTH) {
    return trimmed;
  }
  let shortened = "";
  for (const codePoint of trimmed) {
    if (
      shortened.length + codePoint.length >
      PLUGIN_INTERACTION_MAX_TITLE_LENGTH - 1
    ) {
      break;
    }
    shortened += codePoint;
  }
  return `${shortened.trimEnd()}…`;
}

function statusText(raw: string | undefined): string {
  if (raw === undefined) return "";
  const text = stripVTControlCharacters(raw)
    .replaceAll(/\p{Cc}/gu, " ")
    .replaceAll(/ +/g, " ")
    .trim();
  const codePoints = Array.from(text);
  if (codePoints.length <= PI_EXTENSION_STATUS_MAX_TEXT_LENGTH) return text;
  return `${codePoints
    .slice(0, PI_EXTENSION_STATUS_MAX_TEXT_LENGTH - 1)
    .join("")
    .trimEnd()}…`;
}

function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue === undefined) return "the dialog request is invalid";
  const path = issue.path.join(".");
  return path === "" ? issue.message : `${path}: ${issue.message}`;
}

export function createExtensionUiCoordinator(
  options: ExtensionUiCoordinatorOptions,
): ExtensionUiCoordinator {
  const pending = new Map<string, PendingExtensionUiRequest>();
  const scopeStatuses = new Map<object, ScopeExtensionStatuses>();
  let nextRequestId = 0;

  function flushStatuses(entry: ScopeExtensionStatuses): void {
    entry.flushTimer = null;
    const state: PiExtensionStatusState = {
      statuses: [...entry.statuses]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, text]) => ({ key, text })),
    };
    const serialized = JSON.stringify(state);
    if (serialized === entry.sent) return;
    entry.sent = serialized;
    entry.sentAt = Date.now();
    options.sendThreadDeltas(entry.threadId, [
      {
        kind: "extension.state",
        extensionKind: PI_EXTENSION_STATUS_KIND,
        payload: state,
      },
    ]);
  }

  function setStatus(
    scope: object,
    threadId: string,
    request: Record<string, unknown>,
  ): void {
    const parsed = piExtensionStatusRequestSchema.safeParse(request);
    if (!parsed.success) return;
    let entry = scopeStatuses.get(scope);
    if (entry === undefined) {
      entry = {
        threadId,
        statuses: new Map(),
        sent: null,
        sentAt: Number.NEGATIVE_INFINITY,
        flushTimer: null,
      };
      scopeStatuses.set(scope, entry);
    }
    const key = parsed.data.statusKey;
    const text = statusText(parsed.data.statusText);
    if (text === "") {
      entry.statuses.delete(key);
    } else if (
      entry.statuses.has(key) ||
      entry.statuses.size < PI_EXTENSION_STATUS_MAX_ENTRIES
    ) {
      entry.statuses.set(key, text);
    }
    if (entry.flushTimer !== null) return;
    const flushing = entry;
    flushing.flushTimer = setTimeout(
      () => flushStatuses(flushing),
      Math.max(
        0,
        flushing.sentAt + EXTENSION_STATUS_FLUSH_INTERVAL_MS - Date.now(),
      ),
    );
  }

  function cancelWithoutUser(args: {
    threadId: string;
    requestId: string | number;
    respond: PendingExtensionUiRequest["respond"];
    cause: UnansweredInteractionCause;
  }): void {
    options.sendThreadDeltas(args.threadId, [
      experimental_unansweredInteractionWarning({
        cause: args.cause,
        answer: { kind: "value", value: "cancelled" },
      }),
    ]);
    args.respond(args.requestId, { cancelled: true });
  }

  const take = (interactionId: string): PendingExtensionUiRequest | null => {
    const entry = pending.get(interactionId);
    if (!entry) {
      return null;
    }
    pending.delete(interactionId);
    if (entry.expiry !== null) {
      clearTimeout(entry.expiry);
    }
    return entry;
  };

  const withdraw = (
    interactionId: string,
  ): PendingExtensionUiRequest | null => {
    const entry = take(interactionId);
    if (entry) {
      options.sendRequestCancelled(interactionId);
    }
    return entry;
  };

  return {
    handle(args) {
      const method = String(rawMethod(args.request));
      if (method === "setStatus") {
        setStatus(args.scope, args.threadId, args.request);
        return;
      }
      if (FIRE_AND_FORGET_METHODS.has(method)) {
        return;
      }
      const parsed = piExtensionUiRequestSchema.safeParse(args.request);
      if (!parsed.success) {
        const id = rawId(args.request);
        if (id !== null) {
          cancelWithoutUser({
            threadId: args.threadId,
            requestId: id,
            respond: args.respond,
            cause: {
              kind: "unshowable-request",
              detail: firstIssue(parsed.error),
            },
          });
        }
        return;
      }
      const request: PiExtensionUiRequest = parsed.data;
      const title = cardTitle(request.title);
      const data = piExtensionUiPayloadDataSchema.parse({
        requestId: String(request.id),
        ...(title === request.title.trim() ? {} : { fullTitle: request.title }),
        method: request.method,
        ...(request.options ? { options: request.options } : {}),
        ...(request.message !== undefined ? { message: request.message } : {}),
        ...(request.placeholder !== undefined
          ? { placeholder: request.placeholder }
          : {}),
        ...(request.prefill !== undefined ? { prefill: request.prefill } : {}),
      });
      nextRequestId += 1;
      const interactionId = `pi-ui-${nextRequestId}`;
      pending.set(interactionId, {
        scope: args.scope,
        threadId: args.threadId,
        request,
        expiry:
          request.timeout === undefined
            ? null
            : setTimeout(() => withdraw(interactionId), request.timeout),
        respond: args.respond,
      });
      try {
        options.sendInteractionRequest({
          jsonrpc: "2.0",
          id: interactionId,
          method: "interaction/request",
          params: {
            providerThreadId: args.providerThreadId,
            threadId: args.threadId,
            turnId: null,
            payload: {
              kind: PI_EXTENSION_UI_KIND,
              title,
              data,
            },
          },
        });
      } catch (error) {
        take(interactionId);
        cancelWithoutUser({
          threadId: args.threadId,
          requestId: request.id,
          respond: args.respond,
          cause: {
            kind: "runtime-error",
            message: error instanceof Error ? error.message : String(error),
          },
        });
      }
    },

    handleRuntimeResponse(response) {
      const entry = take(String(response.id));
      if (!entry) {
        return false;
      }
      const unanswered = {
        threadId: entry.threadId,
        requestId: entry.request.id,
        respond: entry.respond,
      };
      if (response.error !== undefined) {
        cancelWithoutUser({
          ...unanswered,
          cause: {
            kind: "runtime-error",
            message: response.error.message ?? "the interaction failed",
          },
        });
        return true;
      }
      const parsed = piExtensionUiResolutionSchema.safeParse(response.result);
      if (!parsed.success) {
        cancelWithoutUser({
          ...unanswered,
          cause: { kind: "unreadable-resolution" },
        });
        return true;
      }
      const fields = resolveExtensionUiResponseFields(
        entry.request,
        parsed.data,
      );
      if ("unmappable" in fields) {
        cancelWithoutUser({
          ...unanswered,
          cause: { kind: "unmappable-answer", detail: fields.unmappable },
        });
        return true;
      }
      entry.respond(entry.request.id, fields);
      return true;
    },

    closeScope(scope) {
      const statuses = scopeStatuses.get(scope);
      if (statuses !== undefined) {
        scopeStatuses.delete(scope);
        if (statuses.flushTimer !== null) {
          clearTimeout(statuses.flushTimer);
          flushStatuses(statuses);
        }
      }
      for (const [interactionId, entry] of [...pending]) {
        if (entry.scope !== scope) {
          continue;
        }
        withdraw(interactionId);
        entry.respond(entry.request.id, { cancelled: true });
      }
    },
  };
}
