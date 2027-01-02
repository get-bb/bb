import { extractErrorMessage } from "@bb/core-ui";
import { BbHttpError } from "./http-error.js";

export const DEFAULT_BB_REQUEST_TIMEOUT_MS = 75_000;

export type FetchImplementation = typeof fetch;

export interface RequestTimeoutFetchOptions {
  timeoutMs: number;
  fetch?: FetchImplementation;
}

interface RequestTimeoutContext {
  requestSignal: AbortSignal;
  detach?: () => void;
  timeoutSignal: AbortSignal;
  timeoutMs: number;
}

type ResponseBodyReader<TBody> = () => Promise<TBody>;

interface ReadResponseBodyWithTimeoutMappingArgs<TBody> {
  context: RequestTimeoutContext;
  read: ResponseBodyReader<TBody>;
}

interface WrapRequestTimeoutResponseArgs {
  context: RequestTimeoutContext;
  response: Response;
}

interface WrapRequestTimeoutBodyArgs {
  context: RequestTimeoutContext;
  stream: ReadableStream<Uint8Array>;
}

export type SdkResponseLike = Pick<
  Response,
  "arrayBuffer" | "headers" | "json" | "ok" | "status" | "statusText" | "text"
>;

export type JsonBodyOf<TResponse> = TResponse extends {
  json(): Promise<infer TBody>;
}
  ? TBody
  : never;

const RESPONSE_BODY_READER_METHODS = new Set<PropertyKey>([
  "arrayBuffer",
  "blob",
  "bytes",
  "formData",
  "json",
  "text",
]);

const ERROR_EXTRACT_OPTS: { legacyKeys: readonly ["detail", "error"] } = {
  legacyKeys: ["detail", "error"],
};

function formatRequestTimeoutDuration(timeoutMs: number): string {
  const seconds = timeoutMs / 1000;
  if (!Number.isInteger(seconds)) {
    return `${timeoutMs} ms`;
  }
  return seconds === 1 ? "1 second" : `${seconds} seconds`;
}

export class BbRequestTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(
      `BB request timed out after ${formatRequestTimeoutDuration(timeoutMs)}.`,
    );
    this.name = "BbRequestTimeoutError";
  }
}

function createRequestTimeoutContext(
  timeoutMs: number,
  caller: AbortSignal | null | undefined,
): RequestTimeoutContext {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!caller) {
    return { requestSignal: timeoutSignal, timeoutSignal, timeoutMs };
  }

  const controller = new AbortController();
  const context: RequestTimeoutContext = {
    requestSignal: controller.signal,
    timeoutSignal,
    timeoutMs,
    detach() {
      caller.removeEventListener("abort", onCallerAbort);
      timeoutSignal.removeEventListener("abort", onTimeout);
      delete context.detach;
    },
  };
  function abort(signal: AbortSignal) {
    context.detach?.();
    controller.abort(signal.reason);
  }
  const onCallerAbort = () => abort(caller);
  const onTimeout = () => abort(timeoutSignal);
  if (caller.aborted) {
    onCallerAbort();
  } else {
    caller.addEventListener("abort", onCallerAbort, { once: true });
    timeoutSignal.addEventListener("abort", onTimeout, { once: true });
  }
  return context;
}

export function createRequestTimeoutFetch(
  options: RequestTimeoutFetchOptions,
): FetchImplementation {
  validateRequestTimeoutMs(options.timeoutMs);

  return async (input, init) => {
    const context = createRequestTimeoutContext(
      options.timeoutMs,
      init?.signal,
    );
    try {
      const response = await (options.fetch ?? fetch)(input, {
        ...init,
        signal: context.requestSignal,
      });
      if (response.body === null) context.detach?.();
      return wrapRequestTimeoutResponse({ context, response });
    } catch (error) {
      context.detach?.();
      if (isRequestTimeoutError(context, error)) {
        throw new BbRequestTimeoutError(options.timeoutMs);
      }
      throw error;
    }
  };
}

export async function readJsonResponse<TResponse extends SdkResponseLike>(
  response: Promise<TResponse>,
): Promise<JsonBodyOf<TResponse>> {
  const resolved = await resolveResponse(response);
  return resolved.json();
}

export async function resolveResponse<TResponse extends SdkResponseLike>(
  responsePromise: Promise<TResponse>,
): Promise<TResponse> {
  let response: TResponse;
  try {
    response = await responsePromise;
  } catch (error) {
    if (isTypeErrorWithCauseCode(error, "ECONNREFUSED")) {
      throw new Error(
        "Cannot connect to BB server. Ensure it is running and BB_SERVER_URL is correct.",
        { cause: error },
      );
    }
    throw error;
  }
  if (!response.ok) {
    const { body, code, message } = await readHttpErrorInfo(response);
    throw new BbHttpError({ body, code, message, status: response.status });
  }
  return response;
}

