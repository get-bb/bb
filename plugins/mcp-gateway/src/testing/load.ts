import type { Client } from "@modelcontextprotocol/client";
import { z } from "zod";
import type { View } from "../engine/gateway.js";
import { exposedUri } from "../engine/names.js";
import type { Principal } from "../tokens.js";
import type { FakeServerMode } from "./fake-server.js";
import { createRandom } from "./fuzz.js";
import type { Random } from "./fuzz.js";
import { collectGarbage, createTestRig } from "./harness.js";
import type { TestRig } from "./harness.js";

export interface LoadOptions {
  connections: number;
  toolsPerConnection: number;
  threads: number;
  stormMs: number;
  legacySessions: number;
  upstreamCallers: number;
  subscribers: number;
  updates: number;
  listChanges: number;
  churnMs: number;
  sessionIdleMs: number;
  seed: number;
  maxShortCallP99Ms: number | null;
  maxHeapGrowth: number | null;
  log?: (line: string) => void;
}

export interface MemorySample {
  phase: string;
  heapMb: number;
  externalMb: number;
  rssMb: number;
}

export interface LoadReport {
  shape: { connections: number; tools: number; threads: number };
  listing: { listed: number; duplicates: number; pages: number; ms: number };
  calls: {
    short: number;
    long: number;
    cancelled: number;
    listed: number;
    cancelledUpstream: number;
    errors: Record<string, number>;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
    perSecond: number;
  };
  legacySessions: {
    opened: number;
    refused: number;
    refusal: string;
    openMs: number;
    reopenedAfterIdle: boolean;
  };
  upstreamSessions: {
    callers: number;
    opened: number;
    closed: number;
    open: number;
  };
  fanOut: {
    subscribers: number;
    updates: number;
    delivered: number;
    duplicates: number;
    missing: number;
    heldWhileWatching: number;
    heldAfter: number;
    ms: number;
  };
  listChanged: {
    changes: number;
    clients: number;
    notified: number;
    consistent: boolean;
  };
  churn: { cycles: number; errors: number; withoutTools: string[] };
  memory: {
    samples: MemorySample[];
    baselineMb: number;
    warmMb: number;
    afterStormMb: number;
    steadyGrowth: number;
    finalMb: number;
  };
  failures: string[];
}

export const FULL_LOAD: LoadOptions = {
  connections: 50,
  toolsPerConnection: 40,
  threads: 20,
  stormMs: 60_000,
  legacySessions: 300,
  upstreamCallers: 120,
  subscribers: 20,
  updates: 20,
  listChanges: 200,
  churnMs: 30_000,
  sessionIdleMs: 5_000,
  seed: 85,
  maxShortCallP99Ms: 50,
  maxHeapGrowth: 0.1,
};

const LEGACY_SESSION_CAP = 256;
const UPSTREAM_SESSION_CAP = 64;
const GREETING = "fixture://greeting";

const replySchema = z.looseObject({
  result: z.looseObject({}).optional(),
  error: z.looseObject({ code: z.number(), message: z.string() }).optional(),
});

const toolsPageSchema = z.looseObject({
  tools: z.array(z.looseObject({ name: z.string() })),
  nextCursor: z.string().optional(),
});

const textResultSchema = z.looseObject({
  content: z.array(
    z.looseObject({ type: z.string(), text: z.string().optional() }),
  ),
  isError: z.boolean().optional(),
});

function slugAt(index: number): string {
  return "c" + String(index).padStart(2, "0");
}

function modeAt(index: number): FakeServerMode {
  return index % 4 === 3 ? "legacy" : "modern";
}

function principalOf(index: number): Principal {
  return {
    tokenId: `token-load-${index}`,
    threadId: `thr_load_${index}`,
    projectId: "proj_load",
    hostId: null,
  };
}

function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const at = Math.min(sorted.length - 1, Math.floor(sorted.length * fraction));
  return Math.round((sorted[at] ?? 0) * 100) / 100;
}

