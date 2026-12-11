import { expect, it } from "vitest";
import { dispatchOnlineRpcCommand } from "../../src/command-dispatch.js";
import { createHarness } from "./dispatch-helpers.js";

it("passes cancellation through to repository discovery", async () => {
  await expect(
    dispatchOnlineRpcCommand(
      { type: "host.discover_repos", maxDepth: 3, sinceDays: 30, limit: 10 },
      createHarness().dispatchOptions(),
      AbortSignal.abort(),
    ),
  ).rejects.toMatchObject({ code: "cancelled" });
});