async function readResponseBodyWithTimeoutMapping<TBody>(
  args: ReadResponseBodyWithTimeoutMappingArgs<TBody>,
): Promise<TBody> {
  try {
    return await args.read();
  } catch (error) {
    if (isRequestTimeoutError(args.context, error)) {
      throw new BbRequestTimeoutError(args.context.timeoutMs);
    }
    throw error;
  } finally {
    args.context.detach?.();
  }
}

function wrapRequestTimeoutResponse(
  args: WrapRequestTimeoutResponseArgs,
): Response {
  const { context, response } = args;
  let body: ReadableStream<Uint8Array> | null | undefined;

  return new Proxy(response, {
    get(target, property) {
      if (RESPONSE_BODY_READER_METHODS.has(property)) {
        const read = Reflect.get(target, property, target);
        if (typeof read === "function") {
          return () => {
            if (target.bodyUsed || target.body?.locked) {
              return read.call(target);
            }
            return readResponseBodyWithTimeoutMapping({
              context,
              read: read.bind(target),
            });
          };
        }
      }

      switch (property) {
        case "body":
          if (target.body === null) {
            return null;
          }
          body ??= wrapRequestTimeoutBody({
            context,
            stream: target.body,
          });
          return body;
        case "clone":
          return () =>
            wrapRequestTimeoutResponse({
              context,
              response: target.clone(),
            });
        default: {
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
      }
    },
  });
}

function wrapRequestTimeoutBody(
  args: WrapRequestTimeoutBodyArgs,
): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let cancelled = false;
  const getReader = () => {
    reader ??= args.stream.getReader();
    return reader;
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await getReader().read();
        if (cancelled) return;
        if (result.done) {
          args.context.detach?.();
          controller.close();
          return;
        }
        controller.enqueue(result.value);
      } catch (error) {
        if (reader && !cancelled) args.context.detach?.();
        if (isRequestTimeoutError(args.context, error)) {
          controller.error(new BbRequestTimeoutError(args.context.timeoutMs));
          return;
        }
        controller.error(error);
      }
    },
    async cancel(reason) {
      cancelled = true;
      const current = getReader();
      try {
        await current.cancel(reason);
      } finally {
        args.context.detach?.();
      }
    },
  });
}

function isRequestTimeoutError(
  context: RequestTimeoutContext,
  error: unknown,
): boolean {
  if (context.timeoutSignal.aborted && error === context.timeoutSignal.reason) {
    return true;
  }

  return (
    context.timeoutSignal.aborted &&
    context.requestSignal.reason === context.timeoutSignal.reason &&
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

function validateRequestTimeoutMs(timeoutMs: number): void {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new RangeError(
      "BB request timeout must be a non-negative finite number.",
    );
  }
}

function isTypeErrorWithCauseCode(
  error: unknown,
  expectedCode: string,
): boolean {
  if (!(error instanceof TypeError)) {
    return false;
  }
  const { cause } = error;
  if (!cause || typeof cause !== "object") {
    return false;
  }
  return "code" in cause && cause.code === expectedCode;
}

interface HttpErrorInfo {
  body: unknown;
  code: string | null;
  message: string;
}

function readHttpErrorCode(parsed: unknown): string | null {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  if ("code" in parsed && typeof parsed.code === "string") return parsed.code;
  if ("ok" in parsed && parsed.ok === false && "error" in parsed) {
    const error = parsed.error;
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string"
    )
      return error.code;
  }
  return null;
}

async function readHttpErrorInfo(
  response: SdkResponseLike,
): Promise<HttpErrorInfo> {
  let rawBody: string;
  try {
    rawBody = await response.text();
  } catch (error) {
    if (error instanceof BbRequestTimeoutError) {
      throw error;
    }
    rawBody = "";
  }
  const normalized = rawBody.replace(/\s+/g, " ").trim();
  if (normalized.length === 0) {
    return { body: null, code: null, message: response.statusText };
  }

  const contentType = response.headers.get("content-type");
  const shouldParseJson =
    (contentType?.includes("application/json") ?? false) ||
    normalized.startsWith("{") ||
    normalized.startsWith("[");
  if (!shouldParseJson) {
    const message = normalized.startsWith("<")
      ? response.statusText || `Request failed with status ${response.status}`
      : normalized;
    return { body: null, code: null, message };
  }

  try {
    const parsed: unknown = JSON.parse(normalized);
    return {
      body: parsed,
      code: readHttpErrorCode(parsed),
      message: extractErrorMessage(parsed, ERROR_EXTRACT_OPTS) ?? normalized,
    };
  } catch {
    return { body: null, code: null, message: normalized };
  }
}
