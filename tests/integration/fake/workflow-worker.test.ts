import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildWorkflowFixture } from "../helpers/workflow-fixture.js";
import { createNodeBbSdk } from "@bb/sdk";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { RetryDecisions } from "@bb/plugin-pilots/retry-api";
import { buildRetry } from "@bb/plugin-pilots/retry";
import fault from "../fixtures/retry-fault.js";
import worker from "../fixtures/workflow-worker.js";
import { INTEGRATION_APP_VERSION } from "../helpers/builtin-plugin-fixture.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import {
  createProjectFixture,
  createReadyHostThread,
} from "../helpers/fixtures.js";
import { withHarness } from "../helpers/harness.js";
import { scaleTimeoutMs } from "../helpers/time.js";

const pluginId = "workflow-worker-pilot";
const timeout = scaleTimeoutMs(15000);
const source = (body: string) =>
  `export const meta={name:"worker",description:"Installed test"};${body}`;

it(
  "runs stock workflow scripts, reuses completed results and recovers an interrupted installed worker",
  () =>
    withHarness(async (h) => {
      const request = createIntegrationFetch(h.server.localAuthorization);
      const { plugins, threads } = createNodeBbSdk({
        baseUrl: h.serverUrl,
        fetch: request,
      });
      const project = await createProjectFixture(h, { name: "Workflows" });
      const { thread } = await createReadyHostThread(h, {
        projectId: project.id,
        workspace: { type: "unmanaged", path: h.repoDir },
      });
      const command = async (id: string, ...argv: string[]) => {
        const response = await request(
          h.serverUrl + "/api/v1/plugins/" + id + "/cli",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              argv: [...argv, "--json"],
              projectId: project.id,
              threadId: thread.id,
              cwd: h.repoDir,
            }),
          },
        );
        expect(response.status).toBe(200);
        const data = z
          .object({
            exitCode: z.number(),
            stdout: z.string(),
            stderr: z.string(),
          })
          .parse(await response.json());
        expect(data.exitCode, data.stderr + data.stdout).toBe(0);
        return data.stdout.trim();
      };
      const cli = (...args: string[]) => command(pluginId, ...args);
      const read = async (...args: string[]): Promise<unknown> =>
        JSON.parse(await cli(...args));
      const run = async (...args: string[]) =>
        z.object({ runId: z.string() }).parse(await read("run", ...args)).runId;
      const history = async (id: string) =>
        (await cli("history", id))
          .split("\n")
          .map((line): unknown => JSON.parse(line));
      const check = async (id: string, status: string, details: object = {}) =>
        vi.waitFor(
          async () => {
            const result = await read("status", id);
            expect(result).toMatchObject({
              status,
              notification: { outcome: "delivered", attemptCount: 1 },
              ...details,
            });
          },
          { timeout },
        );
      const running = async (id: string) => {
        const entry = await vi.waitFor(
          async () => {
            const rows = await history(id);
            const { childThreadId } = z
              .object({
                status: z.literal("running"),
                childThreadId: z.string(),
              })
              .parse(rows[1]);
            expect(
              (await threads.get({ threadId: childThreadId })).status,
            ).toBe("active");
            return childThreadId;
          },
          { timeout },
        );
        return entry;
      };
      const root = h.server.config.dataDir;
      const dir = join(root, "worker");
      const old = join(root, "old-worker");
      const next = join(root, "next-worker");
      await buildWorkflowFixture(dir, pluginId, "workflow-worker-preview");
      await buildWorkflowFixture(
        next,
        pluginId,
        "workflow-worker",
        worker.services,
      );
      const enabled = (row: Awaited<ReturnType<typeof plugins.install>>) => {
        expect(row.status, row.statusDetail ?? "worker").toBe("running");
        expect(row.services).toEqual([
          { name: "workflow-worker", state: "running" },
        ]);
      };
      const swap = async (from: string, to: string) => {
        await plugins.disable({ pluginId });
        await rename(dir, to);
        await rename(from, dir);
        enabled(await plugins.enable({ pluginId }));
      };
      const folder = join(h.repoDir, ".bb", "workflows");
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "named.js"),
        source('return await agent("review");'),
      );
      const script = source(
        'const result=await workflow("named");return result.includes("review");',
      );
      enabled(await plugins.install({ source: "path:" + dir }));
      await plugins.updateSettings({ pluginId, values: { maxActiveRuns: 1 } });
      expect(await read("validate", "--name", "named")).toMatchObject({
        valid: true,
      });
      const first = await run("--script", script);
      await check(first, "succeeded", {
        result: true,
        settings: { maxActiveRuns: 1 },
      });
      expect(await history(first)).toMatchObject([
        { id: first },
        { type: "call", source: "live", status: "succeeded" },
        { totalCalls: 1 },
      ]);
      await swap(next, old);
      await check(first, "succeeded", { result: true });
      const second = await run("--script", script, "--resume", first);
      await check(second, "succeeded", {
        result: true,
        resumedFromRunId: first,
        settings: { maxActiveRuns: 1 },
      });
      expect(await history(second)).toMatchObject([
        { id: second },
        { type: "call", source: "cached", status: "succeeded" },
        { totalCalls: 1 },
      ]);
      await plugins.updateSettings({ pluginId, values: { maxActiveRuns: 2 } });
      const fresh = await run("--script", script);
      await check(fresh, "succeeded", {
        result: true,
        settings: { maxActiveRuns: 2 },
      });
      expect(await history(fresh)).toMatchObject([
        { id: fresh },
        { type: "call", source: "live", status: "succeeded" },
        { totalCalls: 1 },
      ]);
      const retryDir = join(root, "retry");
      await buildRetry(retryDir, INTEGRATION_APP_VERSION);
      const retry = await plugins.install({ source: "path:" + retryDir });
      expect(retry.status, retry.statusDetail ?? "retry").toBe("running");
      const choose = (pluginId: string) =>
        plugins.experimental_useServiceProvider({
          contractId: RetryDecisions.id,
          pluginId,
        });
      await choose(retry.id);
      const faultDir = await buildWorkflowFixture(
        join(root, "refusal"),
        "retry-fault",
        "retry-fault",
        fault.services,
      );
      const refused = vi.fn();
      vi.stubGlobal("__bbTestWorkflowRefusal", refused);
      let failed: string;
      try {
        const broken = await plugins.install({ source: "path:" + faultDir });
        await choose(broken.id);
        failed = await run(
          "--script",
          source('return await agent("fail_turn:simulated");'),
        );
        await vi.waitFor(() => expect(refused).toHaveBeenCalled(), { timeout });
        const { childThreadId } = z
          .object({ childThreadId: z.string() })
          .parse((await history(failed))[1]);
        expect(await read("status", failed)).toMatchObject({
          status: "running",
          notification: { attemptCount: 0 },
        });
        const explain = async (): Promise<unknown> =>
          JSON.parse(await command(retry.id, "explain", childThreadId));
        await vi.waitFor(
          async () =>
            expect(await explain()).toMatchObject({
              diagnostic: {
                decision: { kind: "decline", reason: "not-retryable" },
              },
            }),
          { timeout },
        );
        await choose(retry.id);
        await check(failed, "failed");
        expect(await history(failed)).toMatchObject([
          { id: failed },
          { childThreadId, providerRetryAttempts: 0, status: "failed" },
          { totalCalls: 1 },
        ]);
        expect(await threads.queue.list({ threadId: childThreadId })).toEqual(
          [],
        );
        await plugins.disable({ pluginId: broken.id });
        await plugins.disable({ pluginId: retry.id });
      } finally {
        vi.unstubAllGlobals();
      }
      const held = await run(
        "--script",
        source('return await agent("hold_turn");'),
      );
      const original = await running(held);
      await plugins.disable({ pluginId });
      await vi.waitFor(
        async () =>
          expect((await threads.get({ threadId: original })).status).toBe(
            "idle",
          ),
        { timeout },
      );
      enabled(await plugins.enable({ pluginId }));
      const replacement = await running(held);
      expect(await read("status", held)).toMatchObject({
        notification: { attemptCount: 0 },
      });
      expect(replacement).not.toBe(original);
      expect(await read("stop", held)).toEqual({ runId: held, stopped: true });
      await check(held, "cancelled");
      expect(await read("stop", held)).toEqual({ runId: held, stopped: false });
      await swap(old, next);
      await check(held, "cancelled");
      await check(fresh, "succeeded", { result: true });
      expect(await read("list")).toMatchObject([
        { id: held },
        { id: failed },
        { id: fresh },
        { id: second },
        { id: first },
      ]);
      await plugins.disable({ pluginId });
    }),
  scaleTimeoutMs(60000),
);
