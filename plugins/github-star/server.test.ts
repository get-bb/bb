import { PromptHistory } from "@get-bb/plugin";
import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { fakeService } from "@get-bb/plugin/testing";
import { describe, expect, it } from "vitest";
import plugin from "./server.js";

function hostWithPrompts(count: number) {
  const calls: unknown[] = [];
  const host = createFakePluginHost({ pluginId: "bb--github-star" });
  const history = fakeService(PromptHistory, {
    list: async (input) => {
      calls.push(input);
      return {
        entries: Array.from({ length: count }, () => ({})) as never,
        nextCursor: null,
      };
    },
  });
  const start = () => startPlugin(plugin, { bb: host.bb, services: [history] });
  return { calls, host, start };
}

describe("GitHub Star claim", () => {
  it("waits until more than five prompts were sent", async () => {
    const { calls, host, start } = hostWithPrompts(5);
    await start();

    expect(await host.harness.callRpc("claim", null)).toEqual({
      outcome: "wait",
    });
    expect(calls).toEqual([{ limit: "6" }]);
    expect(await host.bb.storage.kv.get("asked")).toBeUndefined();
  });

  it("lets exactly one concurrent caller show the prompt, then is done", async () => {
    const { host, start } = hostWithPrompts(6);
    await start();

    const outcomes = await Promise.all([
      host.harness.callRpc("claim", null),
      host.harness.callRpc("claim", null),
    ]);
    expect(outcomes).toEqual([{ outcome: "show" }, { outcome: "done" }]);
    expect(await host.harness.callRpc("claim", null)).toEqual({
      outcome: "done",
    });
  });

  it("never asks again once it has asked, even across restarts", async () => {
    const { calls, host, start } = hostWithPrompts(100);
    await host.bb.storage.kv.set("asked", true);
    await start();

    expect(await host.harness.callRpc("claim", null)).toEqual({
      outcome: "done",
    });
    expect(calls).toEqual([]);
  });
});
