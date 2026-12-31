import { getEventListeners } from "node:events";
import { afterEach, describe, it, expect, vi } from "vitest";
import {
  createRequestTimeoutFetch,
  readJsonResponse,
  resolveResponse,
} from "../src/response.js";
import { BbHttpError } from "../src/http-error.js";

const REQUEST_TIMEOUT_ERROR_NAME = "BbRequestTimeoutError";
const REQUEST_TIMEOUT_VALIDATION_MESSAGE =
  "BB request timeout must be a non-negative finite number.";

function requestTimeoutMessage(duration: string): string {
  return `BB request timed out after ${duration}.`;
}

const IMMEDIATE_TIMEOUT_MS = 0;
const IMMEDIATE_TIMEOUT_MESSAGE = requestTimeoutMessage("0 seconds");

afterEach(() => {
  vi.restoreAllMocks();
});

function mockPendingFetchUntilAbort(): void {
  vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
    return new Promise<Response>((_resolve, reject) => {
      if (init?.signal?.aborted) {
        reject(init.signal.reason);
        return;
      }
      init?.signal?.addEventListener(
        "abort",
        () => {
          reject(init.signal?.reason);
        },
        { once: true },
      );
    });
  });
}

interface StalledResponseArgs {
  responseInit?: ResponseInit;
  signal: AbortSignal | null | undefined;
}

function createStalledResponse(args: StalledResponseArgs): Response {
  const body = new ReadableStream({
    start(controller) {
      if (args.signal?.aborted) {
        controller.error(args.signal.reason);
        return;
      }
      args.signal?.addEventListener(
        "abort",
        () => {
          controller.error(
            args.signal?.reason ??
              new DOMException("The operation was aborted.", "AbortError"),
          );
        },
        { once: true },
      );
    },
  });
  return new Response(body, args.responseInit);
}

function createErroredResponse(error: Error): Response {
  const body = new ReadableStream({
    start(controller) {
      controller.error(error);
    },
  });
  return new Response(body);
}

interface CancelableResponseArgs {
  onCancel: (reason: Error) => void;
}

function createCancelableResponse(args: CancelableResponseArgs): Response {
  const body = new ReadableStream<Uint8Array>({
    cancel(reason) {
      args.onCancel(reason);
    },
  });
  return new Response(body);
}

function getBytesReader(response: Response): () => Promise<Uint8Array> {
  const read = Reflect.get(response, "bytes");
  if (typeof read !== "function") {
    throw new Error("Expected Response.bytes to be available");
  }
  return () => read();
}

function readJson<TBody>(response: Response): Promise<TBody> {
  return readJsonResponse(Promise.resolve(response));
}

