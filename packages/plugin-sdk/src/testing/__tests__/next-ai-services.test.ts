import { it, expect } from "vitest";
import { testFactory, defineComponent } from "../../next.js";
import { aiServices, type AiServices } from "../../next-system.js";
import { createFakePluginHost } from "../index.js";
it("keeps task routing explicit and cancels scoped transcription", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "speech" });
  const { sdk } = harness;
  let ai: AiServices | undefined;
  await testFactory(
    defineComponent({
      inject: { ai: aiServices },
      apply(ctx) {
        ai = ctx.ai;
        expect(ctx).not.toHaveProperty("machineEnvironment");
      },
    }),
  )(bb);
  if (!ai) throw new Error("missing AI services");
  for (const method of [
    "aiServices",
    "setAiServiceSelection",
    "testAiService",
    "transcribeVoice",
  ])
    sdk.stub("system." + method, async () => ({}));
  const controller = new AbortController();
  await ai.list();
  const selection = { task: "voice", selection: { mode: "off" } } as const;
  await ai.select(selection);
  await ai.test({ task: "thread-title" });
  const file = new Blob(["fixture"]);
  await ai.transcribe({ file, signal: controller.signal });
  controller.abort();
  await expect(
    ai.transcribe({ file, signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(sdk.calls.map((c) => c.args[0])).toMatchObject([
    { signal: { aborted: false } },
    selection,
    { task: "thread-title" },
    { file, signal: { aborted: true } },
  ]);
  await harness.dispose();
  await expect(ai.select(selection)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(sdk.calls).toHaveLength(4);
});
