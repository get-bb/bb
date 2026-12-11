import {
  ProtocolError,
  ProtocolErrorCode,
  isInputRequiredResult,
  isSpecType,
} from "@modelcontextprotocol/client";
import type {
  Client,
  ElicitRequest,
  ElicitResult,
  InputRequest,
  InputRequiredResult,
  RequestOptions,
} from "@modelcontextprotocol/client";
import { inputRequired } from "@modelcontextprotocol/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Principal } from "../tokens.js";
import type { Extensions } from "./extensions.js";
import { requestDigest } from "./request-state.js";
import type { GatewayState, RequestStateCodec } from "./request-state.js";
import {
  capabilityOf,
  failedForMissing,
  MissingCapabilityError,
  noAnswer,
  refused,
  relayedCapabilities,
  relayMethod,
  relayRequestOf,
} from "./deprecated-relay.js";
import type {
  RelayCaller,
  RelayCapability,
  RelayRequest,
} from "./deprecated-relay.js";
import { NO_INPUT } from "./upstream.js";
import type { InputCapabilities, ProtocolEra, Upstream } from "./upstream.js";

export type ElicitParams = ElicitRequest["params"];

export interface Caller {
  principal: Principal;

  meta?: Record<string, unknown>;

  era: "modern" | "legacy" | "direct";

  elicitation: boolean;
  sampling: boolean;
  roots: boolean;
  extensions: Extensions;

  urlElicitation?: boolean;

  push?: (params: ElicitParams, signal: AbortSignal) => Promise<ElicitResult>;
  send?: RelayCaller["send"];
  completeElicitation?: (elicitationId: string) => void;
  signal: AbortSignal;
  onProgress?: (progress: {
    progress: number;
    total?: number;
    message?: string;
  }) => void;

  retry?: { inputResponses: Record<string, unknown>; requestState: string };
  unsolicited?: Record<string, unknown>;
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

export class InterruptedByRestartError extends Error {
  constructor() {
    super(
      "The call was interrupted by a restart of bb while it waited for an answer. It may or may not have taken effect, and it was not called again. Find out what it did before you call it again.",
    );
    this.name = "InterruptedByRestartError";
  }
}

export class CallEndedError extends Error {}

export class ThreadStoppedError extends CallEndedError {
  constructor() {
    super("The call was cancelled because its thread was stopped.");
    this.name = "ThreadStoppedError";
  }
}

export class TokenRevokedError extends CallEndedError {
  constructor() {
    super("The call was cancelled because its gateway token was revoked.");
    this.name = "TokenRevokedError";
  }
}

interface CallOwner {
  threadId: string | null;
  tokenId: string;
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

  bootId?: string;

