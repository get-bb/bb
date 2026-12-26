import { Storage } from "@get-bb/plugin";
import { PromptHistory } from "@get-bb/plugin/experimental";
import { definePlugin } from "@get-bb/plugin/server";
import { GitHubStar, type ClaimOutcome } from "./contract.js";

const ASKED_KEY = "asked";
export const PROMPTS_BEFORE_ASKING = 5;

export default definePlugin({
  inject: [PromptHistory, Storage],
  provides: [GitHubStar],
  apply(ctx) {
    let queue: Promise<unknown> = Promise.resolve();

    async function claim(): Promise<ClaimOutcome> {
      if ((await ctx.storage.kv.get<unknown>(ASKED_KEY)) === true) {
        return "done";
      }
      const { entries } = await ctx.promptHistory.list({
        limit: String(PROMPTS_BEFORE_ASKING + 1),
      });
      if (entries.length <= PROMPTS_BEFORE_ASKING) return "wait";
      await ctx.storage.kv.set(ASKED_KEY, true);
      return "show";
    }

    ctx.provide(GitHubStar, {
      async claim() {
        const next = queue.then(claim);
        queue = next.catch(() => undefined);
        return { outcome: await next };
      },
    });
  },
});
