/**
 * Do Code's own: a small client for the server's operations under `/api/v1`. Every call
 * carries the session cookie and speaks JSON; a refusal becomes an `ApiError` with the
 * server's own message (`{ error, code }`) and status.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { ACCOUNT_API_PREFIX } from "../../doCode";
import { resolvePrimaryEnvironmentHttpUrl } from "../../environments/primary";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  constructor(message: string, status: number, code: string | null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export type ApiQuery = Readonly<Record<string, string | number | boolean | null | undefined>>;

/** The address of an operation's HTTP door: `apiUrl("/workspaces")` is `/api/v1/workspaces`. */
export function apiUrl(path: string, query?: ApiQuery): string {
  const search: Record<string, string> = {};
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null) search[key] = String(value);
  }
  return resolvePrimaryEnvironmentHttpUrl(`/api/v1${path}`, search);
}

export const accountUrl = (path: string) =>
  resolvePrimaryEnvironmentHttpUrl(`${ACCOUNT_API_PREFIX}${path}`);

function readError(body: unknown): { message: string | null; code: string | null } {
  if (typeof body !== "object" || body === null) return { message: null, code: null };
  const { error, message, code } = body as { error?: unknown; message?: unknown; code?: unknown };
  const text = typeof error === "string" ? error : typeof message === "string" ? message : null;
  return {
    message: text !== null && text.trim().length > 0 ? text : null,
    code: typeof code === "string" ? code : null,
  };
}

async function request<T>(
  method: string,
  url: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      credentials: "include",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new ApiError("Could not reach the server. Check your connection and retry.", 0, null);
  }
  const text = await response.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    const { message, code } = readError(parsed);
    throw new ApiError(
      message ?? `The server refused the request (${response.status}).`,
      response.status,
      code,
    );
  }
  return parsed as T;
}

type CallOptions = { readonly query?: ApiQuery; readonly signal?: AbortSignal };

/** `api.get("/workspaces")`, `api.post("/workspaces", { name })`: paths are under `/api/v1`. */
export const api = {
  get: <T>(path: string, options?: CallOptions) =>
    request<T>("GET", apiUrl(path, options?.query), undefined, options?.signal),
  post: <T>(path: string, body: unknown = {}, options?: CallOptions) =>
    request<T>("POST", apiUrl(path, options?.query), body, options?.signal),
  put: <T>(path: string, body: unknown = {}, options?: CallOptions) =>
    request<T>("PUT", apiUrl(path, options?.query), body, options?.signal),
  patch: <T>(path: string, body: unknown = {}, options?: CallOptions) =>
    request<T>("PATCH", apiUrl(path, options?.query), body, options?.signal),
  delete: <T>(path: string, options?: CallOptions & { readonly body?: unknown }) =>
    request<T>("DELETE", apiUrl(path, options?.query), options?.body, options?.signal),
};

/** Better Auth's routes under `/api/account` (sign-out, update-user), with the same errors. */
export const account = {
  get: <T>(path: string) => request<T>("GET", accountUrl(path), undefined),
  post: <T>(path: string, body: unknown = {}) => request<T>("POST", accountUrl(path), body),
};

export const errorMessage = (cause: unknown): string =>
  cause instanceof Error && cause.message.length > 0 ? cause.message : "Something went wrong.";

export interface ApiQueryState<T> {
  /** The last answer; kept while a reload runs so the page does not blink. */
  readonly data: T | undefined;
  readonly error: ApiError | null;
  readonly loading: boolean;
  /** Asks again; resolves once the answer (or the refusal) is in. */
  readonly reload: () => Promise<void>;
  /** Puts an answer in place without asking, e.g. the summary a write returned. */
  readonly setData: (next: T) => void;
}

/**
 * Reads on mount and whenever `key` changes; `null` asks nothing (a page waiting for a
 * workspace to be chosen). An answer to an earlier key is dropped. `keepAcrossKeys` keeps the
 * last answer showing while a new key's is read (the reader then tells whether it still fits).
 */
export function useApiQuery<T>(
  key: string | null,
  read: (signal: AbortSignal) => Promise<T>,
  options: { readonly keepAcrossKeys?: boolean } = {},
): ApiQueryState<T> {
  const keepAcrossKeys = options.keepAcrossKeys === true;
  const [state, setState] = useState<{ data: T | undefined; error: ApiError | null; loading: boolean }>(
    { data: undefined, error: null, loading: key !== null },
  );
  const readRef = useRef(read);
  // Kept current after each render, before any effect below asks.
  useLayoutEffect(() => {
    readRef.current = read;
  });
  const runRef = useRef(0);

  const run = useCallback(async (reset: boolean) => {
    const id = ++runRef.current;
    if (key === null) {
      setState({ data: undefined, error: null, loading: false });
      return;
    }
    const controller = new AbortController();
    setState((previous) => ({
      data: reset ? undefined : previous.data,
      error: null,
      loading: true,
    }));
    try {
      const data = await readRef.current(controller.signal);
      if (runRef.current === id) setState({ data, error: null, loading: false });
    } catch (cause) {
      if (runRef.current !== id) return;
      const error =
        cause instanceof ApiError ? cause : new ApiError(errorMessage(cause), 0, null);
      setState((previous) => ({ data: previous.data, error, loading: false }));
    }
    // `key` names what is read; the reader itself is taken from the ref.
  }, [key]);

  useEffect(() => {
    void run(!keepAcrossKeys);
    return () => {
      runRef.current += 1;
    };
  }, [run, keepAcrossKeys]);

  const reload = useCallback(() => run(false), [run]);
  const setData = useCallback(
    (next: T) => setState({ data: next, error: null, loading: false }),
    [],
  );
  return { ...state, reload, setData };
}
