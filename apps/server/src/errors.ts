import { ProjectAttachmentError } from "@bb/domain";
import type { ErrorHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ThreadEventScopeKind, ThreadEventType } from "@bb/domain";
import { localizeServerMessage, resolveServerLocale } from "./i18n/index.js";
import type { ServerLocale } from "./i18n/index.js";
import type { ServerLogger } from "./types.js";

interface ApiErrorBody {
  code: string;
  message: string;
  details?: unknown;
  retryable?: boolean;
}

interface ApiErrorOptions {
  details?: unknown;
  retryable?: boolean;
}

interface TurnStartGuardFailureDetails {
  eventType: ThreadEventType;
  scopeKind: ThreadEventScopeKind;
  threadId: string;
  turnId: string;
}

export class ApiError extends HTTPException {
  readonly body: ApiErrorBody;

  constructor(
    status: ConstructorParameters<typeof HTTPException>[0],
    code: string,
    message: string,
    options?: boolean | ApiErrorOptions,
  ) {
    super(status, { message });
    const resolvedOptions = normalizeApiErrorOptions(options);
    this.body = { code, message };
    if (resolvedOptions.details !== undefined) {
      this.body.details = resolvedOptions.details;
    }
    if (resolvedOptions.retryable !== undefined) {
      this.body.retryable = resolvedOptions.retryable;
    }
  }

  toResponse(locale: ServerLocale = "en"): Response {
    const body = {
      ...this.body,
      message: localizeServerMessage(this.body.message, locale),
    };
    return new Response(JSON.stringify(body), {
      status: this.status,
      headers: {
        "content-type": "application/json",
      },
    });
  }
}

export class HostConnectionLostApiError extends ApiError {
  constructor() {
    super(502, "host_unavailable", "Host is not connected", false);
  }
}

function normalizeApiErrorOptions(
  options: boolean | ApiErrorOptions | undefined,
): ApiErrorOptions {
  if (typeof options === "boolean") {
    return { retryable: options };
  }
  return options ?? {};
}

export class TurnStartGuardError extends ApiError {
  readonly details: TurnStartGuardFailureDetails;

  constructor(details: TurnStartGuardFailureDetails) {
    super(
      409,
      "invalid_request",
      `Cannot append ${details.eventType} for turn ${details.turnId} before turn/started is stored`,
    );
    this.name = "TurnStartGuardError";
    this.details = details;
  }
}

interface FailedRequest {
  method: string;
  path: string;
}

export function createServerErrorHandler(logger: ServerLogger): ErrorHandler {
  return (error, context) =>
    errorToResponse(
      error,
      logger,
      {
        method: context.req.method,
        path: context.req.path,
      },
      resolveServerLocale({
        acceptLanguage: context.req.header("accept-language"),
      }),
    );
}

function errorToResponse(
  error: unknown,
  logger: ServerLogger,
  request: FailedRequest,
  locale: ServerLocale,
): Response {
  if (error instanceof ProjectAttachmentError) {
    return new ApiError(400, "invalid_request", error.message).toResponse(
      locale,
    );
  }
  if (error instanceof TurnStartGuardError) {
    logger.warn(
      { err: error, ...error.details },
      "Rejected turn-scoped server event before turn/started",
    );
    return error.toResponse(locale);
  }
  if (error instanceof HTTPException && error.status >= 500) {
    logger.error(
      {
        err: error,
        ...request,
        status: error.status,
        ...(error instanceof ApiError ? { body: error.body } : {}),
      },
      "Server error response",
    );
  }
  if (error instanceof ApiError) {
    return error.toResponse(locale);
  }
  if (error instanceof HTTPException) {
    return new Response(
      JSON.stringify({
        code: "internal_error",
        message: localizeServerMessage(error.message, locale),
      }),
      {
        status: error.status,
        headers: {
          "content-type": "application/json",
        },
      },
    );
  }
  logger.error({ err: error, ...request }, "Unhandled server error");
  return new Response(
    JSON.stringify({
      code: "internal_error",
      message: localizeServerMessage("Internal server error", locale),
    }),
    {
      status: 500,
      headers: {
        "content-type": "application/json",
      },
    },
  );
}