async function sample(phase: string): Promise<MemorySample> {
  for (let round = 0; round < 3; round += 1) {
    await collectGarbage();
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  const usage = process.memoryUsage();
  return {
    phase,
    heapMb: Math.round((usage.heapUsed / 1_048_576) * 10) / 10,
    externalMb: Math.round((usage.external / 1_048_576) * 10) / 10,
    rssMb: Math.round((usage.rss / 1_048_576) * 10) / 10,
  };
}

async function rpc(
  rig: TestRig,
  input: {
    view: View;
    principal: Principal;
    method: string;
    params: Record<string, unknown>;
    signal?: AbortSignal;
    capabilities?: Record<string, unknown>;
  },
): Promise<z.infer<typeof replySchema>> {
  const named = input.params.name ?? input.params.uri;
  const response = await rig.gateway.handle(
    new Request("http://gateway.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": input.method,
        ...(typeof named === "string" ? { "mcp-name": named } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: input.method,
        params: {
          ...input.params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": {
              name: "load",
              version: "1.0.0",
            },
            "io.modelcontextprotocol/clientCapabilities":
              input.capabilities ?? {},
          },
        },
      }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    }),
    input.view,
    input.principal,
  );
  const body = await response.text();
  const lines = body
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter((line) => line !== "");
  return replySchema.parse(JSON.parse(lines.at(-1) ?? body));
}

function textOf(reply: z.infer<typeof replySchema>): string {
  if (reply.error !== undefined)
    throw new Error(`error ${reply.error.code}: ${reply.error.message}`);
  const result = textResultSchema.parse(reply.result);
  const text = result.content[0]?.text ?? "";
  if (result.isError === true) throw new Error(`tool error: ${text}`);
  return text;
}

async function listAll(
  rig: TestRig,
  principal: Principal,
): Promise<{ names: string[]; pages: number }> {
  const names: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = toolsPageSchema.parse(
      (
        await rpc(rig, {
          view: { kind: "aggregate" },
          principal,
          method: "tools/list",
          params: cursor === undefined ? {} : { cursor },
        })
      ).result,
    );
    pages += 1;
    names.push(...page.tools.map((tool) => tool.name));
    cursor = page.nextCursor;
  } while (cursor !== undefined && pages < 1_000);
  return { names, pages };
}

function countError(errors: Record<string, number>, error: unknown): void {
  const text = error instanceof Error ? error.message : String(error);
  const key = text.replace(/\d+/gu, "#").slice(0, 120);
  errors[key] = (errors[key] ?? 0) + 1;
}

async function until(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return check();
}

