import { experimental_BbHttpError as BbHttpError } from "@get-bb/plugin-sdk";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ApiError } from "../../errors.js";

export function toApiError(error: unknown): unknown {
  if (!(error instanceof BbHttpError)) return error;
  const body: unknown = Object(error.body);
  const { details, message, retryable } = body as Record<string, unknown>;
  return new ApiError(
    error.status as ContentfulStatusCode,
    error.code ?? "internal_error",
    typeof message === "string" ? message : error.message,
    {
      details,
      retryable:
        typeof retryable === "boolean" ? retryable : error.status === 504,
    },
  );
}

export function toHttpError(error: unknown): unknown {
  if (!(error instanceof ApiError)) return error;
  const { code, message } = error.body;
  return new BbHttpError({
    status: error.status,
    code,
    message,
    body: error.body,
  });
}
