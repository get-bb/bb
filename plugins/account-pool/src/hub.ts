import { sliceUtf16Head } from "@get-bb/plugin/server";
import {
  retryAvailabilitySchema,
  type RetryAvailability,
} from "./retry-contract.js";
import { HUB_TOKEN_HEADER } from "./parent-pool.js";
import type {
  Account,
  AccountPoolConfig,
  AccountQuota,
  AccountSecret,
  AccountSelection,
  ModelFamily,
  PoolProvider,
  PoolStatus,
} from "./contracts.js";
import { createClaudeAdapter } from "./claude-adapter.js";
import {
  createCodexAdapter,
  DEFAULT_CODEX_REFRESH_URL,
  DEFAULT_CODEX_USAGE_URL,
} from "./codex-adapter.js";
import type { ProviderAdapter } from "./provider-adapter.js";
import {
  OAuthRefreshError,
  TransientOAuthRefreshError,
} from "./provider-adapter.js";
import {
  accountStatus,
  blockingResetAt,
  hasExtraUsage,
  isPastThreshold,
  isQuotaExhausted,
  isUsageRestricted,
  longestWindowPace,
  longestWindowResetAt,
  retryAfterMilliseconds,
} from "./quota.js";
import type {
  AccountBinding,
  AccountStore,
  HubTokenStore,
  PoolAffinityStore,
  QuotaStore,
} from "./store.js";
import { parentRequestHeaders, type ParentPool } from "./parent-pool.js";
import { isHostUnreachableTransportError } from "./upstream-transport.js";
import type { ThreadAccountRouting } from "./thread-routing.js";

const ROUTE = "/api/v1/plugins/account-pool/http";
const DEFAULT_REFRESH_URL = "https://platform.claude.com/v1/oauth/token";
const DEFAULT_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const DEFAULT_PROFILE_URL = "https://api.anthropic.com/api/oauth/profile";
const DEFAULT_USAGE_REFRESH_INTERVAL_MS = 5 * 60 * 1_000;
const EXHAUSTED_USAGE_REFRESH_INTERVAL_MS = 30 * 1_000;
const USAGE_FAILURE_INITIAL_BACKOFF_MS = 30 * 1_000;
const USAGE_FAILURE_MAX_BACKOFF_MS = 5 * 60 * 1_000;
const MAX_INLINE_HOLD_MS = 20_000;
const TRANSIENT_RETRY_DELAYS_MS = [1_000, 2_000];
const TRANSPORT_BACKOFF_INITIAL_MS = 2_000;
const TRANSPORT_BACKOFF_MAX_MS = 8_000;
const MAX_REFRESH_BACKOFF_MS = 60_000;
const MAX_REFRESH_BACKOFFS = 1_024;
const UPSTREAM_REJECTION_HOLD_MS = 60_000;
const TRANSIENT_FAILURE_COOLDOWN_MS = 60_000;
const MAX_FAILURE_DETAIL_BYTES = 1_024;
const FAILURE_DISPOSAL_TIMEOUT_MS = 250;
const AFFINITY_IDLE_TTL_MS = 65 * 60 * 1_000;

