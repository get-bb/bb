/**
 * Agents' own: a small client for the backend's operations, written against their old REST
 * doors (`api.get("/users/me")`) and made as operations through the platform
 * (lib/agentsCalls.ts). A refusal becomes an `ApiError` with the backend's own message and
 * status; a backend that could not be reached, an `ApiError` with status 0.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { CallError } from "@bb-box/agents-client/page";

import { callDoor, type DoorQuery } from "../../lib/agentsCalls";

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

export type ApiQuery = DoorQuery;

async function request<T>(
  method: string,
  path: string,
  body: unknown,
  query: ApiQuery | undefined,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  try {
    return await callDoor<T>(method, path, {
      ...(query === undefined ? {} : { query }),
      ...(body === undefined ? {} : { body }),
    });
  } catch (cause) {
    if (cause instanceof CallError)
      throw new ApiError(cause.message, cause.status, cause.code ?? null);
    throw new ApiError(
      "Could not reach the server. Check your connection and retry.",
      0,
      null,
    );
  }
}

type CallOptions = { readonly query?: ApiQuery; readonly signal?: AbortSignal };

/** `api.get("/users/me")`, `api.post("/connectors", { name, url })`: an operation by its old door. */
export const api = {
  get: <T>(path: string, options?: CallOptions) =>
    request<T>("GET", path, undefined, options?.query, options?.signal),
  post: <T>(path: string, body: unknown = {}, options?: CallOptions) =>
    request<T>("POST", path, body, options?.query, options?.signal),
  put: <T>(path: string, body: unknown = {}, options?: CallOptions) =>
    request<T>("PUT", path, body, options?.query, options?.signal),
  patch: <T>(path: string, body: unknown = {}, options?: CallOptions) =>
    request<T>("PATCH", path, body, options?.query, options?.signal),
  delete: <T>(
    path: string,
    options?: CallOptions & { readonly body?: unknown },
  ) =>
    request<T>("DELETE", path, options?.body, options?.query, options?.signal),
};

export const errorMessage = (cause: unknown): string =>
  cause instanceof Error && cause.message.length > 0
    ? cause.message
    : "Something went wrong.";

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
  const [state, setState] = useState<{
    data: T | undefined;
    error: ApiError | null;
    loading: boolean;
  }>({ data: undefined, error: null, loading: key !== null });
  const readRef = useRef(read);
  // Kept current after each render, before any effect below asks.
  useLayoutEffect(() => {
    readRef.current = read;
  });
  const runRef = useRef(0);

  const run = useCallback(
    async (reset: boolean) => {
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
        if (runRef.current === id)
          setState({ data, error: null, loading: false });
      } catch (cause) {
        if (runRef.current !== id) return;
        const error =
          cause instanceof ApiError
            ? cause
            : new ApiError(errorMessage(cause), 0, null);
        setState((previous) => ({
          data: previous.data,
          error,
          loading: false,
        }));
      }
      // `key` names what is read; the reader itself is taken from the ref.
    },
    [key],
  );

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
