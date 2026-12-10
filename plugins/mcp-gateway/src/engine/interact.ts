import {
  ProtocolError,
  ProtocolErrorCode,
  isInputRequiredResult,
} from "@modelcontextprotocol/client";
import type {
  Client,
  ElicitRequest,
  ElicitResult,
  InputRequiredResult,
  RequestOptions,
} from "@modelcontextprotocol/client";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Principal } from "../tokens.js";
import type { Extensions } from "./extensions.js";
import { requestDigest } from "./request-state.js";
import type { RequestStateCodec } from "./request-state.js";
import { NO_INPUT } from "./upstream.js";
import type { InputCapabilities, ProtocolEra, Upstream } from "./upstream.js";

export type ElicitParams = ElicitRequest["params"];

export interface Caller {
  principal: Principal;

  era: "modern" | "legacy" | "direct";

  elicitation: boolean;
  sampling: boolean;
  roots: boolean;
  extensions: Extensions;

  push?: (params: ElicitParams) => Promise<ElicitResult>;
  signal: AbortSignal;
  onProgress?: (progress: {
    progress: number;
    total?: number;
    message?: string;
  }) => void;

  retry?: { inputResponses: Record<string, unknown>; requestState: string };
}

export type AskUser = (input: {
  threadId: string;
  connection: { id: string; slug: string; name: string };
  params: ElicitParams;
  signal: AbortSignal;
}) => Promise<ElicitResult>;

export class UnanswerableError extends Error {
  constructor(readonly connectionName: string) {
    super(
      `${connectionName} asked a question, and this client cannot show one. ` +
        "Call it from a bb thread, or from a client that supports elicitation.",
    );
    this.name = "UnanswerableError";
  }
}

export interface UpstreamRetry {
  inputResponses?: Record<string, unknown>;
  requestState?: string;
}

export interface Operation<R> {
  params: unknown;
  run(
    client: Client,
    retry: UpstreamRetry,
    options: RequestOptions,
  ): Promise<R | InputRequiredResult>;
}

export interface InteractorOptions {
  method: "tools/call" | "resources/read" | "prompts/get";
  codec: RequestStateCodec;
  askUser: AskUser | undefined;

  parkTtlMs: number;

  requestTimeoutMs: number;
  log(event: string, detail?: Record<string, unknown>): void;
}

type Route = "user" | "push" | "return" | "none";

type Step<R> =
  | { kind: "done"; result: R | InputRequiredResult }
  | { kind: "failed"; error: unknown }
  | {
      kind: "question";
      params: ElicitParams;
      answer(result: ElicitResult): void;
    };

interface RunningCall<R> {
  next(): Promise<Step<R>>;
  abort(reason?: unknown): void;
}

interface Parked<R> {
  call: RunningCall<R>;
  answer(result: ElicitResult): void;
  timer: ReturnType<typeof setTimeout>;
}

const elicitResultSchema = z.looseObject({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z
    .record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
    )
    .optional(),
});

const PARKED_QUESTION = "question";
const MAX_ROUNDS = 8;
const CANCELLED: ElicitResult = { action: "cancel" };

export class Interactor<R> {
  readonly #options: InteractorOptions;
  readonly #parked = new Map<string, Parked<R>>();

  constructor(options: InteractorOptions) {
    this.#options = options;
  }

  get parkedCount(): number {
    return this.#parked.size;
  }

  async run(
    upstream: Upstream,
    operation: Operation<R>,
    caller: Caller,
  ): Promise<R | InputRequiredResult> {
    const { codec } = this.#options;
    const digest = requestDigest(this.#options.method, {
      connection: upstream.target.id,
      params: operation.params,
    });
    const seal = (state: Parameters<RequestStateCodec["seal"]>[0]["state"]) =>
      codec.seal({
        caller: caller.principal.tokenId,
        digest,
        ttlMs: this.#options.parkTtlMs,
        state,
      });

