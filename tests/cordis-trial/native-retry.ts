import { defineComponent, defineService } from "@get-bb/plugin-sdk/next";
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

type Report = (value: RetryDiagnostic | null) => void;
const decisions = defineService("provider-retry:decisions", contract.methods, {
  events: { changed: v.pipe(v.string(), v.minLength(1)) },
  channels: { changed: "decision.changed" },
});

const readDecision = defineComponent({
  runtime: "shared",
  inject: [decisions],
  apply(ctx, report: Report) {
    ctx.on("decisions/changed", async (threadId) => {
      const value = await ctx.decisions.read(
        { threadId },
        { signal: ctx.signal },
      );
      if (!ctx.signal.aborted) report(value);
    });
  },
});

export const diagnostics = defineComponent({
  inject: ["storage"],
  provides: { decisions },
  apply(ctx) {
    ctx.provide("decisions", {
      read: ({ threadId }) => readRetryDiagnostic(ctx.storage.kv, threadId),
      getDecision: (threadId) => readRetryDiagnostic(ctx.storage.kv, threadId),
    });
    ctx.on("turn/failed", async (failure) => {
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
      await ctx.emit("decisions/changed", failure.threadId);
    });
  },
});

export function serverReader(report: Report) {
  return defineComponent({
    inject: [decisions],
    apply(ctx) {
      ctx.use(readDecision, report);
    },
  });
}

export function appReader(report: Report) {
  return defineComponent({
    runtime: "app",
    inject: ["slots", decisions],
    apply(ctx) {
      ctx.effect("retry-reader", () => ctx.use(readDecision, report));
      ctx.slots.register(settingsSection, {
        id: "trial",
        component: () => null,
      });
    },
  });
}