function compareOrderKeys(
  left: readonly number[],
  right: readonly number[],
): number {
  for (let index = 0; index < left.length; index += 1) {
    const leftValue = left[index] ?? 0;
    const rightValue = right[index] ?? 0;
    if (leftValue !== rightValue) return leftValue < rightValue ? -1 : 1;
  }
  return 0;
}
const MAX_AFFINITY_BINDINGS = 4_096;
const DROPPED_RESPONSE_HEADERS = new Set([
  "content-encoding",
  "content-length",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

interface HubOptions {
  accounts: AccountStore;
  quotas: QuotaStore;
  affinity: PoolAffinityStore;
  maxAffinityBindings: number;
  hubTokens: HubTokenStore;
  getSettings: () => AccountPoolConfig;
  adapters: ReadonlyMap<PoolProvider, ProviderAdapter>;
  fetch: typeof fetch;
  now: () => number;
  drainTimeoutMs: number;
  getParentRoute: () => ParentPool | null;
  threadRouting: Pick<
    ThreadAccountRouting,
    "resolveRequest" | "served" | "sessionServed"
  > | null;
  onAccountsChanged: () => void;
  onUpstreamError: (provider: PoolProvider, error: unknown) => void;
  onOAuthRefresh: (
    provider: PoolProvider,
    accountId: string,
    outcome: "succeeded" | "failed",
    message: string,
  ) => void;
}

interface SelectedAccount {
  account: Account;
  quota: AccountQuota;
  keepAffinity: boolean;
  accept: () => void;
}

interface ActiveAccount {
  accountId: string;
}

interface PacingFlight {
  heldUntil: number;
  result: Promise<void>;
}

interface RoutingAttempt {
  binding: AccountBinding | null;
  active: ActiveAccount | null;
  pinnedAccountId: string | null;
}
interface UpstreamResult {
  response: Response;
  controller: AbortController;
  release: () => void;
}

interface RefreshBackoff {
  kind: "proactive" | "rejected" | "upstream";
  accessToken: string;
  retryAt: number;
  delayMs: number;
  error: TransientOAuthRefreshError;
}

type SecretUse = { kind: "normal" } | { kind: "rejected"; accessToken: string };

type SecretFlight =
  | { kind: "refresh"; use: SecretUse; result: Promise<AccountSecret> }
  | { kind: "rejection-check" | "replacement"; result: Promise<void> };

interface FailureSummary {
  status: number;
  message: string;
  headers: Record<string, string>;
}

interface TransportBackoff {
  retryAt: number;
  delayMs: number;
  probing: boolean;
}

interface UsageCheckFailure {
  kind: "rate-limited" | "failed";
  retryAt: number;
  attempts: number;
}

class UpstreamConnectionError extends Error {}

export class AccountPoolHub {
  private accepting = false;
  private stopped = new AbortController();
  private readonly inFlightByAccount = new Map<string, number>();
  private readonly activeControllers = new Set<AbortController>();
  private readonly refreshes = new Map<string, SecretFlight>();
  private readonly refreshBackoffs = new Map<string, RefreshBackoff>();
  private readonly transportBackoffs = new Map<
    PoolProvider,
    TransportBackoff
  >();
  private readonly pacingByAccount = new Map<string, PacingFlight>();
  private readonly transientFailures = new Map<string, number>();
  private affinityBindings = new Map<string, AccountBinding>();
  private activeAccounts = new Map<PoolProvider, ActiveAccount>();
  private readonly usageRefreshes = new Map<string, Promise<void>>();
  private readonly lastUsageRefreshAt = new Map<string, number>();
  private readonly usageFailures = new Map<string, UsageCheckFailure>();
  private readonly drainWaiters = new Set<() => void>();

  constructor(private readonly options: HubOptions) {}

  async start(signal: AbortSignal): Promise<void> {
    this.affinityBindings = this.options.affinity.loadBindings(
      this.options.now() - AFFINITY_IDLE_TTL_MS,
      MAX_AFFINITY_BINDINGS,
    );
    this.activeAccounts = this.options.affinity.loadActiveAccounts();
    this.pacingByAccount.clear();
    this.transportBackoffs.clear();
    this.stopped = new AbortController();
    this.accepting = true;
    while (!signal.aborted) {
      await this.refreshUsage(undefined, false, signal);
      await waitForDelay(DEFAULT_USAGE_REFRESH_INTERVAL_MS, signal);
    }
    await this.stop();
  }

  async authenticate(request: Request): Promise<string | null> {
    const token =
      request.headers.get("x-bb-account-pool-token") ??
      readBearer(request.headers.get("authorization"));
    return this.options.hubTokens.authenticate(token);
  }

  async replaceSecret(accountId: string, secret: AccountSecret): Promise<void> {
    while (true) {
      const existing = this.refreshes.get(accountId);
      if (existing !== undefined) {
        await existing.result.then(
          () => undefined,
          () => undefined,
        );
        continue;
      }
      const flight: SecretFlight = {
        kind: "replacement",
        result: this.options.accounts
          .writeSecret(accountId, secret)
          .then(async () => {
            this.refreshBackoffs.delete(accountId);
            await this.options.accounts.clearRejectedRefresh(accountId);
            const quota = this.options.quotas.get(accountId);
            this.options.quotas.put({ ...quota, error: null });
          })
          .finally(() => {
            if (this.refreshes.get(accountId) === flight)
              this.refreshes.delete(accountId);
          }),
      };
      this.refreshes.set(accountId, flight);
      return flight.result;
    }
  }

  async handle(
    request: Request,
    provider: PoolProvider,
    routePath: string,
    threadId: string | null = null,
    accountId: string | null = null,
  ): Promise<Response> {
    const adapter = this.adapter(provider);
    const hostId = await this.authenticate(request);
    if (hostId === null) {
      return adapter.errorResponse(401, "Invalid Account Pooler bearer token.");
    }
    if (!this.accepting)
      return adapter.errorResponse(
        503,
        "Account Pooler is not accepting requests.",
      );
    let requiredAccountId = accountId;
    if (threadId !== null) {
      if (this.options.threadRouting === null)
        return adapter.errorResponse(
          403,
          "Thread account routing is unavailable.",
        );
      const route = await this.options.threadRouting
        .resolveRequest(threadId, provider, hostId)
        .catch(() => null);
      if (route === null)
        return adapter.errorResponse(
          409,
          "The thread's account selection could not be read. No other account was used.",
        );
      if (!route.allowed)
        return adapter.errorResponse(route.status, route.message);
      requiredAccountId = route.binding?.accountId ?? null;
    }
    const parent = this.options.getParentRoute();
    if (parent !== null) {
      if (accountId !== null)
        return adapter.errorResponse(
          409,
          "The selected account is unavailable through a parent pool. No other account was used.",
        );
      const response = await this.forwardToParent(
        request,
        adapter,
        routePath,
        parent,
      );
      if (response.ok && threadId !== null && isModelRequest(request))
        await this.options.threadRouting?.served(threadId, {
          provider,
          hostId,
          accountId: null,
          requestedAccountId: null,
        });
      return response;
    }
    return this.forward(
      request,
      new Uint8Array(await request.arrayBuffer()),
      adapter,
      hostId,
      threadId,
      requiredAccountId,
    );
  }

  private trackRequest(
    request: Request,
    onRelease?: () => void,
  ): { controller: AbortController; release: () => void } {
    const controller = new AbortController();
    const abortFromRequest = () => controller.abort(request.signal.reason);
    this.activeControllers.add(controller);
    if (request.signal.aborted) abortFromRequest();
    else
      request.signal.addEventListener("abort", abortFromRequest, {
        once: true,
      });
    let released = false;
    return {
      controller,
      release: () => {
        if (released) return;
        released = true;
        request.signal.removeEventListener("abort", abortFromRequest);
        this.activeControllers.delete(controller);
        onRelease?.();
      },
    };
  }

  private async forwardToParent(
    request: Request,
    adapter: ProviderAdapter,
    routePath: string,
    parent: ParentPool,
  ): Promise<Response> {
    const { controller, release } = this.trackRequest(request);
    try {
      const search = new URL(request.url).search;
      const body =
        request.method === "GET" || request.method === "HEAD"
          ? undefined
          : await request.arrayBuffer();
      const response = await this.options
        .fetch(`${parent.baseUrl}${routePath}${search}`, {
          method: request.method,
          headers: parentRequestHeaders(request.headers, parent.token),
          ...(body === undefined ? {} : { body }),
          signal: controller.signal,
        })
        .catch((cause: unknown) => {
          if (!controller.signal.aborted)
            this.options.onUpstreamError(adapter.provider, cause);
          throw new UpstreamConnectionError("Parent pool unreachable.", {
            cause,
          });
        });
      return this.clientResponse({ response, controller, release });
    } catch (error) {
      release();
      if (request.signal.aborted)
        return adapter.errorResponse(
          499,
          "Account Pooler request was canceled.",
        );
      if (error instanceof UpstreamConnectionError)
        return adapter.errorResponse(
          502,
          "Account Pooler could not reach the parent pool.",
        );
      throw error;
    }
  }

  async refreshUsage(
    accountId?: string,
    force = false,
    signal?: AbortSignal,
  ): Promise<void> {
    const accounts = (await this.options.accounts.list()).filter(
      (account) =>
        account.enabled &&
        account.kind === "oauth" &&
        (accountId === undefined || account.id === accountId),
    );
    await this.refreshAccountsSequentiallyByProvider(
      accounts,
      force ? 0 : DEFAULT_USAGE_REFRESH_INTERVAL_MS,
      force,
      signal,
    );
  }

  private async refreshAccountsSequentiallyByProvider(
    accounts: readonly Account[],
    minIntervalMs: number,
    recoverError = false,
    signal?: AbortSignal,
  ): Promise<void> {
    const byProvider = new Map<PoolProvider, Account[]>();
    for (const account of accounts) {
      const group = byProvider.get(account.provider);
      if (group === undefined) byProvider.set(account.provider, [account]);
      else group.push(account);
    }
    await Promise.all(
      [...byProvider.values()].map(async (group) => {
        for (const account of group) {
          if (signal?.aborted) return;
          await this.refreshAccountUsage(account, minIntervalMs, recoverError);
        }
      }),
    );
  }

  private async refreshExhaustedUsage(
    candidateIds: ReadonlySet<string>,
    attempted: ReadonlySet<string>,
    family: ModelFamily,
    signal?: AbortSignal,
  ): Promise<void> {
    const now = this.options.now();
    const threshold = this.options.getSettings().switchThreshold;
    const accounts = (await this.options.accounts.list()).filter((account) => {
      if (
        !candidateIds.has(account.id) ||
        attempted.has(account.id) ||
        !account.enabled ||
        account.kind !== "oauth"
      )
        return false;
      const quota = this.options.quotas.get(account.id);
      return (
        quota.error === null && isPastThreshold(quota, family, threshold, now)
      );
    });
    await this.refreshAccountsSequentiallyByProvider(
      accounts,
      EXHAUSTED_USAGE_REFRESH_INTERVAL_MS,
      false,
      signal,
    );
  }

  private recordUsageFailure(
    accountId: string,
    kind: UsageCheckFailure["kind"],
    retryAfterMs: number | null,
  ): void {
    const now = this.options.now();
    const previous = this.usageFailures.get(accountId);
    const attempts = previous?.kind === kind ? previous.attempts + 1 : 1;
    const backoffMs = Math.min(
      USAGE_FAILURE_MAX_BACKOFF_MS,
      USAGE_FAILURE_INITIAL_BACKOFF_MS * 2 ** (attempts - 1),
    );
    const delayMs =
      kind === "rate-limited" && retryAfterMs !== null
        ? Math.max(retryAfterMs, backoffMs)
        : backoffMs;
    this.usageFailures.set(accountId, {
      kind,
      retryAt: now + delayMs,
      attempts,
    });
  }

  private async refreshAccountUsage(
    account: Account,
    minIntervalMs: number,
    recoverError = false,
  ): Promise<void> {
    const adapter = this.adapter(account.provider);
    const running = this.usageRefreshes.get(account.id);
    if (running !== undefined) return running;
    const now = this.options.now();
    const failure = this.usageFailures.get(account.id);
    if (failure !== undefined) {
      if (
        failure.retryAt > now &&
        (failure.kind === "rate-limited" || minIntervalMs > 0)
      )
        return;
    } else {
      const last = this.lastUsageRefreshAt.get(account.id);
      if (last !== undefined && now - last < minIntervalMs) return;
    }
    const recover =
      recoverError && this.options.quotas.get(account.id).error !== null;
    const refresh = adapter
      .refreshUsage({
        account,
        freshSecret: () =>
          this.freshSecret(account, adapter, { kind: "normal" }, recover).catch(
            (error: unknown) => {
              if (
                !(error instanceof TransientOAuthRefreshError) &&
                (recover || error instanceof OAuthRefreshError)
              )
                this.setError(account.id, errorMessage(error));
              throw error;
            },
          ),
        accounts: this.options.accounts,
        quotas: this.options.quotas,
        fetch: this.options.fetch,
        now: this.options.now,
      })
      .then((result) => {
        if (result.kind === "done") {
          this.usageFailures.delete(account.id);
          this.lastUsageRefreshAt.set(account.id, this.options.now());
        } else {
          this.recordUsageFailure(
            account.id,
            result.kind,
            result.kind === "rate-limited" ? result.retryAfterMs : null,
          );
        }
      })
      .catch(() => {
        this.recordUsageFailure(account.id, "failed", null);
      })
      .finally(() => this.usageRefreshes.delete(account.id));
    this.usageRefreshes.set(account.id, refresh);
    return refresh;
  }

  usageCheckFailure(accountId: string): "rate-limited" | "failed" | null {
    return this.usageFailures.get(accountId)?.kind ?? null;
  }

  async stop(): Promise<void> {
    this.accepting = false;
    this.stopped.abort(new Error("Account Pooler stopped accepting requests."));
    if (this.inFlightCount() === 0) return;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([
      new Promise<void>((resolve) => this.drainWaiters.add(resolve)),
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, this.options.drainTimeoutMs);
      }),
    ]);
    if (timeout !== null) clearTimeout(timeout);
    if (this.inFlightCount() === 0) return;
    for (const controller of this.activeControllers) {
      controller.abort(
        new Error(
          "Account Pooler stopped before the upstream response completed.",
        ),
      );
    }
  }

  async status(): Promise<Omit<PoolStatus, "routing" | "parent">> {
    const now = this.options.now();
    const accounts = (await this.options.accounts.list()).sort(
      (left, right) => left.priority - right.priority,
    );
    const activeIds = this.newConversationAccounts(accounts, now);
    return {
      route: ROUTE,
      enabledAccountCount: accounts.filter((account) => account.enabled).length,
      inFlight: this.inFlightCount(),
      accepting: this.accepting,
      hosts: await this.options.hubTokens.list(),
      accounts: accounts.map((account) => {
        const quota = this.options.quotas.get(account.id);
        const { accountId: _accountId, ...quotaFields } = quota;
        return {
          ...account,
          lastUsedHostName: null,
          ...quotaFields,
          inFlight: this.inFlightByAccount.get(account.id) ?? 0,
          active: activeIds.has(account.id),
          status: accountStatus(account, quota, now),
        };
      }),
    };
  }

  private newConversationAccounts(
    accounts: readonly Account[],
    now: number,
  ): Set<string> {
    const { switchThreshold: threshold, accountSelection } =
      this.options.getSettings();
    const ids = new Set<string>();
    for (const provider of new Set(accounts.map(({ provider }) => provider))) {
      if (accountSelection === "stay") {
        const active = this.activeAccounts.get(provider);
        if (active !== undefined) ids.add(active.accountId);
        continue;
      }
      const open = this.eligibility(
        accounts,
        provider,
        null,
        threshold,
        now,
        () => true,
      )
        .eligible.filter(
          ({ quota }) => quota.heldUntil === null || quota.heldUntil <= now,
        )
        .map(({ account }) => account);
      const warm = open.filter((account) => !this.coolingDown(account.id, now));
      const starts = warm.length > 0 ? warm : open;
      if (accountSelection === "spread") {
        for (const account of starts) ids.add(account.id);
        continue;
      }
      const first = this.newConversationOrder(starts, accountSelection, now)[0];
      if (first !== undefined) ids.add(first.id);
    }
    return ids;
  }

  private async forward(
    request: Request,
    body: Uint8Array,
    adapter: ProviderAdapter,
    hostId: string,
    threadId: string | null,
    requiredAccountId: string | null,
  ): Promise<Response> {
    const signal = AbortSignal.any([request.signal, this.stopped.signal]);
    const attempted = new Set<string>();
    const waited = new Set<string>();
    const routing: RoutingAttempt = {
      binding: null,
      active: null,
      pinnedAccountId: null,
    };
    let previousAccountId: string | null = null;
    let failure: FailureSummary | null = null;
    let usageRefreshed = false;
    const accounts = (await this.options.accounts.list()).filter(
      (account) =>
        account.provider === adapter.provider &&
        (requiredAccountId === null || account.id === requiredAccountId),
    );
    const candidateIds = new Set(accounts.map((account) => account.id));
    const parsed = adapter.parseRequest(body, request.headers);
    const family = parsed.family;
    const affinityKey =
      requiredAccountId !== null
        ? threadId === null
          ? null
          : JSON.stringify([
              adapter.provider,
              hostId,
              "bb-thread",
              threadId,
              parsed.affinityId,
            ])
        : parsed.affinityId === null
          ? null
          : JSON.stringify([adapter.provider, hostId, parsed.affinityId]);
    const parentAffinityKey =
      requiredAccountId !== null ||
      affinityKey === null ||
      parsed.parentAffinityId === null
        ? null
        : JSON.stringify([adapter.provider, hostId, parsed.parentAffinityId]);
    let transportProbe: TransportBackoff | null = null;
    try {
      signal.throwIfAborted();
      if (accounts.some((account) => account.enabled)) {
        const attempt = this.beginProviderTransportAttempt(adapter.provider);
        if (attempt.retryAfterSeconds !== null) {
          return adapter.errorResponse(
            502,
            "Account Pooler could not reach " + adapter.upstreamName + ".",
            { "retry-after": String(attempt.retryAfterSeconds) },
          );
        }
        transportProbe = attempt.probe;
      }
      while (attempted.size < candidateIds.size) {
        signal.throwIfAborted();
        const selected = await this.select(
          adapter.provider,
          candidateIds,
          attempted,
          family,
          affinityKey,
          parentAffinityKey,
          previousAccountId,
          routing,
          signal,
          requiredAccountId !== null,
        );
        if (
          !usageRefreshed &&
          (selected === null ||
            isPastThreshold(
              selected.quota,
              family,
              this.options.getSettings().switchThreshold,
              this.options.now(),
            ))
        ) {
          usageRefreshed = true;
          await abortable(
            this.refreshExhaustedUsage(candidateIds, attempted, family, signal),
            signal,
          );
          continue;
        }
        if (selected === null) break;
        let pacing: PacingFlight | null = null;
        const heldMs = (selected.quota.heldUntil ?? 0) - this.options.now();
        let activePacing = this.pacingByAccount.get(selected.account.id);
        if (
          activePacing !== undefined &&
          (activePacing.heldUntil !== selected.quota.heldUntil || heldMs <= 0)
        ) {
          this.releasePacing(selected.account.id, activePacing);
          activePacing = undefined;
        }
        if (heldMs > 0) {
          if (activePacing !== undefined) {
            pacing = activePacing;
            waited.add(selected.account.id);
            await abortable(activePacing.result, signal);
          } else if (
            heldMs > MAX_INLINE_HOLD_MS ||
            waited.has(selected.account.id)
          ) {
            failure = {
              status: 429,
              message:
                requiredAccountId !== null
                  ? "The selected Account Pooler account is temporarily rate limited. No other account was used."
                  : "The current Account Pooler account is temporarily rate limited.",
              headers: { "retry-after": String(Math.ceil(heldMs / 1_000)) },
            };
            if (selected.keepAffinity)
              return adapter.errorResponse(
                failure.status,
                failure.message,
                failure.headers,
              );
            attempted.add(selected.account.id);
            previousAccountId = selected.account.id;
            continue;
          } else {
            waited.add(selected.account.id);
            await waitForDelay(heldMs, signal);
            continue;
          }
        }
        previousAccountId = selected.account.id;
        attempted.add(selected.account.id);
        const changed = await this.options.accounts.recordUsed(
          selected.account.id,
          this.options.now(),
          hostId,
        );
        if (changed) this.options.onAccountsChanged();
        let secret: AccountSecret;
        try {
          signal.throwIfAborted();
          secret = await abortable(
            this.freshSecret(selected.account, adapter, { kind: "normal" }),
            signal,
          );
        } catch (error) {
          if (pacing !== null) {
            this.releasePacing(selected.account.id, pacing);
            pacing = null;
          }
          signal.throwIfAborted();
          if (error instanceof TransientOAuthRefreshError) {
            failure = { status: 503, message: error.message, headers: {} };
          } else {
            this.setError(selected.account.id, errorMessage(error));
          }
          continue;
        }
        let authRetried = false;
        let transientRetries = 0;
        let paced = waited.has(selected.account.id);
        const retryTransient = async (
          retryAfter: string | null,
        ): Promise<boolean> => {
          if (!selected.keepAffinity) return false;
          const delayMs = transientRetryDelay(
            transientRetries,
            retryAfter,
            this.options.now(),
          );
          if (delayMs === null) return false;
          transientRetries++;
          await waitForDelay(delayMs, signal);
          signal.throwIfAborted();
          return true;
        };
        while (true) {
          signal.throwIfAborted();
          let upstream: UpstreamResult;
          try {
            upstream = await this.fetchUpstream(
              request,
              parsed.forAccount(selected.account),
              selected.account,
              secret,
              adapter,
            );
          } catch (error) {
            if (pacing !== null) {
              this.releasePacing(selected.account.id, pacing);
              pacing = null;
            }
            signal.throwIfAborted();
            if (!(error instanceof UpstreamConnectionError)) throw error;
            if (isHostUnreachableTransportError(error.cause)) {
              const retryAfterSeconds = this.recordHostUnreachable(
                adapter.provider,
                transportProbe,
              );
              return adapter.errorResponse(
                502,
                "Account Pooler could not reach " + adapter.upstreamName + ".",
                { "retry-after": String(retryAfterSeconds) },
              );
            }
            this.clearProviderTransportBackoff(adapter.provider);
            failure = {
              status: 502,
              message:
                "Account Pooler could not reach " + adapter.upstreamName + ".",
              headers: {},
            };
            if (await retryTransient(null)) continue;
            this.transientFailures.set(
              selected.account.id,
              this.options.now() + TRANSIENT_FAILURE_COOLDOWN_MS,
            );
            break;
          }
          this.clearProviderTransportBackoff(adapter.provider);
          if (request.signal.aborted) {
            await this.discardUpstream(upstream, false);
            signal.throwIfAborted();
          }
          const { response } = upstream;
          const observed = adapter.quotaFromHeaders(
            selected.account.id,
            response.headers,
            this.options.quotas.get(selected.account.id),
            family,
            this.options.now(),
          );
          this.options.quotas.put(observed);
          if (pacing !== null && !response.ok) {
            this.releasePacing(selected.account.id, pacing);
            pacing = null;
          }
          if (response.status === 429) {
            if (adapter.isQuotaRejection(response.headers)) {
              await this.discardUpstream(upstream, false);
              break;
            }
            const waitMs = retryAfterMilliseconds(
              response.headers.get("retry-after"),
              this.options.now(),
            );
            const heldUntil = this.options.now() + waitMs;
            this.options.quotas.put({
              ...observed,
              heldUntil,
            });
            if (!paced && waitMs <= MAX_INLINE_HOLD_MS) {
              paced = true;
              pacing = {
                heldUntil,
                result: waitForDelay(waitMs, this.stopped.signal),
              };
              this.pacingByAccount.set(selected.account.id, pacing);
              await this.discardUpstream(upstream, false);
              await abortable(pacing.result, signal);
              continue;
            }
            if (!selected.keepAffinity) {
              failure = {
                status: 429,
                message: await this.discardUpstream(upstream, true),
                headers: { "retry-after": String(Math.ceil(waitMs / 1_000)) },
              };
              break;
            }
          }
          if (
            response.status === 401 ||
            response.status === 403 ||
            response.status === 408 ||
            response.status === 500 ||
            response.status === 502 ||
            response.status === 503 ||
            response.status === 504 ||
            response.status === 529
          ) {
            const retryAfter = response.headers.get("retry-after");
            const detail = await this.discardUpstream(upstream, true);
            signal.throwIfAborted();
            failure = {
              status: response.status,
              message:
                detail ||
                adapter.upstreamName +
                  " returned HTTP " +
                  response.status +
                  ".",
              headers: retryAfter === null ? {} : { "retry-after": retryAfter },
            };
            const rejected = response.status === 401 || response.status === 403;
            if (!rejected) {
              if (await retryTransient(retryAfter)) continue;
              this.transientFailures.set(
                selected.account.id,
                this.options.now() + TRANSIENT_FAILURE_COOLDOWN_MS,
              );
              break;
            }
            if (secret.kind === "oauth" && !authRetried) {
              authRetried = true;
              try {
                secret = await abortable(
                  this.freshSecret(selected.account, adapter, {
                    kind: "rejected",
                    accessToken: secret.accessToken,
                  }),
                  signal,
                );
              } catch (error) {
                signal.throwIfAborted();
                if (error instanceof TransientOAuthRefreshError) {
                  failure = {
                    status: 503,
                    message: error.message,
                    headers: {},
                  };
                } else {
                  const message = errorMessage(error);
                  await this.rejectCredential(
                    selected.account,
                    secret,
                    signal,
                    () => this.setError(selected.account.id, message),
                  );
                }
                break;
              }
              continue;
            }
            if (secret.kind === "oauth") {
              const accessToken = secret.accessToken;
              const hold = new TransientOAuthRefreshError(
                adapter.upstreamName +
                  " returned HTTP " +
                  response.status +
                  " for a freshly refreshed credential, so the Account Pooler is treating it as an upstream failure: " +
                  failure.message,
                0,
              );
              failure = { status: 503, message: hold.message, headers: {} };
              await this.rejectCredential(
                selected.account,
                secret,
                signal,
                () =>
                  this.holdUpstreamRejection(
                    selected.account.id,
                    accessToken,
                    hold,
                  ),
              );
            } else {
              const message = failure.message;
              await this.rejectCredential(
                selected.account,
                secret,
                signal,
                () => this.setError(selected.account.id, message),
              );
            }
            break;
          }
          if (response.ok) {
            this.transientFailures.delete(selected.account.id);
            selected.accept();
            if (isModelRequest(request)) {
              if (threadId !== null)
                await this.options.threadRouting?.served(threadId, {
                  provider: adapter.provider,
                  hostId,
                  accountId: selected.account.id,
                  requestedAccountId: requiredAccountId,
                });
              else if (parsed.affinityId !== null)
                this.options.threadRouting?.sessionServed(
                  adapter.provider,
                  parsed.affinityId,
                  { hostId, accountId: selected.account.id },
                );
            }
          }
          return this.clientResponse(upstream);
        }
      }
      signal.throwIfAborted();
      return failure === null
        ? this.noEligibleResponse(
            accounts,
            family,
            adapter,
            requiredAccountId !== null,
          )
        : adapter.errorResponse(
            failure.status,
            failure.message,
            failure.headers,
          );
    } catch (error) {
      if (!signal.aborted) throw error;
      return adapter.errorResponse(
        request.signal.aborted ? 499 : 503,
        request.signal.aborted
          ? "Account Pooler request was canceled."
          : "Account Pooler stopped accepting requests.",
      );
    } finally {
      this.releaseProviderTransportProbe(adapter.provider, transportProbe);
    }
  }

  private async discardUpstream(
    upstream: UpstreamResult,
    readDetail: boolean,
  ): Promise<string> {
    const reader = upstream.response.body?.getReader();
    if (reader === undefined) {
      upstream.controller.abort();
      upstream.release();
      return "";
    }
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<string>((resolve) => {
      timeout = setTimeout(() => resolve(""), FAILURE_DISPOSAL_TIMEOUT_MS);
    });
    let detail = "";
    try {
      if (!readDetail) return detail;
      return await Promise.race([
        (async () => {
          const decoder = new TextDecoder();
          let bytes = 0;
          while (bytes < MAX_FAILURE_DETAIL_BYTES) {
            const chunk = await reader.read();
            if (chunk.done) break;
            const part = chunk.value.subarray(
              0,
              MAX_FAILURE_DETAIL_BYTES - bytes,
            );
            bytes += part.byteLength;
            detail += decoder.decode(part, { stream: true });
          }
          return (detail + decoder.decode()).trim();
        })().catch(() => detail.trim()),
        deadline,
      ]);
    } finally {
      upstream.controller.abort();
      await Promise.race([reader.cancel().catch(() => undefined), deadline]);
      clearTimeout(timeout);
      upstream.release();
    }
  }

  private async rejectCredential(
    account: Account,
    rejected: AccountSecret,
    signal: AbortSignal,
    apply: () => void,
  ): Promise<void> {
    if (rejected.kind !== "oauth") {
      apply();
      return;
    }
    while (true) {
      signal.throwIfAborted();
      const existing = this.refreshes.get(account.id);
      if (existing !== undefined) {
        await abortable(
          existing.result.then(
            () => undefined,
            () => undefined,
          ),
          signal,
        );
        continue;
      }
      const flight: SecretFlight = {
        kind: "rejection-check",
        result: this.options.accounts
          .readSecret(account.id)
          .then((current) => {
            const backoff = this.refreshBackoffs.get(account.id);
            if (
              !signal.aborted &&
              current.kind === "oauth" &&
              current.accessToken === rejected.accessToken &&
              !(
                backoff !== undefined &&
                backoff.kind !== "proactive" &&
                backoff.accessToken === current.accessToken
              )
            ) {
              apply();
            }
          })
          .finally(() => {
            if (this.refreshes.get(account.id) === flight)
              this.refreshes.delete(account.id);
          }),
      };
      this.refreshes.set(account.id, flight);
      await abortable(flight.result, signal);
      return;
    }
  }

  private async select(
    provider: PoolProvider,
    candidateIds: ReadonlySet<string>,
    attempted: ReadonlySet<string>,
    family: ModelFamily,
    affinityKey: string | null,
    parentAffinityKey: string | null,
    previousAccountId: string | null,
    routing: RoutingAttempt,
    signal: AbortSignal,
    requiredAccount: boolean,
  ): Promise<SelectedAccount | null> {
    const accounts = (await this.options.accounts.list()).sort(
      (left, right) => left.priority - right.priority,
    );
    signal.throwIfAborted();
    const now = this.options.now();
    const { switchThreshold: threshold, accountSelection } =
      this.options.getSettings();
    const reorders = accountSelection !== "stay";
    const isUnattempted = ({ account }: { account: Account }) =>
      candidateIds.has(account.id) && !attempted.has(account.id);
    const { available, usable, accepted, eligible } = this.eligibility(
      accounts,
      provider,
      family,
      threshold,
      now,
      isUnattempted,
    );
    const pinnable = eligible === usable ? usable : accepted;
    const unattempted = eligible.filter(isUnattempted);
    const candidates = unattempted.filter(
      ({ quota }) => quota.heldUntil === null || quota.heldUntil <= now,
    );
    let binding =
      affinityKey === null ? undefined : this.affinityBindings.get(affinityKey);
    const boundAccountId =
      binding !== undefined && now - binding.lastUsedAt < AFFINITY_IDLE_TTL_MS
        ? binding.accountId
        : null;
    const bound =
      boundAccountId !== null
        ? pinnable.find(({ account }) => account.id === boundAccountId)
        : undefined;
    let inherited: (typeof candidates)[number] | undefined;
    if (bound === undefined && parentAffinityKey !== null) {
      const parent = this.affinityBindings.get(parentAffinityKey);
      if (
        parent !== undefined &&
        now - parent.lastUsedAt < AFFINITY_IDLE_TTL_MS
      ) {
        inherited = pinnable.find(
          (candidate) =>
            candidate.account.id === parent.accountId &&
            isUnattempted(candidate),
        );
      }
    }
    let active = this.activeAccounts.get(provider);
    const activeAccount = eligible.find(
      ({ account }) => account.id === active?.accountId,
    );
    const anchorId = previousAccountId ?? boundAccountId ?? active?.accountId;
    const anchorIndex = accounts.findIndex(
      (account) => account.id === anchorId,
    );
    const ordered =
      accountSelection === "stay"
        ? [
            ...accounts.slice(anchorIndex + 1),
            ...accounts.slice(0, anchorIndex + 1),
          ]
        : this.newConversationOrder(accounts, accountSelection, now);
    const next = ordered
      .map((account) =>
        candidates.find((candidate) => candidate.account.id === account.id),
      )
      .find((candidate) => candidate !== undefined);
    const selected =
      bound !== undefined && isUnattempted(bound)
        ? bound
        : (inherited ??
          (!reorders &&
          boundAccountId === null &&
          previousAccountId === null &&
          activeAccount !== undefined &&
          unattempted.includes(activeAccount)
            ? activeAccount
            : next) ??
          null);
    if (selected === null) return null;
    if (routing.active === null)
      routing.pinnedAccountId = boundAccountId ?? inherited?.account.id ?? null;
    if (affinityKey !== null && binding === undefined) {
      binding = { accountId: selected.account.id, lastUsedAt: now };
      this.affinityBindings.set(affinityKey, binding);
    }
    if (binding !== undefined && binding.accountId === selected.account.id) {
      binding.lastUsedAt = now;
      if (affinityKey !== null) {
        this.affinityBindings.delete(affinityKey);
        this.affinityBindings.set(affinityKey, binding);
      }
    }
    while (this.affinityBindings.size > this.options.maxAffinityBindings) {
      const oldest = this.affinityBindings.keys().next();
      if (!oldest.done) {
        this.affinityBindings.delete(oldest.value);
        this.options.affinity.removeBinding(oldest.value);
      }
    }
    if (active === undefined) {
      active = { accountId: selected.account.id };
      if (!requiredAccount) this.activeAccounts.set(provider, active);
    }
    routing.binding ??= binding ?? null;
    routing.active ??= active;
    const familyDetour = (accountId: string | null) =>
      available.some(
        ({ account, quota }) =>
          account.id === accountId &&
          !isPastThreshold(quota, null, threshold, now) &&
          isPastThreshold(quota, family, threshold, now),
      );
    const rebind =
      affinityKey !== null &&
      !familyDetour(boundAccountId) &&
      (bound === undefined ||
        bound.account.id === selected.account.id ||
        (binding === routing.binding && attempted.has(bound.account.id)));
    const advance =
      !requiredAccount &&
      !familyDetour(active.accountId) &&
      (reorders
        ? selected === next
        : activeAccount === undefined ||
          active.accountId === selected.account.id ||
          (active === routing.active && attempted.has(active.accountId)));
    return {
      ...selected,
      keepAffinity:
        requiredAccount || selected.account.id === routing.pinnedAccountId,
      accept: () => {
        if (rebind && this.affinityBindings.get(affinityKey) === binding) {
          const accepted = {
            accountId: selected.account.id,
            lastUsedAt: this.options.now(),
          };
          this.options.affinity.putBinding(affinityKey, accepted);
          this.affinityBindings.delete(affinityKey);
          this.affinityBindings.set(affinityKey, accepted);
        }
        if (advance && this.activeAccounts.get(provider) === active) {
          this.options.affinity.putActiveAccount(provider, selected.account.id);
          this.activeAccounts.set(provider, { accountId: selected.account.id });
        }
      },
    };
  }

  private eligibility(
    accounts: readonly Account[],
    provider: PoolProvider,
    family: ModelFamily | null,
    threshold: number,
    now: number,
    isOpen: (candidate: { account: Account }) => boolean,
  ) {
    const available = accounts
      .filter((account) => account.provider === provider && account.enabled)
      .map((account) => ({
        account,
        quota: this.options.quotas.get(account.id),
      }))
      .filter(
        ({ quota }) => quota.error === null && !isUsageRestricted(quota, now),
      )
      .filter(
        ({ quota }) =>
          !isQuotaExhausted(quota, null, now) || hasExtraUsage(quota),
      );
    const usable = available.filter(
      ({ quota }) =>
        !isQuotaExhausted(quota, family, now) || hasExtraUsage(quota),
    );
    const included = usable.filter(
      ({ quota }) => !isPastThreshold(quota, family, threshold, now),
    );
    const accepted = usable.filter(
      ({ quota }) => !isQuotaExhausted(quota, family, now),
    );
    const eligible =
      [included, accepted].find((tier) =>
        tier.some(
          (candidate) =>
            isOpen(candidate) &&
            (candidate.quota.heldUntil === null ||
              candidate.quota.heldUntil <= now),
        ),
      ) ?? usable;
    return { available, usable, accepted, eligible };
  }

  private coolingDown(accountId: string, now: number): boolean {
    return (this.transientFailures.get(accountId) ?? 0) > now;
  }

  private newConversationOrder(
    accounts: readonly Account[],
    accountSelection: Exclude<AccountSelection, "stay">,
    now: number,
  ): Account[] {
    const conversations = new Map<string, number>();
    if (accountSelection === "spread") {
      for (const live of this.affinityBindings.values()) {
        if (now - live.lastUsedAt >= AFFINITY_IDLE_TTL_MS) continue;
        conversations.set(
          live.accountId,
          (conversations.get(live.accountId) ?? 0) + 1,
        );
      }
    }
    const orderKey = (account: Account): number[] => {
      const quota = this.options.quotas.get(account.id);
      const cooling = this.coolingDown(account.id, now) ? 1 : 0;
      if (accountSelection === "expiring-first")
        return [
          cooling,
          longestWindowResetAt(quota, now) ?? Number.POSITIVE_INFINITY,
        ];
      if (accountSelection === "spread")
        return [
          cooling,
          conversations.get(account.id) ?? 0,
          -longestWindowPace(quota, now),
        ];
      return [cooling];
    };
    return [...accounts].sort((left, right) =>
      compareOrderKeys(orderKey(left), orderKey(right)),
    );
  }

  private async freshSecret(
    account: Account,
    adapter: ProviderAdapter,
    use: SecretUse,
    recover = false,
  ): Promise<AccountSecret> {
    while (true) {
      const existing = this.refreshes.get(account.id);
      if (existing !== undefined) {
        if (existing.kind !== "refresh") {
          await existing.result;
          continue;
        }
        let secret: AccountSecret;
        try {
          secret = await existing.result;
        } catch (error) {
          const current = this.refreshes.get(account.id);
          if (current !== undefined && current !== existing) continue;
          throw error;
        }
        const current = this.refreshes.get(account.id);
        if (current !== undefined && current !== existing) continue;
        const backoff = this.refreshBackoffs.get(account.id);
        if (
          secret.kind === "oauth" &&
          backoff?.accessToken === secret.accessToken &&
          backoff.kind !== "proactive"
        )
          continue;
        if (
          use.kind === "normal" ||
          secret.kind !== "oauth" ||
          secret.accessToken !== use.accessToken ||
          (existing.use.kind === "rejected" &&
            existing.use.accessToken === use.accessToken)
        ) {
          return secret;
        }
        continue;
      }
      const flight: Extract<SecretFlight, { kind: "refresh" }> = {
        kind: "refresh",
        use,
        result: this.options.accounts
          .readSecret(account.id)
          .then(async (secret) => {
            let backoff = this.refreshBackoffs.get(account.id);
            if (
              secret.kind !== "oauth" ||
              backoff?.accessToken !== secret.accessToken
            ) {
              this.refreshBackoffs.delete(account.id);
              backoff = undefined;
            }
            const explicitlyRejected =
              secret.kind === "oauth" &&
              use.kind === "rejected" &&
              secret.accessToken === use.accessToken;
            const forceRefresh =
              recover || explicitlyRejected || backoff?.kind === "rejected";
            if (forceRefresh && secret.kind === "oauth") {
              flight.use = {
                kind: "rejected",
                accessToken: secret.accessToken,
              };
            }
            const rejection =
              secret.kind === "oauth"
                ? await this.options.accounts.rejectedRefresh(
                    account.id,
                    secret.refreshToken,
                  )
                : null;
            const error = this.options.quotas.get(account.id).error;
            if (error !== null && !recover) throw new Error(error);
            if (rejection?.sameToken && !recover && secret.kind === "oauth") {
              if (
                !forceRefresh &&
                accessTokenUnexpired(secret, this.options.now())
              )
                return secret;
              throw new OAuthRefreshError(rejection.message);
            }
            if (
              !recover &&
              backoff !== undefined &&
              this.options.now() < backoff.retryAt &&
              (!explicitlyRejected || backoff.kind !== "proactive")
            ) {
              if (
                backoff.kind === "proactive" &&
                !forceRefresh &&
                secret.kind === "oauth" &&
                secret.expiresAt !== null &&
                secret.expiresAt > this.options.now()
              ) {
                return secret;
              }
              throw backoff.error;
            }
            try {
              const result = await adapter.refreshSecret({
                account,
                secret,
                accounts: this.options.accounts,
                quotas: this.options.quotas,
                fetch: this.options.fetch,
                now: this.options.now,
                forceRefresh,
              });
              this.refreshBackoffs.delete(account.id);
              if (result.refreshed) {
                this.options.onOAuthRefresh(
                  account.provider,
                  account.id,
                  "succeeded",
                  `previousExpiresAt=${secret.kind === "oauth" ? secret.expiresAt : null}, expiresAt=${result.secret.kind === "oauth" ? result.secret.expiresAt : null}, forced=${forceRefresh}.`,
                );
                this.setError(account.id, null);
              }
              if (rejection !== null)
                await this.options.accounts.clearRejectedRefresh(account.id);
              return result.secret;
            } catch (error) {
              this.options.onOAuthRefresh(
                account.provider,
                account.id,
                "failed",
                `${error instanceof OAuthRefreshError ? error.message : "Stored credential refresh failed."} expiresAt=${secret.kind === "oauth" ? secret.expiresAt : null}, forced=${forceRefresh}.`,
              );
              if (
                !(error instanceof TransientOAuthRefreshError) ||
                secret.kind !== "oauth"
              ) {
                this.refreshBackoffs.delete(account.id);
                if (
                  error instanceof OAuthRefreshError &&
                  secret.kind === "oauth"
                ) {
                  await this.options.accounts.recordRejectedRefresh(
                    account.id,
                    secret.refreshToken,
                    error.message,
                  );
                  if (
                    !forceRefresh &&
                    accessTokenUnexpired(secret, this.options.now())
                  )
                    return secret;
                }
                throw error;
              }
              const delayMs = Math.min(
                MAX_REFRESH_BACKOFF_MS,
                Math.max(
                  backoff === undefined ? 1_000 : backoff.delayMs * 2,
                  error.retryAfterMs,
                ),
              );
              this.refreshBackoffs.delete(account.id);
              this.refreshBackoffs.set(account.id, {
                kind: forceRefresh ? "rejected" : "proactive",
                accessToken: secret.accessToken,
                retryAt: this.options.now() + delayMs,
                delayMs,
                error,
              });
              while (this.refreshBackoffs.size > MAX_REFRESH_BACKOFFS) {
                const oldest = this.refreshBackoffs.keys().next();
                if (!oldest.done) this.refreshBackoffs.delete(oldest.value);
              }
              if (
                !forceRefresh &&
                secret.expiresAt !== null &&
                secret.expiresAt > this.options.now()
              ) {
                return secret;
              }
              throw error;
            }
          })
          .finally(() => {
            if (this.refreshes.get(account.id) === flight)
              this.refreshes.delete(account.id);
          }),
      };
      this.refreshes.set(account.id, flight);
      return flight.result;
    }
  }

  private async fetchUpstream(
    request: Request,
    body: Uint8Array,
    account: Account,
    secret: AccountSecret,
    adapter: ProviderAdapter,
  ): Promise<UpstreamResult> {
    this.increment(account.id);
    const { controller, release } = this.trackRequest(request, () =>
      this.decrement(account.id),
    );
    try {
      const upstreamBody = new ArrayBuffer(body.byteLength);
      new Uint8Array(upstreamBody).set(body);
      const url = adapter.upstreamUrl(request, this.options.getSettings());
      const headers = adapter.requestHeaders(request.headers, account, secret);
      const response = await this.options
        .fetch(url, {
          method: request.method,
          headers,
          ...(request.method === "GET" || request.method === "HEAD"
            ? {}
            : { body: upstreamBody }),
          signal: controller.signal,
        })
        .catch((cause: unknown) => {
          if (!controller.signal.aborted)
            this.options.onUpstreamError(adapter.provider, cause);
          throw new UpstreamConnectionError("Upstream connection failed.", {
            cause,
          });
        });
      return { response, controller, release };
    } catch (error) {
      release();
      throw error;
    }
  }

  private clientResponse(upstream: UpstreamResult): Response {
    const headers = new Headers();
    for (const [name, value] of upstream.response.headers) {
      if (!DROPPED_RESPONSE_HEADERS.has(name.toLowerCase()))
        headers.append(name, value);
    }
    if (upstream.response.body === null) {
      upstream.release();
      return new Response(null, {
        status: upstream.response.status,
        statusText: upstream.response.statusText,
        headers,
      });
    }
    const reader = upstream.response.body.getReader();
    const eventStream =
      upstream.response.headers
        .get("content-type")
        ?.split(";", 1)[0]
        ?.trim()
        .toLowerCase() === "text/event-stream";
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = await reader.read();
          if (chunk.done) {
            upstream.release();
            controller.close();
          } else controller.enqueue(chunk.value);
        } catch (error) {
          upstream.release();
          if (!eventStream) {
            controller.error(
              error instanceof Error ? error : new Error(String(error)),
            );
            return;
          }
          controller.enqueue(
            new TextEncoder().encode(
              `event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "api_error", message: errorMessage(error) } })}\n\n`,
            ),
          );
          controller.close();
        }
      },
      async cancel() {
        upstream.controller.abort();
        await reader.cancel().catch(() => undefined);
        upstream.release();
      },
    });
    return new Response(body, {
      status: upstream.response.status,
      statusText: upstream.response.statusText,
      headers,
    });
  }

  async retryAvailability(
    provider: PoolProvider,
    family: ModelFamily,
    requiredAccountId: string | null = null,
  ): Promise<RetryAvailability> {
    const parent = this.options.getParentRoute();
    if (parent !== null) {
      if (requiredAccountId !== null)
        return { kind: "unavailable", reason: "source-unavailable" };
      try {
        const response = await this.options.fetch(
          `${parent.baseUrl}/retry-availability?provider=${provider}&family=${family}`,
          {
            headers: { [HUB_TOKEN_HEADER]: parent.token },
            signal: AbortSignal.timeout(2_000),
          },
        );
        if (response.ok)
          return retryAvailabilitySchema.parse(await response.json());
        await response.body?.cancel();
      } catch {
        return { kind: "unavailable", reason: "source-unavailable" };
      }
      return { kind: "unavailable", reason: "source-unavailable" };
    }
    const accounts = (await this.options.accounts.list()).filter(
      (account) =>
        account.provider === provider &&
        (requiredAccountId === null || account.id === requiredAccountId),
    );
    return this.accountAvailability(accounts, family);
  }

  private accountAvailability(
    accounts: readonly Account[],
    family: ModelFamily,
  ): RetryAvailability {
    return this.evaluateAccountAvailability(accounts, family).availability;
  }

  private evaluateAccountAvailability(
    accounts: readonly Account[],
    family: ModelFamily,
  ): { availability: RetryAvailability; quotaExhausted: boolean } {
    const enabled = accounts.filter((account) => account.enabled);
    if (enabled.length === 0) {
      return {
        availability: { kind: "unavailable", reason: "no-enabled-account" },
        quotaExhausted: false,
      };
    }
    const now = this.options.now();
    const resets: number[] = [];
    let unknown = false;
    let usable = 0;
    let quotaExhausted = true;
    for (const account of enabled) {
      const quota = this.options.quotas.get(account.id);
      if (quota.error !== null) continue;
      usable += 1;
      if (isUsageRestricted(quota, now)) {
        unknown = true;
        continue;
      }
      const exhausted =
        isQuotaExhausted(quota, family, now) && !hasExtraUsage(quota);
      if (!exhausted) quotaExhausted = false;
      const resetAt = exhausted ? blockingResetAt(quota, family, now) : now;
      if (resetAt === null) {
        unknown = true;
        continue;
      }
      const availableAt = Math.max(resetAt, quota.heldUntil ?? 0);
      if (availableAt <= now) {
        return { availability: { kind: "ready" }, quotaExhausted: false };
      }
      resets.push(availableAt);
    }
    const availability: RetryAvailability =
      resets.length > 0
        ? { kind: "blocked", retryAt: Math.min(...resets) }
        : {
            kind: "unavailable",
            reason: unknown ? "reset-unknown" : "authentication",
          };
    return {
      availability,
      quotaExhausted: usable > 0 && quotaExhausted,
    };
  }

  private noEligibleResponse(
    accounts: readonly Account[],
    family: ModelFamily,
    adapter: ProviderAdapter,
    requiredAccount = false,
  ): Response {
    if (!accounts.some((account) => account.enabled)) {
      return adapter.errorResponse(
        503,
        requiredAccount
          ? "The selected Account Pooler account is unavailable. No other account was used."
          : "Account Pooler has no enabled account",
      );
    }
    const now = this.options.now();
    const { availability, quotaExhausted } = this.evaluateAccountAvailability(
      accounts,
      family,
    );
    const next =
      availability.kind === "blocked" ? availability.retryAt : undefined;
    const retryAfter = Math.max(
      1,
      Math.ceil(((next ?? now + 1_000) - now) / 1_000),
    );
    const unavailable = requiredAccount
      ? "The selected Account Pooler account is unavailable. No other account was used."
      : "No Account Pooler account is currently eligible.";
    const availabilitySubject = requiredAccount ? "It" : "Next account";
    const message =
      next === undefined
        ? unavailable
        : `${unavailable} ${availabilitySubject} is expected to be available at ${new Date(next).toISOString()} (in ${retryAfter} seconds).`;
    const headers = { "retry-after": String(retryAfter) };
    return quotaExhausted
      ? adapter.quotaExhaustedResponse(message, next ?? null, headers)
      : adapter.errorResponse(429, message, headers);
  }

  private holdUpstreamRejection(
    accountId: string,
    accessToken: string,
    error: TransientOAuthRefreshError,
  ): void {
    this.refreshBackoffs.delete(accountId);
    this.refreshBackoffs.set(accountId, {
      kind: "upstream",
      accessToken,
      retryAt: this.options.now() + UPSTREAM_REJECTION_HOLD_MS,
      delayMs: UPSTREAM_REJECTION_HOLD_MS,
      error,
    });
    while (this.refreshBackoffs.size > MAX_REFRESH_BACKOFFS) {
      const oldest = this.refreshBackoffs.keys().next();
      if (!oldest.done) this.refreshBackoffs.delete(oldest.value);
    }
  }

  private setError(accountId: string, message: string | null): void {
    const quota = this.options.quotas.get(accountId);
    const error = message === null ? null : sliceUtf16Head(message, 1_000);
    if (quota.error === error) return;
    this.options.quotas.put({ ...quota, error });
    this.options.onAccountsChanged();
  }

  private releasePacing(accountId: string, pacing: PacingFlight): void {
    if (this.pacingByAccount.get(accountId) === pacing)
      this.pacingByAccount.delete(accountId);
  }

  private beginProviderTransportAttempt(provider: PoolProvider): {
    probe: TransportBackoff | null;
    retryAfterSeconds: number | null;
  } {
    const backoff = this.transportBackoffs.get(provider);
    if (backoff === undefined) return { probe: null, retryAfterSeconds: null };
    const now = this.options.now();
    if (now < backoff.retryAt) {
      return {
        probe: null,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((backoff.retryAt - now) / 1_000),
        ),
      };
    }
    if (backoff.probing) {
      return { probe: null, retryAfterSeconds: 1 };
    }
    backoff.probing = true;
    return { probe: backoff, retryAfterSeconds: null };
  }

  private releaseProviderTransportProbe(
    provider: PoolProvider,
    probe: TransportBackoff | null,
  ): void {
    if (probe !== null && this.transportBackoffs.get(provider) === probe) {
      probe.probing = false;
    }
  }

  private recordHostUnreachable(
    provider: PoolProvider,
    probe: TransportBackoff | null,
  ): number {
    const now = this.options.now();
    const existing = this.transportBackoffs.get(provider);
    if (
      existing !== undefined &&
      existing !== probe &&
      !existing.probing &&
      now < existing.retryAt
    ) {
      return Math.max(1, Math.ceil((existing.retryAt - now) / 1_000));
    }
    const delayMs =
      existing === undefined
        ? TRANSPORT_BACKOFF_INITIAL_MS
        : Math.min(existing.delayMs * 2, TRANSPORT_BACKOFF_MAX_MS);
    this.transportBackoffs.set(provider, {
      retryAt: now + delayMs,
      delayMs,
      probing: false,
    });
    return Math.max(1, Math.ceil(delayMs / 1_000));
  }

  private clearProviderTransportBackoff(provider: PoolProvider): void {
    this.transportBackoffs.delete(provider);
  }

  private adapter(provider: PoolProvider): ProviderAdapter {
    const adapter = this.options.adapters.get(provider);
    if (adapter === undefined)
      throw new Error(`Missing ${provider} Account Pooler adapter.`);
    return adapter;
  }

  private increment(accountId: string): void {
    this.inFlightByAccount.set(
      accountId,
      (this.inFlightByAccount.get(accountId) ?? 0) + 1,
    );
  }

  private decrement(accountId: string): void {
    const next = Math.max(0, (this.inFlightByAccount.get(accountId) ?? 1) - 1);
    if (next === 0) this.inFlightByAccount.delete(accountId);
    else this.inFlightByAccount.set(accountId, next);
    if (this.inFlightCount() !== 0) return;
    for (const resolve of this.drainWaiters) resolve();
    this.drainWaiters.clear();
  }

  private inFlightCount(): number {
    let total = 0;
    for (const count of this.inFlightByAccount.values()) total += count;
    return total;
  }
}

