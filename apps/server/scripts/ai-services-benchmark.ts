import assert from "node:assert/strict";
import { catalogClient } from "@bb/ai-services-plugin";
import { ServiceGraph } from "@bb/plugin-runtime";
import { aiHost } from "../src/services/ai/ai-host.js";
import {
  buildAiServicesView,
  isAiTaskAvailable,
  runTextAiTask,
} from "../src/services/ai/ai-routing.js";
import {
  aiCoreConsumer,
  builtinAiServices,
} from "../src/services/plugins/builtin-ai.js";
import { withTestHarness } from "../test/helpers/test-app.js";

const rounds = 11;
const batch = 250;
type Sample = () => Promise<unknown> | boolean;
async function measure(call: Sample) {
  const start = performance.now();
  for (let index = 0; index < batch; index++) await call();
  return ((performance.now() - start) * 1000) / batch;
}
const median = (values: number[]) =>
  Number(
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2),
  );

await withTestHarness({ seedFirstPartyProviders: false }, async ({ deps }) => {
  let calls = 0;
  const fake = deps.aiServices.register({
    id: "model",
    pluginId: "fixture",
    builtin: false,
    displayName: "Fixture",
    status: null,
    complete: async () => {
      calls++;
      return "Title: Hi";
    },
    transcribe: async () => "voice",
  });
  const report = (_id: string, error: unknown) => {
    throw error;
  };
  const graph = new ServiceGraph(report);
  try {
    await graph.install(
      builtinAiServices(deps, report),
      aiCoreConsumer(deps.aiServices),
    );
    assert.ok(deps.aiServices.current());
    const direct = catalogClient(aiHost(deps));
    const input = {
      task: "thread-title",
      prompt: "First message",
      label: "Thread title generation",
      logContext: { threadId: "thread" },
    } as const;
    const routed = () => runTextAiTask(deps, input);
    assert.deepEqual(await buildAiServicesView(deps), await direct.list());
    assert.equal(isAiTaskAvailable(deps, "voice"), true);
    const reply = await routed();
    assert.ok(reply.ok && reply.value === "Hi");
    const paths: [string, Sample, Sample][] = [
      [
        "voice readiness",
        () => direct.available("voice"),
        () => isAiTaskAvailable(deps, "voice"),
      ],
      ["settings list", direct.list, () => buildAiServicesView(deps)],
      ["title completion", () => direct.complete(input), routed],
    ];
    const results = [];
    for (const [path, plain, via] of paths) {
      const a: number[] = [],
        b: number[] = [];
      for (let round = 0; round < rounds + 2; round++) {
        const even = round % 2 === 0;
        const first = await measure(even ? plain : via);
        const second = await measure(even ? via : plain);
        if (round < 2) continue;
        a.push(even ? first : second);
        b.push(even ? second : first);
      }
      results.push({
        path,
        directUs: median(a),
        routedUs: median(b),
        pairedDeltaUs: median(b.map((value, i) => value - a[i])),
      });
    }
    assert.equal(calls, 1 + 2 * batch * (rounds + 2));
    console.log(
      JSON.stringify({ node: process.version, rounds, batch, results }),
    );
  } finally {
    await graph.stop();
    fake.dispose();
  }
});
