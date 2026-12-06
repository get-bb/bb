import { archiveThread, markThreadDeleted } from "@bb/db";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/node";
import { threadCountResponseSchema } from "@bb/server-contract";
import { describe, expect, it } from "vitest";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

async function count(harness: TestAppHarness, query: string) {
  const response = await harness.app.request(`/api/v1/threads/count${query}`);
  expect(response.status).toBe(200);
  return threadCountResponseSchema.parse(await readJson(response));
}

describe("GET /threads/count", () => {
  it("counts and groups without listing, excluding archived threads by default", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-thread-count",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/thread-count-source",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/thread-count-source",
      });
      const root = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        status: "active",
      });
      seedThread(harness.deps, {
        environmentId: environment.id,
        parentThreadId: root.id,
        projectId: project.id,
        status: "active",
      });
      const archived = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        status: "idle",
      });
      archiveThread(harness.db, harness.deps.hub, archived.id);

      expect(await count(harness, "")).toEqual({ total: 2 });
      expect(await count(harness, "?includeArchived=true")).toEqual({
        total: 3,
      });
      expect(await count(harness, "?status=active")).toEqual({ total: 2 });
      expect(await count(harness, "?parentThreadId=none")).toEqual({
        total: 1,
      });
      expect(await count(harness, `?parentThreadId=${root.id}`)).toEqual({
        total: 1,
      });
      expect(await count(harness, `?hostId=${host.id}`)).toEqual({ total: 2 });

      const grouped = await count(harness, "?groupBy=host");
      expect(grouped.total).toBe(2);
      expect(grouped.groups).toEqual([{ key: host.id, count: 2 }]);
      expect((await count(harness, "")).groups).toBeUndefined();
    });
  });

  it("counts archived and hidden threads through the SDK only when asked, as a boolean or the string, and never a deleted one", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-thread-count-flags",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/thread-count-flags-source",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/thread-count-flags-source",
      });
      const seed = (visibility: "visible" | "hidden") =>
        seedThread(harness.deps, {
          environmentId: environment.id,
          projectId: project.id,
          status: "idle",
          visibility,
        });
      seed("visible");
      const archived = [seed("visible"), seed("visible")];
      for (let index = 0; index < 4; index += 1) {
        seed("hidden");
      }
      const archivedHidden = Array.from({ length: 8 }, () => seed("hidden"));
      const deleted = [seed("visible"), seed("hidden")];
      for (const thread of [...archived, ...archivedHidden]) {
        archiveThread(harness.db, harness.deps.hub, thread.id);
      }
      for (const thread of deleted) {
        markThreadDeleted(harness.db, harness.deps.hub, {
          threadId: thread.id,
        });
      }
      const sdk = createBbSdk({
        transport: createHttpTransport({
          baseUrl: "http://localhost",
          runtime: "node",
          fetch: async (input, init) =>
            harness.app.fetch(new Request(input, init)),
        }),
      });
      const total = async (
        args: Parameters<typeof sdk.threads.count>[0],
      ): Promise<number> => (await sdk.threads.count(args)).total;

      expect(await total(undefined)).toBe(1);
      for (const off of [false, "false"] as const) {
        expect(await total({ includeArchived: off, includeHidden: off })).toBe(
          1,
        );
      }
      for (const on of [true, "true"] as const) {
        expect(await total({ includeArchived: on })).toBe(3);
        expect(await total({ includeHidden: on })).toBe(5);
        expect(await total({ includeArchived: on, includeHidden: on })).toBe(
          15,
        );
        expect(await total({ includeArchived: on, includeHidden: false })).toBe(
          3,
        );
      }
      await expect(
        sdk.threads.count({
          groupBy: "project",
          includeArchived: true,
          includeHidden: true,
        }),
      ).resolves.toEqual({
        total: 15,
        groups: [{ key: project.id, count: 15 }],
      });
    });
  });
});