export function createHub(options: {
  accounts: AccountStore;
  quotas: QuotaStore;
  affinity: PoolAffinityStore;
  hubTokens: HubTokenStore;
  getSettings: () => AccountPoolConfig;
  fetch?: typeof fetch;
  now?: () => number;
  refreshUrl?: string;
  codexRefreshUrl?: string;
  codexUsageUrl?: string;
  usageUrl?: string;
  profileUrl?: string;
  drainTimeoutMs?: number;
  maxAffinityBindings?: number;
  getParentRoute?: () => ParentPool | null;
  threadRouting?: HubOptions["threadRouting"];
  onAccountsChanged?: () => void;
  onUpstreamError?: (provider: PoolProvider, error: unknown) => void;
  onOAuthRefresh?: HubOptions["onOAuthRefresh"];
}): AccountPoolHub {
  const adapters: ReadonlyMap<PoolProvider, ProviderAdapter> = new Map([
    [
      "claude",
      createClaudeAdapter({
        refreshUrl: options.refreshUrl ?? DEFAULT_REFRESH_URL,
        usageUrl: options.usageUrl ?? DEFAULT_USAGE_URL,
        profileUrl: options.profileUrl ?? DEFAULT_PROFILE_URL,
      }),
    ],
    [
      "codex",
      createCodexAdapter({
        refreshUrl: options.codexRefreshUrl ?? DEFAULT_CODEX_REFRESH_URL,
        usageUrl: options.codexUsageUrl ?? DEFAULT_CODEX_USAGE_URL,
      }),
    ],
  ]);
  return new AccountPoolHub({
    accounts: options.accounts,
    quotas: options.quotas,
    affinity: options.affinity,
    maxAffinityBindings: options.maxAffinityBindings ?? MAX_AFFINITY_BINDINGS,
    hubTokens: options.hubTokens,
    getSettings: options.getSettings,
    adapters,
    fetch: options.fetch ?? fetch,
    now: options.now ?? Date.now,
    drainTimeoutMs: options.drainTimeoutMs ?? 60_000,
    getParentRoute: options.getParentRoute ?? (() => null),
    threadRouting: options.threadRouting ?? null,
    onAccountsChanged: options.onAccountsChanged ?? (() => {}),
    onUpstreamError: options.onUpstreamError ?? (() => {}),
    onOAuthRefresh: options.onOAuthRefresh ?? (() => {}),
  });
}

function isModelRequest(request: Request): boolean {
  return (
    request.method === "POST" &&
    !new URL(request.url).pathname.endsWith("/count_tokens")
  );
}

function readBearer(value: string | null): string | null {
  if (value === null) return null;
  return /^Bearer\s+(.+)$/iu.exec(value)?.[1] ?? null;
}

function accessTokenUnexpired(
  secret: Extract<AccountSecret, { kind: "oauth" }>,
  now: number,
): boolean {
  return secret.expiresAt === null || secret.expiresAt > now;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function transientRetryDelay(
  retries: number,
  retryAfter: string | null,
  now: number,
): number | null {
  const backoffMs = TRANSIENT_RETRY_DELAYS_MS[retries];
  if (backoffMs === undefined) return null;
  const delayMs =
    retryAfter === null ? backoffMs : retryAfterMilliseconds(retryAfter, now);
  return delayMs <= MAX_INLINE_HOLD_MS ? delayMs : null;
}

function waitForDelay(
  milliseconds: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    timeout.unref();
    const abort = () => {
      clearTimeout(timeout);
      resolve();
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    operation.then(
      (result) => {
        signal.removeEventListener("abort", abort);
        resolve(result);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}
