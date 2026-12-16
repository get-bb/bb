import { rename } from "node:fs/promises";
import { join } from "node:path";
import { createNodeBbSdk } from "@bb/sdk";
import { buildRetry } from "@bb/plugin-pilots/retry";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { INTEGRATION_APP_VERSION } from "../helpers/builtin-plugin-fixture.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import { withHarness } from "../helpers/harness.js";
import { rateLimitFixture } from "../helpers/retry.js";
import { scaleTimeoutMs } from "../helpers/time.js";

const pluginId = "provider-retry-pilot";
const timeout = scaleTimeoutMs(10000);
it("keeps provider retry decisions, wait limits and the same durable queue across installed generations", () =>
  withHarness(async (h) => {
    const root = h.server.config.dataDir;
    const dir = join(root, "retry");
    const old = join(root, "old");
    const request = createIntegrationFetch(h.server.localAuthorization);
    const { plugins, threads } = createNodeBbSdk({
      baseUrl: h.serverUrl,
      fetch: request,
    });
    const cli = async (...argv: string[]) => {
      const response = await request(
        h.serverUrl + "/api/v1/plugins/" + pluginId + "/cli",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ argv }),
        },
      );
      expect(response.status).toBe(200);
      return z
        .object({
          exitCode: z.number(),
          stdout: z.string(),
          stderr: z.string(),
        })
        .parse(await response.json());
    };
    const read = async (...args: string[]) => {
      const result = await cli(...args, "--json");
      expect(result.exitCode, result.stderr).toBe(0);
      const data: unknown = JSON.parse(result.stdout);
      return data;
    };
    const queue = (threadId: string) => threads.queue.list({ threadId });
    const limit = (maximumWait: string) =>
      plugins.updateSettings({ pluginId, values: { maximumWait } });
    const fail = await rateLimitFixture(h);
    const enable = async () => {
      const row = await plugins.enable({ pluginId });
      expect(row.status, row.statusDetail ?? "retry").toBe("running");
    };
    const declined = async () => {
      const { threadId } = fail(8);
      await vi.waitFor(
        async () =>
          expect(await read("explain", threadId)).toMatchObject({
            threadId,
            diagnostic: {
              availability: { kind: "not-routed" },
              decision: { kind: "decline", reason: "beyond-maximum-wait" },
            },
          }),
        { timeout },
      );
      expect(await queue(threadId)).toEqual([]);
      return threadId;
    };
    const scheduled = async () => {
      const { threadId, resetsAtMs } = fail(8);
      await vi.waitFor(
        async () =>
          expect(await read("explain", threadId)).toMatchObject({
            threadId,
            diagnostic: {
              availability: { kind: "not-routed" },
              decision: { kind: "retry", reason: "Rate limited" },
            },
          }),
        { timeout },
      );
      const rows = await queue(threadId);
      expect(rows).toHaveLength(1);
      const [row] = rows;
      if (row?.payload.kind !== "retry" || row.sendAt === null)
        throw Error("Expected a scheduled retry");
      const { id, sendAt } = row;
      expect(sendAt).toBeGreaterThanOrEqual(resetsAtMs + 15000);
      expect(sendAt).toBeLessThan(resetsAtMs + 45000);
      const entry = { id, sendAt, threadId };
      expect(await read("status", threadId)).toEqual({ retries: [entry] });
      const explanation = await read("explain", threadId);
      expect(explanation).toMatchObject({
        diagnostic: {
          requestId: row.payload.retryOfTurnRequestId,
          decision: { sendAt },
        },
      });
      return { entry, explanation };
    };
    const cancel = async ({
      id,
      threadId,
    }: {
      id: string;
      threadId: string;
    }) => {
      expect(await read("cancel", threadId)).toEqual({
        ok: true,
        threadId,
        queuedMessageId: id,
      });
      expect(await queue(threadId)).toEqual([]);
      expect((await cli("cancel", threadId, "--json")).exitCode).not.toBe(0);
    };

    await buildRetry(dir, INTEGRATION_APP_VERSION, "preview");
    const row = await plugins.install({ source: "path:" + dir });
    expect(row.status, row.statusDetail ?? pluginId).toBe("running");
    const help = await cli("--help");
    expect(help.exitCode).toBe(0);
    const skipped = await declined();
    await limit("24 hours");
    const first = await scheduled();
    await plugins.disable({ pluginId });
    await rename(dir, old);
    await buildRetry(dir, INTEGRATION_APP_VERSION);
    await enable();
    expect(await cli("--help")).toEqual(help);
    expect((await plugins.getSettings({ pluginId })).values).toEqual({
      maximumWait: "24 hours",
    });
    expect(await read("explain", first.entry.threadId)).toEqual(
      first.explanation,
    );
    expect(await read("status")).toEqual({ retries: [first.entry] });
    await cancel(first.entry);
    await limit("6 hours");
    await declined();
    await expect(limit("12 hours")).rejects.toThrow();
    expect((await plugins.getSettings({ pluginId })).values).toEqual({
      maximumWait: "6 hours",
    });
    await limit("No limit");
    const second = await scheduled();
    expect(await read("status", skipped)).toEqual({ retries: [] });
    await plugins.disable({ pluginId });
    await rename(dir, join(root, "new"));
    await rename(old, dir);
    await enable();
    expect((await plugins.getSettings({ pluginId })).values).toEqual({
      maximumWait: "No limit",
    });
    expect(await read("explain", second.entry.threadId)).toEqual(
      second.explanation,
    );
    expect(await read("status")).toEqual({ retries: [second.entry] });
    await cancel(second.entry);
  }));