export async function runLoad(options: LoadOptions): Promise<LoadReport> {
  const say = options.log ?? (() => undefined);
  const failures: string[] = [];
  const random: Random = createRandom(options.seed);
  const probe = createTestRig({ servers: { probe: "modern" } });
  const baseTools = (await probe.gateway.listTools(null)).tools.length;
  await probe.close();
  const extra = Math.max(0, options.toolsPerConnection - baseTools);
  const servers: Record<string, FakeServerMode> = {};
  const extraTools: Record<string, number> = {};
  for (let index = 0; index < options.connections; index += 1) {
    servers[slugAt(index)] = modeAt(index);
    extraTools[slugAt(index)] = extra;
  }
  const rig = createTestRig({
    servers,
    extraTools,
    discoverTtlMs: 60_000,
    subscriptions: [slugAt(0), slugAt(3)],
    gateway: {
      sessionIdleMs: options.sessionIdleMs,
      callTimeoutMs: 30_000,
    },
  });
  let cancelledEarlier = 0;
  const cancelledUpstreamSoFar = (): number =>
    cancelledEarlier +
    Object.values(rig.servers).reduce(
      (sum, server) => sum + server.cancelled.length,
      0,
    );
  const trimFixtures = (): void => {
    rig.events.length = 0;
    cancelledEarlier = cancelledUpstreamSoFar();
    for (const server of Object.values(rig.servers)) {
      server.received.length = 0;
      server.cancelled.length = 0;
      server.started.length = 0;
    }
  };
  const settle = async (phase: string): Promise<MemorySample> => {
    trimFixtures();
    return sample(phase);
  };
  const memory: MemorySample[] = [];
  const clients: Client[] = [];
  try {
    const expected = options.connections * (baseTools + extra);
    say(
      `shape: ${options.connections} connections, ${expected} tools, ${options.threads} threads`,
    );

    const listStarted = performance.now();
    const listings = await Promise.all(
      Array.from({ length: options.threads }, (_, index) =>
        listAll(rig, principalOf(index)),
      ),
    );
    const listMs = Math.round(performance.now() - listStarted);
    const first = listings[0] ?? { names: [], pages: 0 };
    const duplicates = first.names.length - new Set(first.names).size;
    for (const listing of listings) {
      if (listing.names.length !== expected) {
        failures.push(
          `a thread listed ${listing.names.length} tools, expected ${expected}`,
        );
        break;
      }
    }
    if (duplicates > 0)
      failures.push(`${duplicates} duplicate tool names in the listing`);
    say(
      `listing: ${options.threads} threads x ${first.pages} pages in ${listMs} ms`,
    );
    memory.push(await settle("after listing"));

    const latencies: number[] = [];
    const errors: Record<string, number> = {};
    const counts = { short: 0, long: 0, cancelled: 0, listed: 0 };
    const cancelledBefore = cancelledUpstreamSoFar();
    const stormStarted = performance.now();
    let nextSample = Date.now() + 10_000;
    const worker = async (
      index: number,
      half: number,
      stormEnds: number,
    ): Promise<void> => {
      const principal = principalOf(index);
      const own = createRandom(options.seed * 7_919 + index * 2 + half);
      while (Date.now() < stormEnds) {
        const slug = slugAt(own.int(0, options.connections - 1));
        const roll = own.int(0, 99);
        try {
          if (roll < 70) {
            const tool =
              extra > 0 && own.bool()
                ? `tool_${String(own.int(0, extra - 1)).padStart(3, "0")}`
                : "echo";
            const started = performance.now();
            const text = textOf(
              await rpc(rig, {
                view: { kind: "aggregate" },
                principal,
                method: "tools/call",
                params: {
                  name: `${slug}__${tool}`,
                  arguments: { text: "load" },
                },
              }),
            );
            latencies.push(performance.now() - started);
            if (!text.endsWith(": load"))
              throw new Error(`unexpected reply ${text}`);
            counts.short += 1;
          } else if (roll < 85) {
            const text = textOf(
              await rpc(rig, {
                view: { kind: "connection", slug },
                principal,
                method: "tools/call",
                params: {
                  name: "slow_count",
                  arguments: {
                    steps: own.int(2, 5),
                    delayMs: own.int(20, 200),
                  },
                },
              }),
            );
            if (!text.startsWith("counted to"))
              throw new Error(`unexpected reply ${text}`);
            counts.long += 1;
          } else if (roll < 92) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), own.int(10, 60));
            try {
              await rpc(rig, {
                view: { kind: "aggregate" },
                principal,
                method: "tools/call",
                params: {
                  name: `${slug}__slow_count`,
                  arguments: { steps: 5, delayMs: 100 },
                },
                signal: controller.signal,
              });
            } catch (error) {
              if (!controller.signal.aborted) throw error;
            } finally {
              clearTimeout(timer);
            }
            counts.cancelled += 1;
          } else {
            const page = toolsPageSchema.parse(
              (
                await rpc(rig, {
                  view: { kind: "connection", slug },
                  principal,
                  method: "tools/list",
                  params: {},
                })
              ).result,
            );
            if (page.tools.length === 0) throw new Error("an empty tools page");
            counts.listed += 1;
          }
        } catch (error) {
          countError(errors, error);
        }
        if (index === 0 && Date.now() >= nextSample) {
          nextSample = Date.now() + 10_000;
          const usage = process.memoryUsage();
          memory.push({
            phase: "during storm, before GC",
            heapMb: Math.round((usage.heapUsed / 1_048_576) * 10) / 10,
            externalMb: Math.round((usage.external / 1_048_576) * 10) / 10,
            rssMb: Math.round((usage.rss / 1_048_576) * 10) / 10,
          });
        }
      }
    };
    let warm: MemorySample | null = null;
    for (const half of [0, 1]) {
      const stormEnds = Date.now() + options.stormMs / 2;
      await Promise.all(
        Array.from({ length: options.threads }, (_, index) =>
          worker(index, half, stormEnds),
        ),
      );
      if (half === 0) {
        warm = await settle("after the first half of the storm (warm)");
        memory.push(warm);
      }
    }
    const stormSeconds = (performance.now() - stormStarted) / 1_000;
    await new Promise((resolve) => setTimeout(resolve, 300));
    const cancelledUpstream = cancelledUpstreamSoFar() - cancelledBefore;
    latencies.sort((a, b) => a - b);
    const calls = {
      ...counts,
      cancelledUpstream,
      errors,
      p50Ms: percentile(latencies, 0.5),
      p95Ms: percentile(latencies, 0.95),
      p99Ms: percentile(latencies, 0.99),
      maxMs: percentile(latencies, 1),
      perSecond: Math.round(
        (counts.short + counts.long + counts.cancelled + counts.listed) /
          stormSeconds,
      ),
    };
    const errorCount = Object.values(errors).reduce(
      (sum, count) => sum + count,
      0,
    );
    if (errorCount > 0)
      failures.push(
        `${errorCount} calls failed in the storm: ${JSON.stringify(errors)}`,
      );
    if (
      options.maxShortCallP99Ms !== null &&
      calls.p99Ms > options.maxShortCallP99Ms
    ) {
      failures.push(
        `short-call p99 ${calls.p99Ms} ms is over ${options.maxShortCallP99Ms} ms`,
      );
    }
    say(`storm: ${JSON.stringify(calls)}`);
    const afterStorm = await settle("after the second half of the storm");
    memory.push(afterStorm);
    const warmMb = warm?.heapMb ?? afterStorm.heapMb;
    const steadyGrowth =
      Math.round(((afterStorm.heapMb - warmMb) / warmMb) * 1_000) / 1_000;
    if (
      options.maxHeapGrowth !== null &&
      steadyGrowth > options.maxHeapGrowth
    ) {
      failures.push(
        `heap grew ${Math.round(steadyGrowth * 100)}% over the second half of the storm, from ${warmMb} MB to ${afterStorm.heapMb} MB`,
      );
    }

    const initialize = async (
      index: number,
    ): Promise<{ status: number; text: string; id: string | null }> => {
      const response = await rig.gateway.handle(
        new Request("http://gateway.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-11-25",
              capabilities: {},
              clientInfo: { name: "load", version: "1" },
            },
          }),
        }),
        { kind: "aggregate" },
        principalOf(index % options.threads),
      );
      return {
        status: response.status,
        text: await response.text(),
        id: response.headers.get("mcp-session-id"),
      };
    };
    await new Promise((resolve) =>
      setTimeout(resolve, options.sessionIdleMs + 50),
    );
    let opened = 0;
    let refused = 0;
    let refusal = "";
    const openStarted = performance.now();
    for (let index = 0; index < options.legacySessions; index += 1) {
      const answer = await initialize(index);
      if (answer.status === 200 && answer.id !== null) opened += 1;
      else {
        refused += 1;
        refusal = `${answer.status} ${answer.text.slice(0, 160)}`;
      }
    }
    const openMs = Math.round(performance.now() - openStarted);
    const expectedOpen = Math.min(options.legacySessions, LEGACY_SESSION_CAP);
    if (openMs < options.sessionIdleMs && opened !== expectedOpen) {
      failures.push(
        `${opened} legacy sessions opened, expected ${expectedOpen}`,
      );
    }
    if (
      openMs < options.sessionIdleMs &&
      options.legacySessions > LEGACY_SESSION_CAP &&
      !refusal.startsWith("503")
    ) {
      failures.push(
        `the session over the cap was refused with "${refusal}", expected a 503`,
      );
    }
    await new Promise((resolve) =>
      setTimeout(resolve, options.sessionIdleMs + 50),
    );
    const reopenedAfterIdle = (await initialize(0)).status === 200;
    if (!reopenedAfterIdle)
      failures.push("no new legacy session after the idle ones were swept");
    const legacySessions = {
      opened,
      refused,
      refusal,
      openMs,
      reopenedAfterIdle,
    };
    say(`legacy sessions: ${JSON.stringify(legacySessions)}`);
    memory.push(await settle("after legacy sessions"));

    const legacySlug = slugAt(3);
    const legacyServer = rig.servers[legacySlug];
    const upstream = {
      callers: options.upstreamCallers,
      opened: 0,
      closed: 0,
      open: 0,
    };
    if (legacyServer !== undefined && options.connections > 3) {
      const initializeBefore = legacyServer.received.filter(
        (entry) => entry.rpcMethod === "initialize",
      ).length;
      const deleteBefore = legacyServer.received.filter(
        (entry) => entry.method === "DELETE",
      ).length;
      for (
        let from = 0;
        from < options.upstreamCallers;
        from += options.threads
      ) {
        await Promise.all(
          Array.from(
            {
              length: Math.min(options.threads, options.upstreamCallers - from),
            },
            async (_, offset) => {
              try {
                textOf(
                  await rpc(rig, {
                    view: { kind: "connection", slug: legacySlug },
                    principal: principalOf(1_000 + from + offset),
                    method: "tools/call",
                    params: { name: "echo", arguments: { text: "load" } },
                    capabilities: { elicitation: { form: {} } },
                  }),
                );
              } catch (error) {
                countError(errors, error);
                failures.push(
                  `a caller with its own upstream session failed: ${String(error)}`,
                );
              }
            },
          ),
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
      upstream.opened =
        legacyServer.received.filter(
          (entry) => entry.rpcMethod === "initialize",
        ).length - initializeBefore;
      upstream.closed =
        legacyServer.received.filter((entry) => entry.method === "DELETE")
          .length - deleteBefore;
      upstream.open = upstream.opened - upstream.closed;
      if (upstream.open > UPSTREAM_SESSION_CAP + 1) {
        failures.push(
          `${upstream.open} upstream sessions open on one connection, over the cap of ${UPSTREAM_SESSION_CAP}`,
        );
      }
    }
    say(`upstream sessions: ${JSON.stringify(upstream)}`);

    const fanStarted = performance.now();
    const watchers: {
      client: Client;
      seen: string[];
      stop: () => Promise<void>;
    }[] = [];
    const watched = [slugAt(0), slugAt(3)].filter(
      (slug) => rig.servers[slug] !== undefined,
    );
    for (let index = 0; index < options.subscribers; index += 1) {
      const era = index % 2 === 0 ? "modern" : "legacy";
      const client = await rig.connect({
        era,
        view: { kind: "aggregate" },
        principal: principalOf(index),
      });
      clients.push(client);
      const seen: string[] = [];
      client.setNotificationHandler(
        "notifications/resources/updated",
        (notification) => {
          seen.push(notification.params.uri);
        },
      );
      const uris = watched.map((slug) => exposedUri(slug, GREETING));
      let stop: () => Promise<void>;
      if (era === "legacy") {
        for (const uri of uris) await client.subscribeResource({ uri });
        stop = async () => {
          for (const uri of uris) await client.unsubscribeResource({ uri });
        };
      } else {
        const subscription = await client.listen({
          resourceSubscriptions: uris,
        });
        stop = async () => {
          await subscription.close();
        };
      }
      watchers.push({ client, seen, stop });
    }
    const heldWhileWatching = watched.reduce(
      (sum, slug) =>
        sum +
        (rig.servers[slug]?.heldSubscriptions() ?? 0) +
        (rig.servers[slug]?.openListens() ?? 0),
      0,
    );
    for (let update = 0; update < options.updates; update += 1) {
      for (const slug of watched) rig.servers[slug]?.updateResource(GREETING);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const want = options.updates * watched.length;
    await until(
      () => watchers.every((watcher) => watcher.seen.length >= want),
      10_000,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    let delivered = 0;
    let surplus = 0;
    let missing = 0;
    for (const watcher of watchers) {
      delivered += watcher.seen.length;
      if (watcher.seen.length > want) surplus += watcher.seen.length - want;
      if (watcher.seen.length < want) missing += want - watcher.seen.length;
    }
    for (const watcher of watchers) await watcher.stop();
    await until(
      () =>
        watched.every(
          (slug) => (rig.servers[slug]?.heldSubscriptions() ?? 0) === 0,
        ),
      5_000,
    );
    const heldAfter = watched.reduce(
      (sum, slug) => sum + (rig.servers[slug]?.heldSubscriptions() ?? 0),
      0,
    );
    const fanOut = {
      subscribers: options.subscribers,
      updates: want,
      delivered,
      duplicates: surplus,
      missing,
      heldWhileWatching,
      heldAfter,
      ms: Math.round(performance.now() - fanStarted),
    };
    if (missing > 0 || surplus > 0)
      failures.push(
        `fan-out delivered ${delivered} of ${want * options.subscribers} updates (${missing} missing, ${surplus} extra)`,
      );
    if (heldAfter > 0)
      failures.push(
        `${heldAfter} upstream subscriptions still held after every watcher stopped`,
      );
    say(`fan-out: ${JSON.stringify(fanOut)}`);

    const notified = new Array<number>(options.threads).fill(0);
    for (let index = 0; index < options.threads; index += 1) {
      const client = await rig.connect({
        era: index % 2 === 0 ? "modern" : "legacy",
        view: { kind: "aggregate" },
        principal: principalOf(index),
        onToolsChanged: () => {
          notified[index] = (notified[index] ?? 0) + 1;
        },
      });
      clients.push(client);
    }
    const present = new Set<string>();
    for (let change = 0; change < options.listChanges; change += 1) {
      const slug = slugAt(random.int(0, options.connections - 1));
      const on = !present.has(slug);
      rig.servers[slug]?.setExtraTool(on);
      if (on) present.add(slug);
      else present.delete(slug);
      if (change % 10 === 9)
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const settled = expected + present.size;
    let consistent = false;
    for (let attempt = 0; attempt < 50 && !consistent; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      consistent =
        (await listAll(rig, principalOf(0))).names.length === settled;
    }
    if (options.listChanges > 0) {
      await until(() => notified.every((count) => count > 0), 10_000);
    }
    const told = notified.filter((count) => count > 0).length;
    const listChanged = {
      changes: options.listChanges,
      clients: options.threads,
      notified: told,
      consistent,
    };
    if (!consistent)
      failures.push("the tool list did not settle on the servers' final tools");
    if (options.listChanges > 0 && told < options.threads)
      failures.push(
        `only ${told} of ${options.threads} clients were told the tools changed`,
      );
    say(`list changed: ${JSON.stringify(listChanged)}`);
    for (const slug of present) rig.servers[slug]?.setExtraTool(false);
    for (const client of clients.splice(0))
      await client.close().catch(() => undefined);
    memory.push(await settle("after subscriptions and list changes"));

    const churn = { cycles: 0, errors: 0, withoutTools: [] as string[] };
    const churnEnds = Date.now() + options.churnMs;
    while (Date.now() < churnEnds) {
      await Promise.all(
        Array.from({ length: options.threads }, async (_, index) => {
          try {
            const era = random.bool() ? "modern" : "legacy";
            const view: View = random.bool()
              ? { kind: "aggregate" }
              : {
                  kind: "connection",
                  slug: slugAt(random.int(0, options.connections - 1)),
                };
            const client = await rig.connect({
              era,
              view,
              principal: principalOf(index),
            });
            if (client.getServerCapabilities()?.tools === undefined) {
              churn.withoutTools.push(
                `${era} client of ${JSON.stringify(view)}: ${JSON.stringify(client.getServerCapabilities())}`,
              );
            }
            await client.listTools();
            await client.close();
            churn.cycles += 1;
          } catch (error) {
            churn.errors += 1;
            countError(errors, error);
          }
        }),
      );
    }
    if (churn.errors > 0) failures.push(`${churn.errors} churn cycles failed`);
    if (churn.withoutTools.length > 0) {
      failures.push(
        `${churn.withoutTools.length} clients were offered no tools: ${churn.withoutTools.slice(0, 3).join("; ")}`,
      );
    }
    say(`churn: ${JSON.stringify(churn)}`);
    await new Promise((resolve) =>
      setTimeout(resolve, options.sessionIdleMs + 50),
    );
    await initialize(0);
    await rpc(rig, {
      view: { kind: "connection", slug: legacySlug },
      principal: principalOf(0),
      method: "tools/call",
      params: { name: "echo", arguments: { text: "load" } },
      capabilities: { elicitation: { form: {} } },
    }).catch(() => undefined);
    const final = await settle("final");
    memory.push(final);
    const baseline = memory[0]?.heapMb ?? final.heapMb;
    return {
      shape: {
        connections: options.connections,
        tools: expected,
        threads: options.threads,
      },
      listing: {
        listed: first.names.length,
        duplicates,
        pages: first.pages,
        ms: listMs,
      },
      calls,
      legacySessions,
      upstreamSessions: upstream,
      fanOut,
      listChanged,
      churn,
      memory: {
        samples: memory,
        baselineMb: baseline,
        warmMb,
        afterStormMb: afterStorm.heapMb,
        steadyGrowth,
        finalMb: final.heapMb,
      },
      failures,
    };
  } finally {
    for (const client of clients) await client.close().catch(() => undefined);
    await rig.close();
  }
}
