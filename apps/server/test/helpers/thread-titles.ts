import type { GraphService } from "@get-bb/plugin-sdk/internal/graph-contract";
import { createProvider } from "@get-bb/plugin-sdk/internal/graph-runtime";
import { ThreadTitles as Contract } from "@get-bb/plugin/bb-only";
import { createTitles } from "bb-plugin-bb--threads/titles";
import type { AiServices } from "../../src/services/ai/ai-services.js";
import {
  createThreadTitles,
  type ThreadTitles,
} from "../../src/services/threads/thread-titles.js";

/** Thread titles as the bundled plugin makes them, without starting plugins. */
export function createTestThreadTitles(aiServices: AiServices): ThreadTitles {
  const { provider } = createProvider(
    Contract as unknown as GraphService,
    createTitles(() => ({
      complete: ({ label = "", log, ...input }, options) =>
        aiServices.complete({ ...input, label, log }, options),
    })),
    {
      plugin: "bb--threads",
      signal: new AbortController().signal,
      live: () => true,
      whenLive: (start) => start(),
      invoke: async (_label, run) => run(),
      invalidate: () => {},
      publish: () => {},
    },
  );
  const link = createThreadTitles();
  link.connect(provider);
  return link;
}
