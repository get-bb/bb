import { expect, expectTypeOf, it } from "vitest";
import {
  defineComponent,
  testFactory,
  storage,
  legacy,
  cli,
  logger,
} from "../../next.js";
import { z } from "zod";
import { createFakePluginHost, makeThreadResponse } from "../index.js";

declare module "../../next.js" {
  interface Services {
    "fixture:words": { read(n: number): Promise<string> };
  }
}

it("binds typed aliases and optional lookups to the same fake host scope", async () => {
  const { bb, harness } = createFakePluginHost();
  const entry = defineComponent({
    inject: { words: "fixture:words" },
    async apply(ctx) {
      expect(ctx.words).toBe(ctx.get("fixture:words"));
      const word: string = await ctx.words.read(1);
      expect(word).toBe("one");
    },
  });
  await expect(testFactory(entry)(bb)).rejects.toThrow(
    "Missing service: fixture:words",
  );
  await testFactory(entry, {
    "fixture:words": {
      async read(n) {
        return n === 1 ? "one" : "unknown";
      },
    },
  })(bb);
  await harness.dispose();
});

it("does not expose undeclared capabilities, even to untyped plugins", async () => {
  const { bb, harness } = createFakePluginHost();
  await testFactory(
    defineComponent({
      apply(ctx) {
        expectTypeOf(ctx).not.toHaveProperty("legacy");
        expectTypeOf(ctx).not.toHaveProperty("storage");
        expectTypeOf(ctx).not.toHaveProperty("background");
        expectTypeOf(ctx).not.toHaveProperty("threads");
        for (const key of [
          "legacy",
          "settings",
          "storage",
          "logger",
          "cli",
          "background",
          "threads",
        ])
          expect(ctx).not.toHaveProperty(key);
      },
    }),
  )(bb);
  await expect(
    testFactory(defineComponent({ inject: { signal: legacy }, apply() {} }))(
      bb,
    ),
  ).rejects.toThrow(/Reserved/);
  await harness.dispose();
});

it("binds core dependencies per consumer, never by the alias name", async () => {
  const first = createFakePluginHost({ pluginId: "first" });
  const second = createFakePluginHost({ pluginId: "second" });
  const entry = defineComponent({
    inject: { api: legacy, store: storage, cli, logger },
    async apply(ctx) {
      expect(ctx).not.toHaveProperty("legacy");
      expect(ctx.cli).toBe(ctx.api.cli);
      expect(ctx.logger).toBe(ctx.api.log);
      await ctx.store.kv.set("owner", ctx.api.pluginId);
    },
  });
  expect(entry.inject.api).toBe("@bb/legacy");
  await Promise.all([first, second].map((host) => testFactory(entry)(host.bb)));
  for (const host of [first, second]) {
    expect(await host.bb.storage.kv.get("owner")).toBe(host.bb.pluginId);
    await host.harness.dispose();
  }
});

it("exposes plain names and translates only at the legacy boundary", async () => {
  const { bb, harness } = createFakePluginHost();
  const sequences: number[] = [];
  const entry = defineComponent({
    inject: ["settings", "storage"],
    async apply(ctx) {
      ctx.on("thread/events", ({ sequence }) => {
        sequences.push(sequence);
      });
      const settings = ctx.settings.define({
        notes: {
          type: "string",
          label: "Notes",
          default: "",
          multiline: true,
          schema: z.string().max(4),
        },
        mode: {
          type: "select",
          label: "Mode",
          options: ["fast"],
          optionLabels: { fast: "Fast" },
        },
      });
      expect(settings).not.toHaveProperty("experimental_set");
      expect(ctx.storage).not.toHaveProperty("experimental_directory");
      expect(ctx.storage.directory()).toBe(bb.storage.experimental_directory());
      const notes: string = (await settings.set({ notes: "test" })).notes;
      expect(notes).toBe("test");
      await expect(settings.set({ notes: "too long" })).rejects.toThrow();
    },
  });
  expect(entry.apiVersion).toBe("context-preview.1");
  expect(entry).not.toHaveProperty("experimental_apiVersion");
  await testFactory(entry)(bb);
  expect(harness.registrations.settingsDescriptors).toMatchObject({
    notes: { experimental_multiline: true },
    mode: { experimental_optionLabels: { fast: "Fast" } },
  });
  await harness.emitThreadEvent("experimental_thread.events", {
    thread: makeThreadResponse({ id: "thr_test" }),
    sequence: 7,
  });
  expect(sequences).toEqual([7]);
  await harness.dispose();
});
