import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import {
  DISMISSED_FOR_MS,
  SUGGESTION_MIGRATIONS,
  createSuggestions,
  suggestionFor,
} from "./suggestions.js";
import { USAGE_MIGRATIONS, createUsage } from "./usage.js";
import type { ConnectionUsage } from "./usage.js";

const START = 1_800_000_000_000;

function world() {
  const clock = { now: START };
  const db = new Database(":memory:");
  for (const statement of [...USAGE_MIGRATIONS, ...SUGGESTION_MIGRATIONS]) {
    db.exec(statement);
  }
  const usage = createUsage(db, { now: () => clock.now });
  const suggestions = createSuggestions(db, { now: () => clock.now });
  return { clock, usage, suggestions };
}

function summary(overrides: Partial<ConnectionUsage> = {}): ConnectionUsage {
  return {
    days: 30,
    calls: 50,
    outcomes: {
      ok: 50,
      error: 0,
      failed: 0,
      timed_out: 0,
      stopped: 0,
      task: 0,
    },
    p50Ms: 100,
    p95Ms: 250,
    requestBytes: 0,
    resultBytes: 0,
    signInFailures: [],
    toolsUsed: 2,
    lists: {
      tools: { count: 30, bytes: 9_000 },
      resources: null,
      prompts: null,
    },
    threads: { listed: 6, onDemand: 0, called: 6, onDemandCalled: 0 },
    ...overrides,
  };
}

describe("usage suggestions", () => {
  it("suggests on demand when a listed connection's tools are mostly unused across enough threads", () => {
    expect(suggestionFor(summary(), "auto")).toEqual({
      kind: "on_demand",
      used: 2,
      tools: 30,
      threads: 6,
    });
    expect(suggestionFor(summary(), "listed")?.kind).toBe("on_demand");
    expect(suggestionFor(summary({ toolsUsed: 6 }), "auto")).toEqual({
      kind: "on_demand",
      used: 6,
      tools: 30,
      threads: 6,
    });
    expect(suggestionFor(summary({ toolsUsed: 7 }), "auto")).toBeNull();
    expect(
      suggestionFor(
        summary({
          threads: { listed: 4, onDemand: 0, called: 4, onDemandCalled: 0 },
        }),
        "auto",
      ),
    ).toBeNull();
    expect(
      suggestionFor(
        summary({
          lists: {
            tools: { count: 9, bytes: 1 },
            resources: null,
            prompts: null,
          },
          toolsUsed: 0,
        }),
        "auto",
      ),
    ).toBeNull();
    expect(suggestionFor(summary(), "on_demand")).toBeNull();
    expect(
      suggestionFor(
        summary({ lists: { tools: null, resources: null, prompts: null } }),
        "auto",
      ),
    ).toBeNull();
  });

  it("suggests listing an on-demand connection that most of its threads called", () => {
    const busy = summary({
      toolsUsed: 20,
      threads: { listed: 0, onDemand: 8, called: 4, onDemandCalled: 4 },
    });
    expect(suggestionFor(busy, "on_demand")).toEqual({
      kind: "listed",
      called: 4,
      threads: 8,
    });
    expect(
      suggestionFor(
        summary({
          lists: {
            tools: { count: 50, bytes: 1 },
            resources: null,
            prompts: null,
          },
          toolsUsed: 20,
          threads: { listed: 0, onDemand: 8, called: 5, onDemandCalled: 5 },
        }),
        "auto",
      )?.kind,
    ).toBe("listed");
    expect(
      suggestionFor(
        summary({
          toolsUsed: 20,
          threads: { listed: 0, onDemand: 8, called: 3, onDemandCalled: 3 },
        }),
        "on_demand",
      ),
    ).toBeNull();
    expect(suggestionFor(busy, "listed")).toBeNull();
  });

  it("comes from real usage, hides for 30 days when dismissed, and applying it changes only new threads", () => {
    const { clock, usage, suggestions } = world();
    usage.recordList("c1", "tools", 30, 9_000);
    const conns = [{ id: "c1", tools: 30 }];
    const seed = (round: string): void => {
      for (let index = 0; index < 6; index += 1) {
        const threadId = "thr_" + round + String(index);
        usage.exposureFor(threadId, conns);
        usage.recordCall({
          connectionId: "c1",
          tool: index % 2 === 0 ? "search" : "get",
          threadId,
          outcome: "ok",
          durationMs: 50,
          at: clock.now,
          requestBytes: 1,
          resultBytes: 1,
        });
      }
    };
    seed("a");
    const suggestion = () =>
      suggestions.of("c1", usage.summary("c1"), usage.exposureMode("c1"));
    expect(suggestion()).toEqual({
      kind: "on_demand",
      used: 2,
      tools: 30,
      threads: 6,
    });
    suggestions.dismiss("c1", "on_demand");
    expect(suggestion()).toBeNull();
    clock.now = START + DISMISSED_FOR_MS + 1;
    seed("b");
    expect(suggestion()?.kind).toBe("on_demand");

    usage.setExposureMode("c1", "on_demand");
    expect(suggestion()).toBeNull();
    expect(usage.exposureFor("thr_b0", conns).get("c1")).toBe("listed");
    expect(usage.exposureFor("thr_new", conns).get("c1")).toBe("on_demand");

    suggestions.dismiss("c1", "listed");
    suggestions.forget("c1");
    usage.setExposureMode("c1", "auto");
    expect(suggestion()?.kind).toBe("on_demand");
  });
});
