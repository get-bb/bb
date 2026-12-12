import { defineComponent } from "cordis";
import type {
  PluginKvStorage,
  PluginTurnFailedEvent,
} from "@get-bb/plugin-sdk";
import {
  readRetryDiagnostic,
  type RetryDiagnostic,
} from "bb-plugin-provider-retry/src/diagnostics.js";
import {
  decideRetry,
  DEFAULT_MAXIMUM_WAIT_MS,
} from "bb-plugin-provider-retry/src/retry-policy.js";

export interface Decisions {
  read(input: { threadId: string }): Promise<RetryDiagnostic | null>;
}

declare module "cordis" {
  interface Context {
    kv: PluginKvStorage;
    decisions: Decisions;
  }
  interface Events {
    "turn/failed"(event: PluginTurnFailedEvent): Promise<void>;
    "retry/changed"(threadId: string): void;
  }
}

export const diagnostics = defineComponent({
  inject: ["kv"],
  apply(ctx) {
    ctx.provide("decisions", {
      read: ({ threadId }) => readRetryDiagnostic(ctx.kv, threadId),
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
      await ctx.kv.set("decision:" + failure.threadId, {
        requestId: failure.requestId,
        observedAt,
        availability,
        decision,
      });
      ctx.emit("retry/changed", failure.threadId);
    });
  },
});

export const readDecision = defineComponent({
  inject: ["decisions"],
  apply(ctx, report: (value: RetryDiagnostic | null) => void) {
    ctx.on("retry/changed", async (threadId) => {
      report(await ctx.decisions.read({ threadId }));
    });
  },
});
