import { expect, it } from "vitest";
import {
  experimental_definePlugin,
  experimental_testFactory,
} from "../../next.js";
import { createFakePluginHost } from "../index.js";

declare module "../../next.js" {
  interface experimental_Services {
    "fixture:words": { read(n: number): Promise<string> };
  }
}

it("binds typed aliases and optional lookups to the same fake host scope", async () => {
  const { bb, harness } = createFakePluginHost();
  const entry = experimental_definePlugin({
    inject: { words: "fixture:words" },
    async apply(ctx) {
      expect(ctx.words).toBe(ctx.get("fixture:words"));
      const word: string = await ctx.words.read(1);
      expect(word).toBe("one");
    },
  });
  await expect(experimental_testFactory(entry)(bb)).rejects.toThrow(
    "Missing service: fixture:words",
  );
  await experimental_testFactory(entry, {
    "fixture:words": {
      async read(n) {
        return n === 1 ? "one" : "unknown";
      },
    },
  })(bb);
  await harness.dispose();
});
