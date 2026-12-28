import type { Client, Storage, Threads } from "@get-bb/plugin";
import { REQUIRED_PROVIDER_ROUTE_METADATA_KEY } from "@get-bb/plugin/experimental";
import { Refusal } from "@get-bb/plugin/server";
import { z } from "zod";
import { providerSchema, type PoolProvider } from "./contracts.js";
import type { AccountStore, RoutingStore } from "./store.js";
import {
  prepareThreadSchema,
  startAccountThreadSchema,
  switchThreadAccountSchema,
  THREAD_ACCOUNT_METADATA_KEY,
  threadAccountBindingSchema,
  threadAccountServingSchema as servingSchema,
  type ThreadAccountBinding,
  type ThreadAccountMetadata,
  type ThreadAccountRoute,
  type ThreadAccountServing,
} from "./thread-contract.js";

export const REQUIRED_ACCOUNT_ENV = "BB_ACCOUNT_POOL_REQUIRED_ACCOUNT_ID";

const ROUTE_ENV: Record<PoolProvider, string[]> = {
  claude: [
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_CUSTOM_HEADERS",
  ],
  codex: ["CODEX_OPENAI_BASE_URL", "CODEX_POOL_AUTH_TOKEN"],
};

const contributionSchema = z
  .object({ hostId: z.string().min(1), parent: z.boolean() })
  .strict();
const identityEventSchema = z.object({ providerThreadId: z.string().min(1) });
const MAX_UNCLAIMED_SESSIONS = 256;

const refuse = (message: string) => new Refusal({ code: "conflict", message });

export function poolProviderId(provider: PoolProvider): string {
  return provider === "claude" ? "claude-code" : "codex";
}

export function poolProvider(providerId: string): PoolProvider | null {
  return providerId === "claude-code"
    ? "claude"
    : providerId === "codex"
      ? "codex"
      : null;
}

export type ThreadRequestRoute =
  | { allowed: true; binding: ThreadAccountBinding | null }
  | { allowed: false; status: 403 | 409; message: string };

export class ThreadAccountRouting {
  private readonly recordings = new Map<string, Promise<void>>();
  private readonly deleted = new Set<string>();
  private readonly sessions = new Map<
    string,
    { hostId: string; accountId: string }
  >();

  constructor(
    private readonly ctx: {
      readonly threads: Client<typeof Threads>;
      readonly storage: Client<typeof Storage>;
      readonly log: { warn(message: string): void };
    },
    private readonly accounts: Pick<AccountStore, "get">,
    private readonly routing: Pick<
      RoutingStore,
      "isBypassed" | "isProviderEnabled"
    >,
    private readonly proxyingParent: () => boolean,
    private readonly changed: (threadId: string) => void,
    private readonly now: () => number = Date.now,
  ) {}

  async binding(threadId: string): Promise<ThreadAccountBinding | null> {
    const metadata = await this.ctx.threads.metadata.get(threadId);
    const value = metadata[THREAD_ACCOUNT_METADATA_KEY];
    return value === undefined || value === null
      ? null
      : threadAccountBindingSchema.parse(value);
  }

  async prepare(
    input: z.infer<typeof prepareThreadSchema>,
  ): Promise<ThreadAccountMetadata> {
    const { accountId, providerId } = prepareThreadSchema.parse(input);
    const account = await this.accounts.get(accountId);
    if (account === null || !account.enabled)
      throw refuse("The selected Account Pooler account is unavailable.");
    if (poolProviderId(account.provider) !== providerId)
      throw refuse(
        "The selected account does not match the thread's provider.",
      );
    if (!(await this.routing.isProviderEnabled(account.provider)))
      throw refuse("Account Pooler routing is disabled for this provider.");
    if (this.proxyingParent())
      throw refuse(
        "The parent pool does not expose selectable accounts. Start an ordinary pooled thread or use an isolated pool.",
      );
    return {
      [THREAD_ACCOUNT_METADATA_KEY]: {
        provider: account.provider,
        accountId: account.id,
      },
      [REQUIRED_PROVIDER_ROUTE_METADATA_KEY]: {
        providerId,
        marker: { name: REQUIRED_ACCOUNT_ENV, value: account.id },
        requiredEnv: ROUTE_ENV[account.provider],
      },
    };
  }

