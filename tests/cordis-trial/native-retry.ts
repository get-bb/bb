import {
  defineAppPlugin,
  definePlugin,
  defineService,
  local,
  slots,
  storage,
  type ServiceClient,
} from "@get-bb/plugin-sdk/next";
import { settingsSection } from "@get-bb/plugin-sdk/next/app";
import * as v from "valibot";
import {
  decisions as contract,
  readRetryDiagnostic,
  type RetryDiagnostic,
} from "bb-plugin-provider-retry/src/diagnostics.js";
import {
  decideRetry,
  DEFAULT_MAXIMUM_WAIT_MS,
} from "bb-plugin-provider-retry/src/retry-policy.js";
import { components, events } from "./native-scope.js";

type Notices = { "retry/changed"(threadId: string): Promise<void> };
type Report = (value: RetryDiagnostic | null) => void;
type Listen = (handler: (threadId: string) => void) => Promise<() => void>;
const decisions = defineService(
  "provider-retry:decisions",
  {
    read: contract.methods.read,
    listen: local<Listen>(),
  },
  {
    events: { changed: v.pipe(v.string(), v.minLength(1)) },
    channels: { changed: "decision.changed" },
  },
);

type Grants = { decisions: ServiceClient<typeof decisions> };
const defineComponent = components<Grants, Notices>();

const readDecision = defineComponent({
  inject: ["decisions"],
  apply(ctx, report: Report) {
    ctx.on("retry/changed", async (threadId) => {
      report(await ctx.decisions.read({ threadId }));
    });
  },
});

function mount(signal: AbortSignal, services: Grants, report: Report) {
  const hooks = events<Notices>(signal);
  readDecision.use(services, hooks, (value) => {
    if (!signal.aborted) report(value);
  });
  return (threadId: string) => {
    void hooks.emit("retry/changed", threadId).catch((error) => {
      if (!signal.aborted) console.error("Decision listener failed", error);
    });
  };
}

export const diagnostics = definePlugin({
  inject: { storage },
  apply(ctx) {
    ctx.provide(decisions, {
      read: ({ threadId }) => readRetryDiagnostic(ctx.storage.kv, threadId),
      listen: async (handler) => ctx.on(decisions, "changed", handler),
    });
    ctx.on("turn.failed", async (failure) => {
      const observedAt = Date.now();
      const availability = { kind: "not-routed" } as const;
      const decision = decideRetry({
        availability,
        failure,
        maximumWaitMs: DEFAULT_MAXIMUM_WAIT_MS,
        now: observedAt,
        random: 0,
      });
      await ctx.storage.kv.set("decision:" + failure.threadId, {
        requestId: failure.requestId,
        observedAt,
        availability,
        decision,
      });
      await ctx.emit(decisions, "changed", failure.threadId);
    });
  },
});

export function serverReader(report: Report) {
  return definePlugin({
    inject: { decisions },
    async apply(ctx) {
      const { read, listen } = ctx.decisions;
      const stop = await listen(
        mount(ctx.signal, { decisions: { read } }, report),
      );
      ctx.effect(() => stop);
    },
  });
}

export function appReader(report: Report) {
  return defineAppPlugin({
    inject: { slots },
    remotes: { decisions },
    apply(ctx) {
      ctx.effect("retry-reader", ({ signal }) => {
        const { read, $on } = ctx.remote.decisions;
        return $on("changed", mount(signal, { decisions: { read } }, report), {
          signal,
        });
      });
      ctx.slots.register(settingsSection, {
        id: "trial",
        component: () => null,
      });
    },
  });
}
