import { definePlugin, deny, doc, fail, threads } from "@bb-box/agents-plugin";
import type {
  TrustedDatabase,
  TrustedServerApi,
} from "@bb-box/agents-plugin/trusted";
import {
  checkAddress,
  guardedFetch,
  withTimeout,
} from "@bb-box/agents-runtime";
import { readConfig } from "@bb-box/agents-server";
import {
  type ApiToken,
  type Delivery,
  MAX_TOKENS,
  MAX_WEBHOOKS,
  TOKEN_PREFIX,
  tokens,
  type Webhook,
  WEBHOOK_EVENTS,
  type WebhookEvent,
  webhooks,
} from "./contract.ts";
import { hmacHex, randomToken, sha256 } from "./signing.ts";

export type RemoteOptions = {
  /** How long to wait before each new attempt at a failed delivery. After the last: given up. */
  retryDelaysMs?: readonly number[];
  /** How long a receiver has to answer. */
  timeoutMs?: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;
/** A token's last use is written at most this often: it is for people to look at, not a log. */
const LAST_USED_EVERY_MS = 60_000;
const DELIVERIES_KEPT = 50;
/** This many failures in a row and a webhook is switched off, to stop calling a dead address. */
const FAILURES_UNTIL_DISABLED = 20;

type TokenRow = {
  id: string;
  user_id: string;
  name: string;
  scope: string;
  created_at: number;
  expires_at: number | null;
  last_used_at: number | null;
};
const TOKEN_COLUMNS =
  "id, user_id, name, scope, created_at, expires_at, last_used_at";
const toToken = (row: TokenRow): ApiToken => ({
  id: row.id,
  name: row.name,
  scope: row.scope === "write" ? "write" : "read",
  createdBy: row.user_id,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  lastUsedAt: row.last_used_at,
});

type StoredHook = Webhook & {
  /** Kept, unlike a token's: every delivery is signed with it. */
  secret: string;
  /** Deliveries that failed since the last one that arrived. */
  failures: number;
};
type StoredDelivery = Delivery & {
  webhookId: string;
  /** The exact bytes to send, kept until the delivery arrives or is given up on. */
  body?: string;
  /** When to try next. While an attempt is in flight this is when to take it for lost. */
  nextAt?: number;
};

const HooksDoc = doc("remote.webhooks", () => ({
  hooks: {} as Record<string, StoredHook>,
}));
const DeliveriesDoc = doc("remote.deliveries", () => ({
  items: [] as StoredDelivery[],
}));

const shownHook = ({
  secret: _secret,
  failures: _failures,
  ...hook
}: StoredHook): Webhook => hook;
const shownDelivery = (item: StoredDelivery): Delivery => ({
  id: item.id,
  event: item.event,
  at: item.at,
  status: item.status,
  attempts: item.attempts,
  ...(item.error === undefined ? {} : { error: item.error }),
});
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

function implementTokens(bb: TrustedServerApi, db: TrustedDatabase): void {
  const isOwner = (role: string) => role !== "member";
  /** A token cannot make, list or revoke tokens, whatever door the call came through. */
  const notByToken = (caller: { token?: unknown; via: readonly string[] }) => {
    if (
      caller.token !== undefined ||
      caller.via.some((step) => step.startsWith("token:"))
    ) {
      deny("API tokens cannot be managed with an API token");
    }
  };

  bb.implement(tokens.create, async (input, { caller }) => {
    notByToken(caller);
    const { user } = caller;
    if (user === null) return fail("invalid", "Only a person has tokens");
    const held = await db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM agents_api_tokens WHERE user_id = ?",
      user,
    );
    if ((held?.n ?? 0) >= MAX_TOKENS) {
      fail(
        "conflict",
        `You already have ${MAX_TOKENS} tokens here. Revoke one first.`,
      );
    }
    const now = bb.now();
    const secret = TOKEN_PREFIX + randomToken();
    const row: TokenRow = {
      id: `tok_${randomToken(9)}`,
      user_id: user,
      name: input.name.trim() || "Token",
      scope: input.scope,
      created_at: now,
      expires_at:
        input.expiresInDays === undefined
          ? null
          : now + input.expiresInDays * DAY_MS,
      last_used_at: null,
    };
    await db.run(
      `INSERT INTO agents_api_tokens (id, token_hash, user_id, name, scope, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      row.id,
      await sha256(secret),
      row.user_id,
      row.name,
      row.scope,
      row.created_at,
      row.expires_at,
    );
    bb.changed(tokens.list);
    return { token: toToken(row), secret };
  });

  bb.implement(tokens.list, async (_input, { caller }) => {
    notByToken(caller);
    const rows = await db.all<TokenRow>(
      `SELECT ${TOKEN_COLUMNS} FROM agents_api_tokens
        WHERE user_id = ? OR ? = 1 ORDER BY created_at`,
      caller.user ?? "",
      isOwner(caller.role) ? 1 : 0,
    );
    return { tokens: rows.map(toToken) };
  });

  bb.implement(tokens.revoke, async ({ tokenId }, { caller }) => {
    notByToken(caller);
    const row = await db.get<TokenRow>(
      `SELECT ${TOKEN_COLUMNS} FROM agents_api_tokens WHERE id = ?`,
      tokenId,
    );
    if (
      row === undefined ||
      (row.user_id !== caller.user && !isOwner(caller.role))
    ) {
      return fail("not_found", "There is no such token");
    }
    await db.run("DELETE FROM agents_api_tokens WHERE id = ?", row.id);
    bb.changed(tokens.list);
    return { ok: true };
  });

  bb.implement(tokens.resolve, async ({ secret }) => {
    if (!secret.startsWith(TOKEN_PREFIX)) return null;
    const row = await db.get<TokenRow>(
      `SELECT ${TOKEN_COLUMNS} FROM agents_api_tokens WHERE token_hash = ?`,
      await sha256(secret),
    );
    const now = bb.now();
    if (row === undefined || (row.expires_at !== null && row.expires_at <= now))
      return null;
    if (
      row.last_used_at === null ||
      now - row.last_used_at > LAST_USED_EVERY_MS
    ) {
      await db.run(
        "UPDATE agents_api_tokens SET last_used_at = ? WHERE id = ?",
        now,
        row.id,
      );
    }
    return {
      tokenId: row.id,
      userId: row.user_id,
      scope: row.scope === "write" ? ("write" as const) : ("read" as const),
    };
  });
}

export function createRemotePlugin(options: RemoteOptions = {}) {
  const delays = options.retryDelaysMs ?? [30_000, 120_000, 600_000];
  const timeoutMs = options.timeoutMs ?? 10_000;
  /** An attempt that has not been heard of for this long died with its actor, and is made again. */
  const leaseMs = timeoutMs + 5_000;

  return definePlugin({
    manifest: {
      id: "remote",
      name: "API tokens and webhooks",
      description:
        "How a program on your own server works with Agents: it calls in with a scoped API token, and is told what happens by signed webhooks.",
    },
    contracts: [tokens, webhooks],
    server(bb: TrustedServerApi) {
      if (bb.realm === "app" && bb.db !== null) implementTokens(bb, bb.db);

      // Webhooks are the server's, kept in its store.
      const store = bb.store;
      if (bb.realm !== "store" || store === null || store.person !== null)
        return;
      const allowPrivate = readConfig(bb.env).allowPrivateHosts;
      // Checked again at every delivery, and at every redirect: a name can come to point inside.
      const send = guardedFetch(
        (input, init) => fetch(input, init),
        allowPrivate,
      );
      const hooks = store.doc(HooksDoc);
      const deliveries = store.doc(DeliveriesDoc);

      const find = async (webhookId: string): Promise<StoredHook> => {
        const state = await hooks.get();
        const hook = Object.hasOwn(state.hooks, webhookId)
          ? state.hooks[webhookId]
          : undefined;
        if (hook === undefined)
          return fail("not_found", "There is no such webhook");
        return hook;
      };

      /** One attempt. The signal is this request's own: one is never used twice. */
      const post = async (
        hook: StoredHook,
        item: StoredDelivery,
      ): Promise<string | null> => {
        const body = item.body ?? "";
        const t = Math.floor(bb.now() / 1000);
        try {
          const signature = await hmacHex(hook.secret, `${t}.${body}`);
          return await withTimeout(timeoutMs, async (signal) => {
            const response = await send(hook.url, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "user-agent": "agents-webhooks",
                "x-agents-event": item.event,
                "x-agents-delivery": item.id,
                "x-agents-signature": `t=${t},v1=${signature}`,
              },
              body,
              signal,
            });
            await response.body?.cancel().catch(() => undefined);
            return response.ok
              ? null
              : `The receiver answered ${response.status}`;
          });
        } catch (error) {
          return messageOf(error).slice(0, 300);
        }
      };

      /**
       * Send everything that is due. Each delivery is first taken in the document, so that the
       * alarm and a call that arrive together do not both send it, and so that one whose actor
       * was unloaded in the middle is found again once its lease has run out.
       */
      const flush = async (only?: string): Promise<void> => {
        const now = bb.now();
        let taken: string[] = [];
        await deliveries.update((state) => {
          taken = [];
          for (const item of state.items) {
            if (item.status !== "pending" || (item.nextAt ?? 0) > now) continue;
            if (only !== undefined && item.id !== only) continue;
            item.nextAt = now + leaseMs;
            item.attempts += 1;
            taken.push(item.id);
          }
        });
        if (taken.length === 0) return;
        const known = (await hooks.get()).hooks;
        const current = (await deliveries.get()).items;
        const results = await Promise.all(
          taken.map(async (id) => {
            const item = current.find((entry) => entry.id === id);
            const hook = item !== undefined ? known[item.webhookId] : undefined;
            // Its webhook was removed while it waited.
            if (item === undefined || hook === undefined)
              return { id, hookId: null, error: null };
            return { id, hookId: hook.id, error: await post(hook, item) };
          }),
        );
        const after = bb.now();
        await deliveries.update((state) => {
          for (const { id, hookId, error } of results) {
            const item = state.items.find((entry) => entry.id === id);
            if (item === undefined) continue;
            if (hookId === null) {
              state.items.splice(state.items.indexOf(item), 1);
            } else if (error === null) {
              item.status = "delivered";
              delete item.error;
              delete item.body;
              delete item.nextAt;
            } else {
              item.error = error;
              const delay = delays[item.attempts - 1];
              if (delay === undefined) {
                item.status = "failed";
                delete item.body;
                delete item.nextAt;
              } else {
                item.nextAt = after + delay;
              }
            }
          }
        });
        let disabled: string[] = [];
        await hooks.update((state) => {
          disabled = [];
          for (const { id, hookId, error } of results) {
            const hook = hookId !== null ? state.hooks[hookId] : undefined;
            if (hook === undefined) continue;
            hook.last = {
              at: after,
              status: error === null ? "delivered" : "failed",
            };
            // One that arrives shows the address is alive again, and switches it back on.
            hook.failures = error === null ? 0 : hook.failures + 1;
            if (error === null) hook.disabled = false;
            else if (
              hook.failures >= FAILURES_UNTIL_DISABLED &&
              !hook.disabled
            ) {
              hook.disabled = true;
              disabled.push(hook.id);
            }
            void id;
          }
        });
        if (disabled.length > 0) {
          // Nothing more is tried for a webhook that was switched off.
          await deliveries.update((state) => {
            for (const item of state.items) {
              if (
                item.status !== "pending" ||
                !disabled.includes(item.webhookId)
              )
                continue;
              item.status = "failed";
              item.error =
                "The webhook was switched off after too many failures";
              delete item.body;
              delete item.nextAt;
            }
          });
        }
        bb.changed(webhooks.list);
        bb.changed(webhooks.deliveries);
      };

      /** Write a delivery down for each webhook given. Sending is `flush`'s. */
      const enqueue = async (
        targets: readonly StoredHook[],
        event: WebhookEvent,
        data: Record<string, unknown>,
      ): Promise<StoredDelivery[]> => {
        const at = bb.now();
        const made = targets.map((hook): StoredDelivery => {
          const id = `evt_${randomToken(12)}`;
          return {
            id,
            webhookId: hook.id,
            event,
            at,
            status: "pending",
            attempts: 0,
            body: JSON.stringify({ id, event, at, data }),
            nextAt: at,
          };
        });
        await deliveries.update((state) => {
          for (const item of made) {
            if (state.items.some((entry) => entry.id === item.id)) continue;
            state.items.push(item);
            // Each webhook keeps its newest few; the oldest go first, sent or not.
            const mine = state.items.filter(
              (entry) => entry.webhookId === item.webhookId,
            );
            const drop = mine.slice(
              0,
              Math.max(0, mine.length - DELIVERIES_KEPT),
            );
            // Taken out in place: assigning a filtered list stores all of it again.
            for (const entry of drop)
              state.items.splice(state.items.indexOf(entry), 1);
          }
        });
        return made;
      };

      /**
       * Tell the webhooks that asked for an event. It runs after whatever caused the event, as
       * the plugin: a receiver that is slow or down never holds up or fails a thread.
       */
      const announce = (
        event: WebhookEvent,
        data: () => Promise<Record<string, unknown> | null>,
      ) =>
        bb.background(async () => {
          try {
            const wanted = Object.values((await hooks.get()).hooks).filter(
              (hook) =>
                !hook.disabled &&
                (hook.events.includes("*") || hook.events.includes(event)),
            );
            if (wanted.length === 0) return;
            const payload = await data();
            if (payload === null) return;
            await enqueue(wanted, event, payload);
            await flush();
          } catch (error) {
            bb.log.error("remote: a webhook event was lost", {
              event,
              error: messageOf(error),
            });
          }
        });

      bb.on(threads.created, ({ threadId }) =>
        announce("thread.created", async () => {
          const thread = await bb.call(threads.get, { threadId });
          if (thread.private) return null;
          const { id, title, kind, createdBy } = thread;
          return { id, title, kind, createdBy };
        }),
      );
      bb.on(threads.idle, ({ threadId }) =>
        announce("thread.status", async () => {
          const thread = await bb.call(threads.get, { threadId });
          if (thread.private || thread.status === "working") return null;
          const status =
            thread.status === "idle"
              ? "done"
              : thread.status === "error"
                ? "failed"
                : "waiting";
          return { id: thread.id, title: thread.title, status };
        }),
      );

      bb.wake({
        tick: () =>
          flush().catch((error) =>
            bb.log.error("remote: ", { error: messageOf(error) }),
          ),
        next: async () => {
          let next: number | null = null;
          for (const item of (await deliveries.get()).items) {
            if (item.status !== "pending" || item.nextAt === undefined)
              continue;
            if (next === null || item.nextAt < next) next = item.nextAt;
          }
          return next;
        },
      });

      bb.implement(webhooks.create, async (input, { caller }) => {
        let url: URL;
        try {
          url = checkAddress(input.url.trim(), allowPrivate);
        } catch (error) {
          return fail("invalid", messageOf(error));
        }
        if (
          url.protocol !== "https:" &&
          !(allowPrivate && url.protocol === "http:")
        ) {
          fail("invalid", "A webhook's address must be https");
        }
        const events = [...new Set(input.events)];
        const offered: readonly string[] = WEBHOOK_EVENTS;
        const unknown = events.find(
          (event) => event !== "*" && !offered.includes(event),
        );
        if (unknown !== undefined) {
          fail(
            "invalid",
            `There is no event "${unknown}". Events: ${offered.join(", ")}, *`,
          );
        }
        const hook: StoredHook = {
          id: `wh_${randomToken(9)}`,
          name: input.name.trim() || "Webhook",
          url: url.toString(),
          events,
          createdBy: caller.user,
          createdAt: bb.now(),
          disabled: false,
          last: null,
          secret: `whsec_${randomToken()}`,
          failures: 0,
        };
        let full = false;
        await hooks.update((state) => {
          full = Object.keys(state.hooks).length >= MAX_WEBHOOKS;
          if (!full) state.hooks[hook.id] = hook;
        });
        if (full)
          fail("conflict", `There are at most ${MAX_WEBHOOKS} webhooks`);
        bb.changed(webhooks.list);
        return { webhook: shownHook(hook), secret: hook.secret };
      });

      bb.implement(webhooks.list, async () => ({
        webhooks: Object.values((await hooks.get()).hooks)
          .sort((a, b) => a.createdAt - b.createdAt)
          .map(shownHook),
      }));

      bb.implement(webhooks.remove, async ({ webhookId }) => {
        await find(webhookId);
        await hooks.update((state) => void delete state.hooks[webhookId]);
        await deliveries.update((state) => {
          state.items = state.items.filter(
            (item) => item.webhookId !== webhookId,
          );
        });
        bb.changed(webhooks.list);
        return { ok: true };
      });

      bb.implement(webhooks.deliveries, async ({ webhookId }) => {
        await find(webhookId);
        return {
          deliveries: (await deliveries.get()).items
            .filter((item) => item.webhookId === webhookId)
            .map(shownDelivery)
            .reverse(),
        };
      });

      bb.implement(webhooks.test, async ({ webhookId }, { caller }) => {
        const hook = await find(webhookId);
        const [made] = await enqueue([hook], "ping", {
          webhookId,
          by: caller.user,
        });
        await flush(made!.id);
        const now = (await deliveries.get()).items.find(
          (item) => item.id === made!.id,
        );
        return { delivery: shownDelivery(now ?? made!) };
      });
    },
  });
}

export const remotePlugin = createRemotePlugin();