  async start(
    input: z.infer<typeof startAccountThreadSchema>,
  ): Promise<{ threadId: string }> {
    const { accountId, projectId, prompt, model, environmentId } =
      startAccountThreadSchema.parse(input);
    const account = await this.accounts.get(accountId);
    if (account === null)
      throw refuse("The selected Account Pooler account is unavailable.");
    const providerId = poolProviderId(account.provider);
    const metadata = await this.prepare({ accountId, providerId });
    const thread = await this.ctx.threads.spawn({
      projectId,
      providerId,
      prompt,
      ...(model === undefined ? {} : { model }),
      executionInputSources: {
        providerId: "explicit",
        ...(model === undefined ? {} : { model: "explicit" as const }),
      },
      environment:
        environmentId === undefined
          ? { type: "project-default" }
          : { type: "reuse", environmentId },
      pluginMetadata: metadata,
    });
    return { threadId: thread.id };
  }

  async switchAccount(
    input: z.infer<typeof switchThreadAccountSchema>,
  ): Promise<ThreadAccountRoute> {
    const { threadId, accountId } = switchThreadAccountSchema.parse(input);
    const thread = await this.ctx.threads.get(threadId);
    if (thread.status !== "idle" && thread.status !== "error")
      throw refuse(
        "Wait for this reply to finish, or stop it, before switching accounts.",
      );
    if (await this.routing.isBypassed(threadId))
      throw refuse(
        "This thread bypasses Account Pooler. Turn the bypass off before switching accounts.",
      );
    const account = await this.accounts.get(accountId);
    if (
      account !== null &&
      poolProviderId(account.provider) !== thread.providerId
    )
      throw refuse(
        "A thread cannot change provider. Start a new thread on that account and continue from this one.",
      );
    const metadata = await this.prepare({
      accountId,
      providerId: thread.providerId,
    });
    await this.ctx.threads.metadata.update(threadId, { set: metadata });
    this.changed(threadId);
    return this.get(threadId);
  }

  async contributed(
    threadId: string,
    provider: PoolProvider,
    hostId: string,
  ): Promise<void> {
    await this.ctx.storage.kv.set(this.key("route", threadId, provider), {
      hostId,
      parent: this.proxyingParent(),
    });
  }

  async resolveRequest(
    threadId: string,
    provider: PoolProvider,
    hostId: string,
  ): Promise<ThreadRequestRoute> {
    const contribution = contributionSchema
      .nullable()
      .parse(
        (await this.ctx.storage.kv.get(
          this.key("route", threadId, provider),
        )) ?? null,
      );
    if (contribution?.hostId !== hostId)
      return {
        allowed: false,
        status: 403,
        message: "This machine has no Account Pooler route for that thread.",
      };
    const binding = await this.binding(threadId);
    if (binding === null)
      return {
        allowed: false,
        status: 409,
        message:
          "This thread has no selected Account Pooler account. No other account was used.",
      };
    if (binding.provider !== provider)
      return {
        allowed: false,
        status: 409,
        message: "The selected account does not match this provider.",
      };
    if (
      this.proxyingParent() ||
      !(await this.routing.isProviderEnabled(provider)) ||
      (await this.routing.isBypassed(threadId))
    )
      return {
        allowed: false,
        status: 409,
        message:
          "Routing for the selected account is unavailable. No other account was used.",
      };
    return { allowed: true, binding };
  }