  requestTimeoutMs: number;
  log(event: string, detail?: Record<string, unknown>): void;
}

type Route = "user" | "push" | "return" | "none";

type Step<R> =
  | { kind: "done"; result: R | InputRequiredResult }
  | { kind: "failed"; error: unknown }
  | {
      kind: "question";
      request: InputRequest;
      answer(response: unknown): void;
    };

interface PendingInput {
  questions: [string, ElicitParams][];
  relays: [string, RelayRequest][];
  other: string | null;
  requestState?: string;
  original: InputRequiredResult | null;
}

interface RunningCall<R> {
  next(): Promise<Step<R>>;
  abort(reason?: unknown): void;
}

interface Parked<R> {
  call: RunningCall<R>;
  request: InputRequest;
  threadId: string | null;
  tokenId: string;
  answer(response: unknown): void;
  timer: ReturnType<typeof setTimeout>;
}

const urlElicitationRequiredSchema = z.looseObject({
  elicitations: z.array(
    z.looseObject({
      mode: z.literal("url"),
      message: z.string(),
      url: z.string(),
      elicitationId: z.string().optional(),
    }),
  ),
});

function modernQuestion(params: ElicitParams): InputRequest {
  if (params.mode !== "url") {
    return { method: "elicitation/create", params };
  }
  const { elicitationId: _elicitationId, mode: _mode, ...rest } = params;
  return inputRequired.elicitUrl(rest);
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

const samplingResultSchema = z.looseObject({
  role: z.string(),
  model: z.string(),
  content: z.unknown(),
});
const rootsResultSchema = z.looseObject({ roots: z.array(z.unknown()) });

function inputKindOf(response: unknown): keyof InputCapabilities | null {
  const elicited = elicitResultSchema.safeParse(response);
  if (elicited.success) {
    return elicited.data.action === "accept" &&
      elicited.data.content === undefined
      ? "urlElicitation"
      : "elicitation";
  }
  if (samplingResultSchema.safeParse(response).success) return "sampling";
  if (rootsResultSchema.safeParse(response).success) return "roots";
  return null;
}

const PARKED_QUESTION = "question";
const MAX_ROUNDS = 8;
const CANCELLED: ElicitResult = { action: "cancel" };

export class Interactor<R> {
  readonly #options: InteractorOptions;
  readonly #bootId: string;
  readonly #parked = new Map<string, Parked<R>>();
  readonly #running = new Map<RunningCall<R>, CallOwner>();
  readonly #settling = new Set<Promise<void>>();

  constructor(options: InteractorOptions) {
    this.#options = options;
    this.#bootId = options.bootId ?? randomUUID();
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
    const seal = (state: GatewayState) =>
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
        if (state.boot !== this.#bootId) throw new InterruptedByRestartError();
        const parked = this.#parked.get(state.id);
        if (parked === undefined) {
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            "the question expired; make the request again",
          );
        }
        const response = caller.retry.inputResponses[PARKED_QUESTION];
        if (response === undefined) {
          return this.#ask(state.id, parked, seal);
        }
        this.#parked.delete(state.id);
        clearTimeout(parked.timer);
        const onRetryAbort = (): void => {
          parked.call.abort(caller.signal.reason);
        };
        if (caller.signal.aborted) {
          onRetryAbort();
        } else {
          caller.signal.addEventListener("abort", onRetryAbort, { once: true });
        }
        parked.answer(response);
        try {
          return await this.#settle(parked.call, seal, caller.principal);
        } finally {
          caller.signal.removeEventListener("abort", onRetryAbort);
        }
      }
      first =
        state.kind === "resend"
          ? {}
          : {
              inputResponses: caller.retry.inputResponses,
              ...(state.upstream === null
                ? {}
                : { requestState: state.upstream }),
            };
    } else if (caller.unsolicited !== undefined) {
      const inputResponses = this.#unsolicited(caller, upstream);
      if (inputResponses !== null) first = { inputResponses };
    }

    const route = this.#route(caller);
    const call = this.#start(upstream, operation, caller, route, first);
    if (route === "return") {
      return this.#settle(call, seal, caller.principal);
    }
    const step = await call.next();
    if (step.kind === "failed") throw step.error;
    if (step.kind === "done") return step.result;

    if (caller.era === "modern") {
      return this.#ask(
        randomUUID(),
        {
          call,
          request: step.request,
          threadId: caller.principal.threadId,
          tokenId: caller.principal.tokenId,
          answer: step.answer,
        },
        seal,
      );
    }
    step.answer(undefined);
    throw new Error(
      "a question reached a caller that cannot be asked this way",
    );
  }

  close(): void {
    for (const [id, parked] of this.#parked) {
      clearTimeout(parked.timer);
      parked.answer(undefined);
      parked.call.abort();
      this.#parked.delete(id);
    }
  }

  async interrupt(): Promise<void> {
    for (const call of this.#running.keys()) {
      call.abort(new InterruptedByRestartError());
    }
    await Promise.allSettled([...this.#settling]);
  }

  stopThread(threadId: string): number {
    return this.#stop(
      (owner) => owner.threadId === threadId,
      () => new ThreadStoppedError(),
    );
  }

  stopToken(tokenId: string): number {
    return this.#stop(
      (owner) => owner.tokenId === tokenId,
      () => new TokenRevokedError(),
    );
  }

  #stop(
    owns: (owner: CallOwner) => boolean,
    reason: () => CallEndedError,
  ): number {
    let stopped = 0;
    for (const [id, parked] of this.#parked) {
      if (!owns(parked)) continue;
      clearTimeout(parked.timer);
      this.#parked.delete(id);
      parked.answer(undefined);
      parked.call.abort(reason());
      stopped += 1;
    }
    for (const [call, owner] of this.#running) {
      if (!owns(owner)) continue;
      call.abort(reason());
      stopped += 1;
    }
    return stopped;
  }

  declaresFor(caller: Caller): InputCapabilities {
    const route = this.#route(caller);
    const relayed = relayedCapabilities(caller);
    if (route === "none") return { ...NO_INPUT, ...relayed };
    if (route === "user") {
      return { ...relayed, elicitation: true, urlElicitation: true };
    }
    if (route === "push") {
      return {
        ...relayed,
        elicitation: true,
        urlElicitation: caller.urlElicitation === true,
      };
    }
    return {
      ...relayed,
      elicitation: caller.elicitation,
      urlElicitation: caller.elicitation && caller.urlElicitation === true,
    };
  }

  #unsolicited(
    caller: Caller,
    upstream: Upstream,
  ): Record<string, unknown> | null {
    const responses = caller.unsolicited ?? {};
    const era =
      upstream.info?.era ??
      (upstream.target.era === "auto" ? null : upstream.target.era);
    const declared =
      era === "modern" && this.#route(caller) === "return"
        ? this.declaresFor(caller)
        : NO_INPUT;
    const kept = Object.entries(responses).filter(([, response]) => {
      const kind = inputKindOf(response);
      return kind !== null && declared[kind];
    });
    const dropped = Object.keys(responses).length - kept.length;
    if (dropped > 0) {
      this.#options.log("input-responses-dropped", {
        connection: upstream.target.slug,
        dropped,
      });
    }
    return kept.length === 0 ? null : Object.fromEntries(kept);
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
    seal: (state: GatewayState) => string,
    owner: CallOwner,
  ): Promise<R | InputRequiredResult> {
    const step = await call.next();
    if (step.kind === "failed") throw step.error;
    if (step.kind === "done") return step.result;
    return this.#ask(
      randomUUID(),
      {
        call,
        request: step.request,
        threadId: owner.threadId,
        tokenId: owner.tokenId,
        answer: step.answer,
      },
      seal,
    );
  }

  #ask(
    id: string,
    parked: Omit<Parked<R>, "timer"> & { timer?: Parked<R>["timer"] },
    seal: (state: GatewayState) => string,
  ): InputRequiredResult {
    if (parked.timer !== undefined) clearTimeout(parked.timer);
    const timer = setTimeout(() => {
      if (!this.#parked.delete(id)) return;
      this.#options.log("parked-call-expired", {
        method: this.#options.method,
      });
      parked.answer(undefined);
      parked.call.abort();
    }, this.#options.parkTtlMs);
    timer.unref();
    this.#parked.set(id, { ...parked, timer });
    return {
      resultType: "input_required",
      inputRequests: {
        [PARKED_QUESTION]: parked.request,
      },
      requestState: seal({ kind: "park", id, boot: this.#bootId }),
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
    const madeIds: string[] = [];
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

    const waitForRetry = (
      request: InputRequest,
      withdrawn?: AbortSignal,
    ): Promise<unknown> =>
      new Promise<unknown>((resolve) => {
        waitingForRetry = true;
        const settle = (response: unknown): void => {
          waitingForRetry = false;
          withdrawn?.removeEventListener("abort", onWithdrawn);
          resolve(response);
        };
        const onWithdrawn = (): void => settle(undefined);
        withdrawn?.addEventListener("abort", onWithdrawn, { once: true });
        emit({ kind: "question", request, answer: settle });
      });

    const ask = async (
      params: ElicitParams,
      withdrawn?: AbortSignal,
    ): Promise<ElicitResult> => {
      const signal =
        withdrawn === undefined
          ? abort.signal
          : AbortSignal.any([abort.signal, withdrawn]);
      const url = params.mode === "url";
      if (
        url &&
        (route === "user" || route === "push") &&
        params.elicitationId === ""
      ) {
        const elicitationId = randomUUID();
        madeIds.push(elicitationId);
        return ask({ ...params, elicitationId }, withdrawn);
      }
      if (
        route === "user" &&
        askUser !== undefined &&
        caller.principal.threadId !== null
      ) {
        return askUser({
          threadId: caller.principal.threadId,
          connection: { id: target.id, slug: target.slug, name: target.name },
          params,
          signal,
        });
      }
      if (url && caller.urlElicitation !== true) {
        unanswerable = true;
        return CANCELLED;
      }
      if (route === "push" && caller.push !== undefined) {
        return caller.push(params, signal);
      }
      if (route === "return" && caller.elicitation) {
        const answer = elicitResultSchema.safeParse(
          await waitForRetry(modernQuestion(params), withdrawn),
        );
        return answer.success ? answer.data : CANCELLED;
      }
      unanswerable = true;
      return CANCELLED;
    };

    let missing: RelayCapability | null = null;
    const relay = async (
      method: string,
      params: unknown,
      withdrawn?: AbortSignal,
    ): Promise<unknown> => {
      const request = relayRequestOf(method, params);
      const capability = capabilityOf(request.method);
      if (!relayedCapabilities(caller)[capability]) {
        missing ??= capability;
        throw refused(method);
      }
      if (caller.era === "legacy" && caller.send !== undefined) {
        return caller.send(
          request,
          withdrawn === undefined
            ? abort.signal
            : AbortSignal.any([abort.signal, withdrawn]),
        );
      }
      const response = await waitForRetry(request, withdrawn);
      if (response === undefined) throw noAnswer();
      return response;
    };

    const options: RequestOptions = {
      signal: abort.signal,
      timeout: requestTimeoutMs,
      resetTimeoutOnProgress: true,
      ...(caller.onProgress === undefined
        ? {}
        : { onprogress: caller.onProgress }),
    };
    const attempt = async (
      retry: UpstreamRetry,
    ): Promise<R | InputRequiredResult | PendingInput> => {
      try {
        return await upstream.call({ elicit: ask, relay }, (client) =>
          operation.run(client, retry, options),
        );
      } catch (error) {
        if (
          route === "push" ||
          !(error instanceof ProtocolError) ||
          error.code !== ProtocolErrorCode.UrlElicitationRequired
        ) {
          throw error;
        }
        const required = urlElicitationRequiredSchema.safeParse(error.data);
        if (!required.success || required.data.elicitations.length === 0) {
          throw error;
        }
        return {
          questions: required.data.elicitations.map((elicitation, index) => [
            `link_${index}`,
            elicitParams(elicitation),
          ]),
          relays: [],
          other: null,
          original: null,
        };
      }
    };
    const pending = (
      result: R | InputRequiredResult | PendingInput,
    ): PendingInput | null => {
      if (isInputRequiredResult(result)) {
        const entries = Object.entries(result.inputRequests ?? {});
        const other = entries.find(
          ([, request]) =>
            request.method !== "elicitation/create" &&
            relayMethod(request.method) === null,
        );
        return {
          questions: entries.flatMap(([key, request]) =>
            request.method === "elicitation/create"
              ? [[key, elicitParams(request.params)]]
              : [],
          ),
          relays: entries.flatMap<[string, RelayRequest]>(([key, request]) =>
            request.method === "elicitation/create" ? [] : [[key, request]],
          ),
          other: other === undefined ? null : other[1].method,
          ...(result.requestState === undefined
            ? {}
            : { requestState: result.requestState }),
          original: result,
        };
      }
      return isPendingInput(result) ? result : null;
    };
    const work = async (): Promise<R | InputRequiredResult> => {
      let result = await attempt(first);
      for (let round = 0; ; round += 1) {
        const input = pending(result);
        if (input === null) break;
        if (route === "return") {
          const requestState = this.#options.codec.seal({
            caller: caller.principal.tokenId,
            digest: requestDigest(this.#options.method, {
              connection: target.id,
              params: operation.params,
            }),
            ttlMs: this.#options.parkTtlMs,
            state:
              input.original === null
                ? { kind: "resend" }
                : { kind: "relay", upstream: input.requestState ?? null },
          });
          if (input.original !== null) {
            return { ...input.original, requestState };
          }
          if (caller.urlElicitation !== true) {
            unanswerable = true;
            throw new UnanswerableError(target.name);
          }
          return {
            resultType: "input_required",
            inputRequests: Object.fromEntries(
              input.questions.map(([key, params]) => [
                key,
                modernQuestion(params),
              ]),
            ),
            requestState,
          };
        }
        if (round >= MAX_ROUNDS) {
          throw new Error(
            `${target.name} kept asking for input after ${MAX_ROUNDS} rounds`,
          );
        }
        if (input.other !== null) {
          throw new Error(
            `${target.name} asked for "${input.other}", which bb does not answer yet`,
          );
        }
        const responses: Record<string, unknown> = {};
        for (const [key, params] of input.questions) {
          responses[key] = await ask(params);
          if (unanswerable) throw new UnanswerableError(target.name);
        }
        for (const [key, request] of input.relays) {
          responses[key] = await relay(request.method, request.params);
        }
        result = await attempt(
          input.original === null
            ? {}
            : {
                inputResponses: responses,
                ...(input.requestState === undefined
                  ? {}
                  : { requestState: input.requestState }),
              },
        );
      }
      if (unanswerable) throw new UnanswerableError(target.name);
      if (
        missing !== null &&
        caller.era === "modern" &&
        failedForMissing(result)
      ) {
        throw new MissingCapabilityError(missing, target.name);
      }
      if (isPendingInput(result)) throw new Error("unreachable");
      return result;
    };
    const call: RunningCall<R> = {
      next: () => {
        const ready = steps.shift();
        if (ready !== undefined) return Promise.resolve(ready);
        return new Promise<Step<R>>((resolve) => {
          waiter = resolve;
        });
      },
      abort: (reason?: unknown) => abort.abort(reason),
    };
    this.#running.set(call, {
      threadId: caller.principal.threadId,
      tokenId: caller.principal.tokenId,
    });
    const settled = work()
      .then(
        (result) => {
          if (route === "push") {
            for (const id of madeIds) caller.completeElicitation?.(id);
          }
          emit({ kind: "done", result });
        },
        (error: unknown) =>
          emit({
            kind: "failed",
            error: unanswerable
              ? new UnanswerableError(target.name)
              : abort.signal.reason instanceof CallEndedError ||
                  abort.signal.reason instanceof InterruptedByRestartError
                ? abort.signal.reason
                : missing !== null
                  ? new MissingCapabilityError(missing, target.name)
                  : error,
          }),
      )
      .finally(() => {
        this.#running.delete(call);
        this.#settling.delete(settled);
        caller.signal.removeEventListener("abort", onCallerAbort);
      });
    this.#settling.add(settled);
    return call;
  }
}

function isPendingInput(value: unknown): value is PendingInput {
  return (
    typeof value === "object" &&
    value !== null &&
    "questions" in value &&
    "original" in value &&
    !("resultType" in value)
  );
}

function elicitParams(params: unknown): ElicitParams {
  const candidate =
    typeof params === "object" &&
    params !== null &&
    "mode" in params &&
    params.mode === "url" &&
    !("elicitationId" in params)
      ? { ...params, elicitationId: "" }
      : params;
  if (isSpecType.ElicitRequestParams(candidate)) return candidate;
  throw new ProtocolError(
    ProtocolErrorCode.InvalidParams,
    "a server asked a question bb cannot read",
  );
}