describe("readJsonResponse()", () => {
  it("throws BbHttpError carrying status and server code for non-ok response", async () => {
    const response = new Response(
      JSON.stringify({
        code: "thread_not_found",
        message: "Thread thread-1 not found",
        error: "Thread thread-1 not found",
      }),
      {
        status: 404,
        statusText: "Not Found",
        headers: { "Content-Type": "application/json" },
      },
    );

    const error = await readJson(response).then(
      () => {
        throw new Error("Expected readJsonResponse to reject");
      },
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(BbHttpError);
    if (!(error instanceof BbHttpError)) {
      throw new Error("Expected a BbHttpError");
    }
    expect(error.message).toBe("HTTP 404: Thread thread-1 not found");
    expect(error.status).toBe(404);
    expect(error.code).toBe("thread_not_found");
  });

  it("reports a null code when the error body has none", async () => {
    const response = new Response("plain failure", {
      status: 502,
      statusText: "Bad Gateway",
    });

    await expect(readJson(response)).rejects.toMatchObject({
      code: null,
      message: "HTTP 502: plain failure",
      name: "BbHttpError",
      status: 502,
    });
  });

  it("falls back to legacy detail field when canonical message is absent", async () => {
    const response = new Response('{"detail":"Thread not found"}', {
      status: 404,
      statusText: "Not Found",
      headers: { "Content-Type": "application/json" },
    });

    await expect(readJson(response)).rejects.toThrow(
      "HTTP 404: Thread not found",
    );
  });

  it("carries the parsed JSON error body for structured consumers", async () => {
    const response = new Response(
      JSON.stringify({
        code: "environment_not_ready",
        message: "Environment is not ready",
        details: { reason: "provisioning" },
      }),
      {
        status: 409,
        statusText: "Conflict",
        headers: { "Content-Type": "application/json" },
      },
    );

    await expect(readJson(response)).rejects.toMatchObject({
      body: {
        code: "environment_not_ready",
        message: "Environment is not ready",
        details: { reason: "provisioning" },
      },
      code: "environment_not_ready",
      name: "BbHttpError",
    });
  });

  it("falls back to statusText for HTML error bodies", async () => {
    const response = new Response(
      "<!doctype html><html><body>Sign in required</body></html>",
      {
        status: 502,
        statusText: "Bad Gateway",
        headers: { "Content-Type": "text/html" },
      },
    );

    await expect(readJson(response)).rejects.toMatchObject({
      body: null,
      message: "HTTP 502: Bad Gateway",
      name: "BbHttpError",
      status: 502,
    });
  });

  it("throws connection error with helpful message for ECONNREFUSED", async () => {
    const connError = new TypeError("fetch failed", {
      cause: { code: "ECONNREFUSED" },
    });

    await expect(readJsonResponse(Promise.reject(connError))).rejects.toThrow(
      "Cannot connect to BB server. Ensure it is running and BB_SERVER_URL is correct.",
    );
  });

  it("rethrows non-TypeError connection errors", async () => {
    const error = new RangeError("something wrong");

    await expect(readJsonResponse(Promise.reject(error))).rejects.toThrow(
      "something wrong",
    );
    await expect(
      readJsonResponse(Promise.reject(error)),
    ).rejects.toBeInstanceOf(RangeError);
  });
});

describe("createRequestTimeoutFetch()", () => {
  it("detaches completed requests from a reused caller signal", async () => {
    const caller = new AbortController();
    const request = createRequestTimeoutFetch({ timeoutMs: 75_000 });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    for (let i = 0; i < 16; i++) {
      const response = await request("data:,ok", { signal: caller.signal });
      expect(await response.text()).toBe("ok");
    }
    expect(getEventListeners(caller.signal, "abort")).toHaveLength(0);
    caller.abort();
    const aborted = fetchSpy.mock.calls.filter(
      ([, init]) => init?.signal?.aborted,
    );
    expect(aborted).toHaveLength(0);
  });

  it("unlinks failed, bodyless, streamed and cancelled requests", async () => {
    const caller = new AbortController();
    const request = createRequestTimeoutFetch({ timeoutMs: 75_000 });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(createErroredResponse(new Error("read failed")))
      .mockResolvedValueOnce(new Response("ok"))
      .mockResolvedValueOnce(new Response("cancel"));
    const send = () =>
      request("http://server/api/v1/hosts", { signal: caller.signal });
    await expect(send()).rejects.toThrow("offline");
    expect((await send()).body).toBeNull();
    await expect((await send()).text()).rejects.toThrow("read failed");
    const reader = (await send()).body?.getReader();
    expect((await reader?.read())?.done).toBe(false);
    expect((await reader?.read())?.done).toBe(true);
    await (await send()).body?.cancel();

    caller.abort();
    for (const [, init] of fetchSpy.mock.calls) {
      expect(init?.signal?.aborted).toBe(false);
    }
  });

  it("keeps cancellation active for a pending clone when the other branch cancels", async () => {
    const caller = new AbortController();
    const request = createRequestTimeoutFetch({ timeoutMs: 75_000 });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) =>
      createStalledResponse({ signal: init?.signal }),
    );
    const response = await request("http://server/api/v1/hosts", {
      signal: caller.signal,
    });
    const clone = response.clone();
    const pending = clone.text();
    const body = response.body;
    await Promise.resolve();
    const cancel = body?.cancel();
    await expect(clone.text()).rejects.toThrow(TypeError);
    const reason = new Error("caller stopped");
    caller.abort(reason);
    await expect(pending).rejects.toThrow("caller stopped");
    await cancel;
  });

  it("rejects non-finite timeout values", () => {
    for (const timeoutMs of [Infinity, -Infinity, Number.NaN]) {
      expect(() => createRequestTimeoutFetch({ timeoutMs })).toThrow(
        REQUEST_TIMEOUT_VALIDATION_MESSAGE,
      );
    }
  });

  it("preserves response metadata through the wrapper", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      return Promise.resolve(
        new Response("ok", {
          headers: { "x-bb-test": "wrapped" },
          status: 202,
        }),
      );
    });

    const timeoutFetch = createRequestTimeoutFetch({ timeoutMs: 1_000 });
    const response = await timeoutFetch("http://server/api/v1/hosts");

    expect(response.status).toBe(202);
    expect(response.ok).toBe(true);
    expect(response.headers.get("x-bb-test")).toBe("wrapped");
  });

  it("returns successful responses that intentionally have no body", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      return Promise.resolve(new Response(null, { status: 204 }));
    });

    const timeoutFetch = createRequestTimeoutFetch({ timeoutMs: 1_000 });
    const response = await timeoutFetch("http://server/api/v1/threads/wait");

    expect(response.body).toBeNull();
    await expect(resolveResponse(Promise.resolve(response))).resolves.toBe(
      response,
    );
  });

  it("times out stalled response body reads", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      return Promise.resolve(createStalledResponse({ signal: init?.signal }));
    });

    const timeoutFetch = createRequestTimeoutFetch({
      timeoutMs: IMMEDIATE_TIMEOUT_MS,
    });
    const response = await timeoutFetch("http://server/api/v1/threads/output");
    await expect(response.text()).rejects.toThrow(IMMEDIATE_TIMEOUT_MESSAGE);
  });

  it("times out stalled standard body reader paths", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      return Promise.resolve(
        createStalledResponse({
          signal: init?.signal,
          responseInit: {
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
          },
        }),
      );
    });

    const timeoutFetch = createRequestTimeoutFetch({
      timeoutMs: IMMEDIATE_TIMEOUT_MS,
    });

    const arrayBufferResponse = await timeoutFetch(
      "http://server/api/v1/array-buffer",
    );
    await expect(arrayBufferResponse.arrayBuffer()).rejects.toThrow(
      IMMEDIATE_TIMEOUT_MESSAGE,
    );

    const blobResponse = await timeoutFetch("http://server/api/v1/blob");
    await expect(blobResponse.blob()).rejects.toThrow(
      IMMEDIATE_TIMEOUT_MESSAGE,
    );

    const formDataResponse = await timeoutFetch(
      "http://server/api/v1/form-data",
    );
    await expect(formDataResponse.formData()).rejects.toThrow(
      IMMEDIATE_TIMEOUT_MESSAGE,
    );

    const bytesResponse = await timeoutFetch("http://server/api/v1/bytes");
    await expect(getBytesReader(bytesResponse)()).rejects.toThrow(
      IMMEDIATE_TIMEOUT_MESSAGE,
    );
  });

  it("times out stalled HTTP error body reads", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      return Promise.resolve(
        createStalledResponse({
          signal: init?.signal,
          responseInit: {
            status: 500,
            statusText: "Internal Server Error",
          },
        }),
      );
    });

    const timeoutFetch = createRequestTimeoutFetch({
      timeoutMs: IMMEDIATE_TIMEOUT_MS,
    });
    await expect(
      readJsonResponse(timeoutFetch("http://server/api/v1/threads")),
    ).rejects.toThrow(IMMEDIATE_TIMEOUT_MESSAGE);
  });

  it("passes through non-timeout body read errors", async () => {
    const bodyError = new Error("body read failed");
    vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      return Promise.resolve(createErroredResponse(bodyError));
    });

    const timeoutFetch = createRequestTimeoutFetch({ timeoutMs: 1_000 });
    const response = await timeoutFetch("http://server/api/v1/hosts");

    await expect(response.text()).rejects.toBe(bodyError);
  });

  it("propagates upstream aborts while a request is pending", async () => {
    const upstreamController = new AbortController();
    const upstreamError = new Error("request stopped");
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            reject(init.signal?.reason);
          },
          { once: true },
        );
      });
    });

    const timeoutFetch = createRequestTimeoutFetch({ timeoutMs: 1_000 });
    const responsePromise = timeoutFetch("http://server/api/v1/hosts", {
      signal: upstreamController.signal,
    });
    upstreamController.abort(upstreamError);

    await expect(responsePromise).rejects.toBe(upstreamError);
  });

  it("maps timeout errors when timeout wins over an upstream signal", async () => {
    const upstreamController = new AbortController();
    mockPendingFetchUntilAbort();

    const timeoutFetch = createRequestTimeoutFetch({
      timeoutMs: IMMEDIATE_TIMEOUT_MS,
    });

    await expect(
      timeoutFetch("http://server/api/v1/hosts", {
        signal: upstreamController.signal,
      }),
    ).rejects.toMatchObject({
      message: IMMEDIATE_TIMEOUT_MESSAGE,
      name: REQUEST_TIMEOUT_ERROR_NAME,
    });
    expect(upstreamController.signal.aborted).toBe(false);
  });

  it("maps platform abort wrapper errors after timeout wins", async () => {
    const upstreamController = new AbortController();
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(new DOMException("The operation was aborted.", "AbortError"));
          return;
        }
        init?.signal?.addEventListener(
          "abort",
          () => {
            reject(
              new DOMException("The operation was aborted.", "AbortError"),
            );
          },
          { once: true },
        );
      });
    });

    const timeoutFetch = createRequestTimeoutFetch({
      timeoutMs: IMMEDIATE_TIMEOUT_MS,
    });

    await expect(
      timeoutFetch("http://server/api/v1/hosts", {
        signal: upstreamController.signal,
      }),
    ).rejects.toMatchObject({
      message: IMMEDIATE_TIMEOUT_MESSAGE,
      name: REQUEST_TIMEOUT_ERROR_NAME,
    });
  });

  it("propagates upstream aborts while response body is pending", async () => {
    const upstreamController = new AbortController();
    const upstreamError = new Error("body stopped");
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      return Promise.resolve(createStalledResponse({ signal: init?.signal }));
    });

    const timeoutFetch = createRequestTimeoutFetch({ timeoutMs: 60_000 });
    const response = await timeoutFetch("http://server/api/v1/hosts", {
      signal: upstreamController.signal,
    });
    const bodyPromise = response.text();
    upstreamController.abort(upstreamError);

    await expect(bodyPromise).rejects.toBe(upstreamError);
  });

  it("preserves JSON parse failures after successful body reads", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      return Promise.resolve(new Response("not json"));
    });

    const timeoutFetch = createRequestTimeoutFetch({ timeoutMs: 1_000 });

    await expect(
      readJsonResponse(timeoutFetch("http://server/api/v1/hosts")),
    ).rejects.toThrow(SyntaxError);
  });

  it("maps direct JSON body read timeouts", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      return Promise.resolve(createStalledResponse({ signal: init?.signal }));
    });

    const timeoutFetch = createRequestTimeoutFetch({
      timeoutMs: IMMEDIATE_TIMEOUT_MS,
    });
    const response = await timeoutFetch("http://server/api/v1/hosts");
    await expect(response.json()).rejects.toThrow(IMMEDIATE_TIMEOUT_MESSAGE);
  });

  it("maps raw body stream read timeouts", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      return Promise.resolve(createStalledResponse({ signal: init?.signal }));
    });

    const timeoutFetch = createRequestTimeoutFetch({
      timeoutMs: IMMEDIATE_TIMEOUT_MS,
    });
    const response = await timeoutFetch("http://server/api/v1/hosts");
    const body = response.body;
    if (body === null) {
      throw new Error("Expected response body");
    }
    const reader = body.getReader();

    await expect(reader.read()).rejects.toThrow(IMMEDIATE_TIMEOUT_MESSAGE);
  });

  it("propagates raw body stream cancellation reasons", async () => {
    const cancelReason = new Error("stop reading");
    let observedReason: Error | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      return Promise.resolve(
        createCancelableResponse({
          onCancel(reason) {
            observedReason = reason;
          },
        }),
      );
    });

    const timeoutFetch = createRequestTimeoutFetch({ timeoutMs: 1_000 });
    const response = await timeoutFetch("http://server/api/v1/hosts");
    const body = response.body;
    if (body === null) {
      throw new Error("Expected response body");
    }

    await body.cancel(cancelReason);

    expect(observedReason).toBe(cancelReason);
  });

  it("preserves timeout mapping for cloned responses", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      return Promise.resolve(createStalledResponse({ signal: init?.signal }));
    });

    const timeoutFetch = createRequestTimeoutFetch({
      timeoutMs: IMMEDIATE_TIMEOUT_MS,
    });
    const response = await timeoutFetch("http://server/api/v1/hosts");
    const cloned = response.clone();

    await expect(cloned.text()).rejects.toThrow(IMMEDIATE_TIMEOUT_MESSAGE);
  });

  it("propagates already-aborted upstream signals", async () => {
    const upstreamController = new AbortController();
    const upstreamError = new Error("already stopped");
    upstreamController.abort(upstreamError);
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      return Promise.reject(init?.signal?.reason);
    });

    const timeoutFetch = createRequestTimeoutFetch({ timeoutMs: 1_000 });

    await expect(
      timeoutFetch("http://server/api/v1/hosts", {
        signal: upstreamController.signal,
      }),
    ).rejects.toBe(upstreamError);
  });

  it("passes through non-timeout fetch errors", async () => {
    const fetchError = new Error("socket reset");
    vi.spyOn(globalThis, "fetch").mockRejectedValue(fetchError);

    const timeoutFetch = createRequestTimeoutFetch({ timeoutMs: 1_000 });

    await expect(timeoutFetch("http://server/api/v1/hosts")).rejects.toBe(
      fetchError,
    );
  });
});