  async served(
    threadId: string,
    serving: Omit<
      ThreadAccountServing,
      "observedAt" | "previousAccountId" | "switchedAt"
    >,
  ): Promise<void> {
    const key = this.key("served", threadId, serving.provider);
    const observedAt = this.now();
    const previousRecording = this.recordings.get(key) ?? Promise.resolve();
    const recording = previousRecording
      .then(async () => {
        if (this.deleted.has(threadId)) return;
        const previous = servingSchema
          .nullable()
          .parse((await this.ctx.storage.kv.get(key)) ?? null);
        const changed =
          previous !== null && previous.accountId !== serving.accountId;
        await this.ctx.storage.kv.set(key, {
          ...serving,
          observedAt,
          previousAccountId: changed
            ? previous.accountId
            : (previous?.previousAccountId ?? null),
          switchedAt: changed ? observedAt : (previous?.switchedAt ?? null),
        });
        this.changed(threadId);
      })
      .catch(() => {
        this.ctx.log.warn(
          "Account Pooler could not record a thread's serving account.",
        );
      });
    this.recordings.set(key, recording);
    await recording;
    if (this.recordings.get(key) === recording) this.recordings.delete(key);
  }

  sessionServed(
    provider: PoolProvider,
    affinityId: string,
    serving: { hostId: string; accountId: string },
  ): void {
    const key = `${provider}:${affinityId}`;
    this.sessions.delete(key);
    this.sessions.set(key, serving);
    if (this.sessions.size <= MAX_UNCLAIMED_SESSIONS) return;
    for (const oldest of this.sessions.keys()) {
      this.sessions.delete(oldest);
      break;
    }
  }

  async claimSession(thread: {
    id: string;
    providerId: string;
  }): Promise<void> {
    const provider = poolProvider(thread.providerId);
    if (provider === null || this.sessions.size === 0) return;
    const events = await this.ctx.threads.events.list(thread.id, {
      types: ["thread/identity"],
      order: "desc",
      limit: "1",
    });
    const identity = identityEventSchema.safeParse(events[0]?.data);
    if (!identity.success) return;
    const key = `${provider}:session:${identity.data.providerThreadId}`;
    const serving = this.sessions.get(key);
    if (serving === undefined) return;
    this.sessions.delete(key);
    if ((await this.binding(thread.id)) !== null) return;
    await this.served(thread.id, {
      provider,
      ...serving,
      requestedAccountId: null,
    });
  }

  async forget(threadId: string): Promise<void> {
    this.deleted.add(threadId);
    for (const provider of providerSchema.options) {
      const served = this.key("served", threadId, provider);
      await this.recordings.get(served);
      await this.ctx.storage.kv.delete(served);
      await this.ctx.storage.kv.delete(this.key("route", threadId, provider));
    }
  }

  async get(threadId: string): Promise<ThreadAccountRoute> {
    const thread = await this.ctx.threads.get(threadId);
    const provider = poolProvider(thread.providerId);
    const binding = await this.binding(threadId);
    if (provider === null)
      return {
        threadId,
        providerId: thread.providerId,
        binding,
        route: "unsupported",
        lastServed: null,
      };
    const contribution = contributionSchema
      .nullable()
      .parse(
        (await this.ctx.storage.kv.get(
          this.key("route", threadId, provider),
        )) ?? null,
      );
    const routed =
      contribution !== null ||
      (binding === null &&
        (await this.ctx.storage.kv.get(`retry-route:${threadId}`)) ===
          provider);
    const lastServed = servingSchema
      .nullable()
      .parse(
        (await this.ctx.storage.kv.get(
          this.key("served", threadId, provider),
        )) ?? null,
      );
    const direct =
      (await this.routing.isBypassed(threadId)) ||
      !(await this.routing.isProviderEnabled(provider));
    const boundAccount =
      binding === null ? null : await this.accounts.get(binding.accountId);
    const unavailable =
      binding !== null &&
      (direct ||
        this.proxyingParent() ||
        binding.provider !== provider ||
        boundAccount?.enabled !== true);
    return {
      threadId,
      providerId: thread.providerId,
      binding,
      route: unavailable
        ? "unavailable"
        : direct
          ? "direct"
          : !routed
            ? "unconfirmed"
            : this.proxyingParent()
              ? "parent"
              : "pool",
      lastServed,
    };
  }

  private key(
    kind: "route" | "served",
    threadId: string,
    provider: PoolProvider,
  ): string {
    return `thread-${kind}:${provider}:${z.string().min(1).parse(threadId)}`;
  }
}