    let first: UpstreamRetry = {};
    if (caller.retry !== undefined) {
      const state = codec.open({
        sealed: caller.retry.requestState,
        caller: caller.principal.tokenId,
        digest,
      });
      if (state === null) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          "requestState is not valid for this request; make the request again without it",
        );
      }
      if (state.kind === "park") {
        const parked = this.#parked.get(state.id);
        if (parked === undefined) {
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            "the question expired; make the request again",
          );
        }
        this.#parked.delete(state.id);
        clearTimeout(parked.timer);
        const answer = elicitResultSchema.safeParse(
          caller.retry.inputResponses[PARKED_QUESTION],
        );
        const onRetryAbort = (): void => {
          parked.call.abort(caller.signal.reason);
        };
        if (caller.signal.aborted) {
          onRetryAbort();
        } else {
          caller.signal.addEventListener("abort", onRetryAbort, { once: true });
        }
        parked.answer(answer.success ? answer.data : CANCELLED);
        try {
          return await this.#settle(parked.call, seal);
        } finally {
          caller.signal.removeEventListener("abort", onRetryAbort);
        }
      }
      first = {
        inputResponses: caller.retry.inputResponses,
        ...(state.upstream === null ? {} : { requestState: state.upstream }),
      };
    }

    const route = this.#route(caller);
    const call = this.#start(upstream, operation, caller, route, first);
    if (route === "return") return this.#settle(call, seal);
    const step = await call.next();
    if (step.kind === "failed") throw step.error;
    if (step.kind === "done") return step.result;

    step.answer(CANCELLED);
    throw new Error(
      "a question reached a caller that cannot be asked this way",
    );
  }

  close(): void {
    for (const [id, parked] of this.#parked) {
      clearTimeout(parked.timer);
      parked.answer(CANCELLED);
      parked.call.abort();
      this.#parked.delete(id);
    }
  }

  declaresFor(caller: Caller, serverEra: ProtocolEra): InputCapabilities {
    const route = this.#route(caller);
    if (route === "none") return NO_INPUT;
    if (route !== "return") return { ...NO_INPUT, elicitation: true };
    return {
      elicitation: caller.elicitation,
      sampling: serverEra === "modern" && caller.sampling,
      roots: serverEra === "modern" && caller.roots,
    };
  }

  #route(caller: Caller): Route {
    if (
      caller.principal.threadId !== null &&
      this.#options.askUser !== undefined
    ) {
      return "user";
    }
    if (caller.era === "modern") {
      return caller.elicitation || caller.sampling || caller.roots
        ? "return"
        : "none";
    }
    return caller.era === "legacy" &&
      caller.elicitation &&
      caller.push !== undefined
      ? "push"
      : "none";
  }

  async #settle(
    call: RunningCall<R>,
    seal: (state: { kind: "park"; id: string }) => string,
  ): Promise<R | InputRequiredResult> {
    const step = await call.next();
    if (step.kind === "failed") throw step.error;
    if (step.kind === "done") return step.result;
    const id = randomUUID();
    const timer = setTimeout(() => {
      if (!this.#parked.delete(id)) return;
      this.#options.log("parked-call-expired", {
        method: this.#options.method,
      });
      step.answer(CANCELLED);
      call.abort();
    }, this.#options.parkTtlMs);
    timer.unref();
    this.#parked.set(id, { call, answer: step.answer, timer });
    return {
      resultType: "input_required",
      inputRequests: {
        [PARKED_QUESTION]: {
          method: "elicitation/create",
          params: step.params,
        },
      },
      requestState: seal({ kind: "park", id }),
    };
  }

  #start(
    upstream: Upstream,
    operation: Operation<R>,
    caller: Caller,
    route: Route,
    first: UpstreamRetry,
  ): RunningCall<R> {
    const { askUser, requestTimeoutMs } = this.#options;
    const { target } = upstream;
    const abort = new AbortController();

    let waitingForRetry = false;
    const onCallerAbort = (): void => {
      if (!waitingForRetry) abort.abort(caller.signal.reason);
    };
    if (caller.signal.aborted) onCallerAbort();
    else caller.signal.addEventListener("abort", onCallerAbort, { once: true });

    let unanswerable = false;
    const steps: Step<R>[] = [];
    let waiter: ((step: Step<R>) => void) | null = null;
    const emit = (step: Step<R>): void => {
      if (waiter === null) steps.push(step);
      else {
        const resolve = waiter;
        waiter = null;
        resolve(step);
      }
    };

    const ask = async (params: ElicitParams): Promise<ElicitResult> => {
      if (
        route === "user" &&
        askUser !== undefined &&
        caller.principal.threadId !== null
      ) {
        return askUser({
          threadId: caller.principal.threadId,
          connection: { id: target.id, slug: target.slug, name: target.name },
          params,
          signal: abort.signal,
        });
      }
      if (route === "push" && caller.push !== undefined)
        return caller.push(params);
      if (route === "return" && caller.elicitation) {
        return new Promise<ElicitResult>((resolve) => {
          waitingForRetry = true;
          emit({
            kind: "question",
            params,
            answer: (result) => {
              waitingForRetry = false;
              resolve(result);
            },
          });
        });
      }
      unanswerable = true;
      return CANCELLED;
    };

    const options: RequestOptions = {
      signal: abort.signal,
      timeout: requestTimeoutMs,
      resetTimeoutOnProgress: true,
      ...(caller.onProgress === undefined
        ? {}
        : { onprogress: caller.onProgress }),
    };
    const work = async (): Promise<R | InputRequiredResult> => {
      let result = await upstream.call({ elicit: ask }, (client) =>
        operation.run(client, first, options),
      );
      for (let round = 0; isInputRequiredResult(result); round += 1) {
        if (route === "return") {
          return {
            ...result,
            requestState: this.#options.codec.seal({
              caller: caller.principal.tokenId,
              digest: requestDigest(this.#options.method, {
                connection: target.id,
                params: operation.params,
              }),
              ttlMs: this.#options.parkTtlMs,
              state: { kind: "relay", upstream: result.requestState ?? null },
            }),
          };
        }
        if (round >= MAX_ROUNDS) {
          throw new Error(
            `${target.name} kept asking for input after ${MAX_ROUNDS} rounds`,
          );
        }
        const responses: Record<string, unknown> = {};
        for (const [key, request] of Object.entries(
          result.inputRequests ?? {},
        )) {
          if (request.method !== "elicitation/create") {
            throw new Error(
              `${target.name} asked for "${request.method}", which bb does not answer yet`,
            );
          }
          responses[key] = await ask(request.params);
          if (unanswerable) throw new UnanswerableError(target.name);
        }
        const retry: UpstreamRetry = {
          inputResponses: responses,
          ...(result.requestState === undefined
            ? {}
            : { requestState: result.requestState }),
        };
        result = await upstream.call({ elicit: ask }, (client) =>
          operation.run(client, retry, options),
        );
      }
      if (unanswerable) throw new UnanswerableError(target.name);
      return result;
    };
    void work()
      .then(
        (result) => emit({ kind: "done", result }),
        (error: unknown) =>
          emit({
            kind: "failed",
            error: unanswerable ? new UnanswerableError(target.name) : error,
          }),
      )
      .finally(() => caller.signal.removeEventListener("abort", onCallerAbort));

    return {
      next: () => {
        const ready = steps.shift();
        if (ready !== undefined) return Promise.resolve(ready);
        return new Promise<Step<R>>((resolve) => {
          waiter = resolve;
        });
      },
      abort: (reason?: unknown) => abort.abort(reason),
    };
  }
}
