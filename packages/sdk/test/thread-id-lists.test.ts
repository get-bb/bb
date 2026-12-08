import { describe, expect, it, vi } from "vitest";
import { createBbSdk } from "../src/core.js";
import type { FetchImplementation } from "../src/response.js";
import { createHttpTransport } from "../src/transport-http.js";

function createRecordingSdk() {
  const bodies: unknown[] = [];
  const fetch = vi.fn<FetchImplementation>(async (_input, init) => {
    bodies.push(
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    );
    return Response.json({ threads: [] });
  });
  const sdk = createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://bb.test",
      fetch,
      runtime: "node",
    }),
  });
  return { bodies, fetch, sdk };
}

function asUntypedCallerPasses<Args>(args: Record<string, unknown>): Args {
  return args as Args;
}

describe("thread calls that take a list of thread IDs", () => {
  it("sends the IDs it is given", async () => {
    const { bodies, sdk } = createRecordingSdk();

    await sdk.threads.experimental_listDescendants({
      threadIds: ["thr_a", "thr_b"],
      includeArchived: true,
    });
    await sdk.threads.experimental_listCascade({
      threadIds: ["thr_a"],
      action: "archive",
    });
    await sdk.threads.experimental_listAncestors({ threadIds: ["thr_a"] });
    await sdk.threads.experimental_listPluginMetadata({
      pluginId: "p",
      threadIds: ["thr_a"],
    });

    expect(bodies).toEqual([
      { threadIds: ["thr_a", "thr_b"], includeArchived: true },
      { threadIds: ["thr_a"], action: "archive" },
      { threadIds: ["thr_a"] },
      { pluginId: "p", threadIds: ["thr_a"] },
    ]);
  });

  it("says threadIds, not threadId, when one thread is passed as threadId", async () => {
    const { fetch, sdk } = createRecordingSdk();
    const calls = {
      experimental_listDescendants: () =>
        sdk.threads.experimental_listDescendants(
          asUntypedCallerPasses({ threadId: "thr_a" }),
        ),
      experimental_listCascade: () =>
        sdk.threads.experimental_listCascade(
          asUntypedCallerPasses({ threadId: "thr_a", action: "archive" }),
        ),
      experimental_listAncestors: () =>
        sdk.threads.experimental_listAncestors(
          asUntypedCallerPasses({ threadId: "thr_a" }),
        ),
      experimental_listPluginMetadata: () =>
        sdk.threads.experimental_listPluginMetadata(
          asUntypedCallerPasses({ pluginId: "p", threadId: "thr_a" }),
        ),
    };

    for (const [method, call] of Object.entries(calls)) {
      const error = await call().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(TypeError);
      expect(error).toHaveProperty(
        "message",
        `threads.${method} takes threadIds, not threadId: an array of 1 to 200 thread IDs, [id] for one thread.`,
      );
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a single ID passed where the list goes, and a call with no IDs", async () => {
    const { fetch, sdk } = createRecordingSdk();

    await expect(
      sdk.threads.experimental_listDescendants(
        asUntypedCallerPasses({ threadIds: "thr_a" }),
      ),
    ).rejects.toThrow(
      "threads.experimental_listDescendants takes threadIds: an array of 1 to 200 thread IDs, [id] for one thread.",
    );
    await expect(
      sdk.threads.experimental_listCascade(
        asUntypedCallerPasses({ action: "delete" }),
      ),
    ).rejects.toThrow(
      "threads.experimental_listCascade takes threadIds: an array of 1 to 200 thread IDs, [id] for one thread.",
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});
