import { Client, isInputRequiredResult } from "@modelcontextprotocol/client";
import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createSecretBox } from "../secrets.js";
import type { Principal } from "../tokens.js";
import { Interactor } from "./interact.js";
import type { Caller, Operation } from "./interact.js";
import { createRequestStateCodec } from "./request-state.js";
import { NO_INPUT, Upstream } from "./upstream.js";
import type { UpstreamTarget } from "./upstream.js";

const PRINCIPAL: Principal = {
  tokenId: "alice",
  threadId: null,
  projectId: null,
  hostId: null,
};

function makeCaller(signal: AbortSignal, retry?: Caller["retry"]): Caller {
  return {
    principal: PRINCIPAL,
    era: "modern",
    elicitation: true,
    sampling: false,
    roots: false,
    extensions: {},
    signal,
    ...(retry === undefined ? {} : { retry }),
  };
}

function makeHarness() {
  const target: UpstreamTarget = {
    id: "mcpc_fake",
    slug: "fake",
    name: "fake server",
    url: "http://fake.test/mcp",
    headers: {},
    era: "auto",
  };
  const upstream = new Upstream(target, {
    clientInfo: { name: "test", version: "1.0.0" },
    declares: NO_INPUT,
    extensions: {},
    watchCatalog: false,
    requestTimeoutMs: 5_000,
    onCatalogChanged: () => undefined,
    onClosed: () => undefined,
    log: () => undefined,
  });
  const interactor = new Interactor<string>({
    method: "tools/call",
    codec: createRequestStateCodec(createSecretBox(randomBytes(32))),
    askUser: undefined,
    parkTtlMs: 5_000,
    requestTimeoutMs: 5_000,
    log: () => undefined,
  });
  const client = new Client({ name: "test", version: "1.0.0" });
  return { upstream, interactor, client };
}

function abortPromise(signal: AbortSignal): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    signal.addEventListener("abort", () => reject(new Error("aborted")), {
      once: true,
    });
  });
}

describe("Interactor parked elicitation abort handling", () => {
  it("aborts the upstream call when the retry caller signal aborts during a resumed call", async () => {
    const { upstream, interactor, client } = makeHarness();
    let upstreamSignal: AbortSignal | undefined;

    vi.spyOn(upstream, "call").mockImplementation(async (scope, run) => {
      return run(client);
    });

    const operation: Operation<string> = {
      params: { name: "ask" },
      run: async (_client, _retry, options) => {
        upstreamSignal = options.signal;
        if (!options.signal) throw new Error("missing signal");
        const scope = vi.mocked(upstream.call).mock.calls[0]?.[0];
        if (scope === undefined) throw new Error("missing scope");
        await scope.elicit({
          mode: "form",
          message: "Pick a colour",
          requestedSchema: { type: "object", properties: {} },
        });
        return abortPromise(options.signal);
      },
    };

    const initial = await interactor.run(
      upstream,
      operation,
      makeCaller(new AbortController().signal),
    );
    expect(isInputRequiredResult(initial)).toBe(true);
    if (!isInputRequiredResult(initial)) throw new Error("expected park");

    const retryAbort = new AbortController();
    const resumed = interactor.run(
      upstream,
      operation,
      makeCaller(retryAbort.signal, {
        requestState: initial.requestState ?? "",
        inputResponses: {
          question: { action: "accept", content: { color: "teal" } },
        },
      }),
    );

    await Promise.resolve();
    expect(upstreamSignal?.aborted).toBe(false);
    retryAbort.abort(new Error("client disconnected"));

    await expect(resumed).rejects.toThrow("aborted");
    expect(upstreamSignal?.aborted).toBe(true);
  });

  it("aborts immediately when the retry caller signal is already aborted before resuming", async () => {
    const { upstream, interactor, client } = makeHarness();
    let upstreamSignal: AbortSignal | undefined;
    let sawAbortedBeforeResume = false;

    vi.spyOn(upstream, "call").mockImplementation(async (_scope, run) => {
      return run(client);
    });

    const operation: Operation<string> = {
      params: { name: "ask" },
      run: async (_client, _retry, options) => {
        upstreamSignal = options.signal;
        if (!options.signal) throw new Error("missing signal");
        const scope = vi.mocked(upstream.call).mock.calls[0]?.[0];
        if (scope === undefined) throw new Error("missing scope");
        await scope.elicit({
          mode: "form",
          message: "Pick a colour",
          requestedSchema: { type: "object", properties: {} },
        });
        sawAbortedBeforeResume = options.signal.aborted;
        return abortPromise(options.signal);
      },
    };

    const initial = await interactor.run(
      upstream,
      operation,
      makeCaller(new AbortController().signal),
    );
    expect(isInputRequiredResult(initial)).toBe(true);
    if (!isInputRequiredResult(initial)) throw new Error("expected park");

    const retryAbort = new AbortController();
    retryAbort.abort(new Error("already aborted"));

    await expect(
      interactor.run(
        upstream,
        operation,
        makeCaller(retryAbort.signal, {
          requestState: initial.requestState ?? "",
          inputResponses: {
            question: { action: "accept", content: { color: "teal" } },
          },
        }),
      ),
    ).rejects.toThrow("aborted");

    expect(sawAbortedBeforeResume).toBe(true);
    expect(upstreamSignal?.aborted).toBe(true);
  });

  it("cleans up the retry abort listener when the resumed call re-parks for a second question", async () => {
    const { upstream, interactor, client } = makeHarness();
    let upstreamSignal: AbortSignal | undefined;

    vi.spyOn(upstream, "call").mockImplementation(async (_scope, run) => {
      return run(client);
    });

    const operation: Operation<string> = {
      params: { name: "ask_twice" },
      run: async (_client, _retry, options) => {
        upstreamSignal = options.signal;
        if (!options.signal) throw new Error("missing signal");
        const scope = vi.mocked(upstream.call).mock.calls[0]?.[0];
        if (scope === undefined) throw new Error("missing scope");
        const first = await scope.elicit({
          mode: "form",
          message: "First colour?",
          requestedSchema: { type: "object", properties: {} },
        });
        const second = await scope.elicit({
          mode: "form",
          message: "Second colour?",
          requestedSchema: { type: "object", properties: {} },
        });
        return `${String(first.content?.color)}-${String(second.content?.color)}`;
      },
    };

    const round0 = await interactor.run(
      upstream,
      operation,
      makeCaller(new AbortController().signal),
    );
    expect(isInputRequiredResult(round0)).toBe(true);
    if (!isInputRequiredResult(round0)) throw new Error("expected park 1");

    const firstRetryAbort = new AbortController();
    const round1 = await interactor.run(
      upstream,
      operation,
      makeCaller(firstRetryAbort.signal, {
        requestState: round0.requestState ?? "",
        inputResponses: {
          question: { action: "accept", content: { color: "teal" } },
        },
      }),
    );
    expect(isInputRequiredResult(round1)).toBe(true);
    if (!isInputRequiredResult(round1)) throw new Error("expected park 2");

    firstRetryAbort.abort(new Error("first retry response finished"));
    expect(upstreamSignal?.aborted).toBe(false);
    expect(interactor.parkedCount).toBe(1);

    const round2 = await interactor.run(
      upstream,
      operation,
      makeCaller(new AbortController().signal, {
        requestState: round1.requestState ?? "",
        inputResponses: {
          question: { action: "accept", content: { color: "amber" } },
        },
      }),
    );
    expect(round2).toBe("teal-amber");
  });
});
