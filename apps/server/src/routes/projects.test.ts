import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  closeSession,
  createConnection,
  createPendingInteraction,
  environments,
  hosts,
  projects,
  projectSources,
  threads,
  upsertProjectExecutionDefaults,
} from "@bb/db";
import {
  createBuiltinPlanCommandTextInput,
  formatClientTurnRequestIdSuffix,
  threadScope,
  turnScope,
} from "@bb/domain";
import { sidebarBootstrapResponseSchema } from "@bb/server-contract";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  seedEnvironment,
  seedEvent,
  seedHost,
  seedHostSession,
  seedProjectWithSource,
  seedQueuedMessage,
  seedThread,
} from "../../test/helpers/seed.js";
import { textInput } from "../../test/helpers/prompt-input.js";
import { withTestHarness } from "../../test/helpers/test-app.js";
import { HOST_RECONNECT_GRACE_MS } from "../constants.js";
import { registerProjectRoutes } from "./projects.js";

vi.mock("node:zlib", { spy: true });

const sidebarPath = "/api/v1/sidebar-bootstrap";

function responseETag(response: Response): string {
  const etag = response.headers.get("etag");
  if (etag === null) throw new Error("Missing sidebar ETag");
  return etag;
}

describe("sidebar bootstrap caching", () => {
  it("compresses each sidebar snapshot on demand and revalidates both representations", async () => {
    await withTestHarness(async ({ app, deps }) => {
      const host = seedHost(deps);
      const { project } = seedProjectWithSource(deps, { hostId: host.id });
      seedThread(deps, {
        projectId: project.id,
        title: "Release ".repeat(256),
      });

      const gzip = vi.mocked(gzipSync);
      gzip.mockClear();
      const initial = await app.request(sidebarPath);
      expect(initial.status).toBe(200);
      expect(initial.headers.get("cache-control")).toBe("private, no-cache");
      expect(initial.headers.get("vary")).toMatch(/\bAccept-Encoding\b/i);
      expect(initial.headers.get("content-type")).toMatch(
        /^application\/json\b/,
      );
      expect(initial.headers.has("content-encoding")).toBe(false);
      const etag = responseETag(initial);
      const json = await initial.text();
      sidebarBootstrapResponseSchema.parse(JSON.parse(json));

      const excluded = await app.request(sidebarPath, {
        headers: { "accept-encoding": "gzip;q=0" },
      });
      expect(excluded.status).toBe(200);
      expect(excluded.headers.has("content-encoding")).toBe(false);
      expect(await excluded.text()).toBe(json);

      for (const validator of [
        etag,
        `"other,tag", , ${etag.replace(/^W\//, "")}`,
        "*",
      ]) {
        const warm = await app.request(sidebarPath, {
          headers: { "if-none-match": validator, "accept-encoding": "gzip" },
        });
        expect(warm.status).toBe(304);
        expect(warm.headers.get("etag")).toBe(etag);
        expect(warm.headers.get("cache-control")).toBe("private, no-cache");
        expect(warm.headers.get("vary")).toMatch(/\bAccept-Encoding\b/i);
        expect(warm.headers.has("content-encoding")).toBe(false);
        expect(await warm.text()).toBe("");
      }
      expect(gzip).not.toHaveBeenCalled();

      const compressed = await app.request(sidebarPath, {
        headers: { "accept-encoding": "gzip" },
      });
      expect(compressed.status).toBe(200);
      expect(compressed.headers.get("etag")).toBe(etag);
      expect(compressed.headers.get("cache-control")).toBe("private, no-cache");
      expect(compressed.headers.get("vary")).toMatch(/\bAccept-Encoding\b/i);
      expect(compressed.headers.get("content-encoding")).toBe("gzip");
      const bytes = Buffer.from(await compressed.arrayBuffer());
      expect(gunzipSync(bytes).toString()).toBe(json);
      expect(gzip).toHaveBeenCalledTimes(1);

      const repeated = await app.request(sidebarPath, {
        headers: { "accept-encoding": "GZip;q=0.5" },
      });
      expect(repeated.status).toBe(200);
      expect(repeated.headers.get("etag")).toBe(etag);
      expect(repeated.headers.get("content-encoding")).toBe("gzip");
      expect(Buffer.from(await repeated.arrayBuffer()).equals(bytes)).toBe(
        true,
      );
      expect(gzip).toHaveBeenCalledTimes(1);

      const mismatch = await app.request(sidebarPath, {
        headers: { "if-none-match": 'W/"other,tag", "different"' },
      });
      expect(mismatch.status).toBe(200);
      expect(await mismatch.text()).toBe(json);
    });
  });

  it("refreshes after database writes and only checks metadata on warm requests", async () => {
    await withTestHarness(async ({ config, db, deps }) => {
      const file = join(config.dataDir, "sidebar.sqlite");
      await db.$client.backup(file);
      const queries: string[] = [];
      const reader = createConnection(file, {
        slowQueryThresholdMs: 0,
        slowQueryLogger: { info: ({ sql }) => queries.push(sql) },
      });
      const writer = createConnection(file);
      try {
        const app = new Hono().basePath("/api/v1");
        registerProjectRoutes(app, { ...deps, db: reader });
        const initial = await app.request(sidebarPath);
        expect(initial.status).toBe(200);
        const etag = responseETag(initial);
        const json = await initial.text();
        expect(queries.length).toBeGreaterThan(1);

        for (const validator of [undefined, etag]) {
          queries.length = 0;
          const warm = await app.request(sidebarPath, {
            headers:
              validator === undefined ? {} : { "if-none-match": validator },
          });
          expect(warm.status).toBe(validator === undefined ? 200 : 304);
          expect(await warm.text()).toBe(validator === undefined ? json : "");
          expect(queries).toHaveLength(1);
          expect(queries[0]).toMatch(/total_changes/);
        }

        writer
          .update(projects)
          .set({ name: "External writer" })
          .where(eq(projects.kind, "personal"))
          .run();
        const updated = await app.request(sidebarPath, {
          headers: { "if-none-match": etag },
        });
        expect(updated.status).toBe(200);
        expect(responseETag(updated)).not.toBe(etag);
        expect(
          sidebarBootstrapResponseSchema.parse(await updated.json())
            .personalProject.name,
        ).toBe("External writer");

        reader.$client.exec("BEGIN");
        try {
          reader
            .update(projects)
            .set({ name: "Rolled back" })
            .where(eq(projects.kind, "personal"))
            .run();
          const transient = await app.request(sidebarPath);
          expect(
            sidebarBootstrapResponseSchema.parse(await transient.json())
              .personalProject.name,
          ).toBe("Rolled back");
        } finally {
          reader.$client.exec("ROLLBACK");
        }
        const rolledBack = await app.request(sidebarPath, {
          headers: { "if-none-match": responseETag(updated) },
        });
        expect(rolledBack.status).toBe(304);
      } finally {
        writer.$client.close();
        reader.$client.close();
      }
    });
  });

  it("refreshes after route mutations and direct writes with no hub notification", async () => {
    await withTestHarness(async ({ app, db, deps }) => {
      const host = seedHost(deps);
      const { project, source } = seedProjectWithSource(deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const thread = seedThread(deps, {
        projectId: project.id,
        environmentId: environment.id,
      });
      let etag = responseETag(await app.request(sidebarPath));

      async function refreshed() {
        const response = await app.request(sidebarPath, {
          headers: { "if-none-match": etag },
        });
        expect(response.status).toBe(200);
        const nextETag = responseETag(response);
        expect(nextETag).not.toBe(etag);
        etag = nextETag;
        const sidebar = sidebarBootstrapResponseSchema.parse(
          await response.json(),
        );
        return {
          sidebar,
          project: sidebar.projects[0],
          thread: sidebar.projects[0]?.threads[0],
        };
      }

      db.update(projects)
        .set({ name: "Renamed" })
        .where(eq(projects.id, project.id))
        .run();
      expect((await refreshed()).project?.name).toBe("Renamed");

      db.update(projectSources)
        .set({ path: "/workspace/moved" })
        .where(eq(projectSources.id, source.id))
        .run();
      expect((await refreshed()).project?.sources[0]).toMatchObject({
        path: "/workspace/moved",
      });

      const section = await app.request("/api/v1/thread-sections", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Review" }),
      });
      expect(section.status).toBe(201);
      expect((await refreshed()).sidebar.sections[0]?.name).toBe("Review");

      db.update(threads)
        .set({ title: "New title" })
        .where(eq(threads.id, thread.id))
        .run();
      expect((await refreshed()).thread?.title).toBe("New title");

      db.update(environments)
        .set({ branchName: "bb/next" })
        .where(eq(environments.id, environment.id))
        .run();
      expect((await refreshed()).thread?.environmentBranchName).toBe("bb/next");

      db.update(hosts)
        .set({ phase: "destroyed" })
        .where(eq(hosts.id, host.id))
        .run();
      expect((await refreshed()).thread?.environmentHostLifecycle).toBe(
        "removed",
      );

      createPendingInteraction(db, {
        originKind: "provider",
        providerId: "codex",
        providerRequestId: "request-1",
        providerThreadId: "provider-thread-1",
        turnId: "turn-1",
        payload: "{}",
        threadId: thread.id,
      });
      expect((await refreshed()).thread?.hasPendingInteraction).toBe(true);

      seedQueuedMessage(deps, {
        content: textInput("Run checks"),
        threadId: thread.id,
      });
      expect((await refreshed()).thread?.queuedWork).toBe("waiting");

      upsertProjectExecutionDefaults(db, {
        projectId: project.id,
        providerId: "codex",
        model: "gpt-5",
        permissionMode: "full",
        reasoningLevel: "medium",
        serviceTier: "default",
      });
      expect((await refreshed()).project?.defaultExecutionOptions?.model).toBe(
        "gpt-5",
      );

      db.update(threads)
        .set({ archivedAt: Date.now() })
        .where(eq(threads.id, thread.id))
        .run();
      expect((await refreshed()).project?.threads).toEqual([]);

      db.delete(projects).where(eq(projects.id, project.id)).run();
      expect((await refreshed()).sidebar.projects).toEqual([]);
    });
  });

  it("refreshes plan activity when its provider appears or disappears without a database write", async () => {
    await withTestHarness(async ({ app, deps }) => {
      const codex = deps.providerRegistry.get("codex");
      if (codex === null) throw new Error("Missing Codex provider fixture");
      const host = seedHost(deps);
      const { project } = seedProjectWithSource(deps, { hostId: host.id });
      const providerId = "sidebar-plan";
      const thread = seedThread(deps, {
        projectId: project.id,
        providerId,
        status: "active",
      });
      const requestId = formatClientTurnRequestIdSuffix({
        suffix: "23456789ab",
      });
      seedEvent(deps, {
        threadId: thread.id,
        type: "client/turn/requested",
        scope: threadScope(),
        sequence: 1,
        data: {
          direction: "outbound",
          source: "tell",
          initiator: "user",
          senderThreadId: null,
          requestId,
          input: [createBuiltinPlanCommandTextInput("Inspect the build")],
          target: { kind: "new-turn" },
          request: { method: "turn/start", params: {} },
          execution: {
            model: "gpt-5",
            reasoningLevel: "medium",
            permissionMode: "workspace-write",
            source: "client/turn/requested",
            serviceTier: "default",
          },
        },
      });
      seedEvent(deps, {
        threadId: thread.id,
        type: "turn/input/accepted",
        scope: turnScope("turn-plan"),
        sequence: 2,
        providerThreadId: "provider-plan",
        data: {
          providerThreadId: "provider-plan",
          clientRequestId: requestId,
        },
      });

      async function planCount(response: Response) {
        expect(response.status).toBe(200);
        return sidebarBootstrapResponseSchema.parse(await response.json())
          .projects[0]?.threads[0]?.activity.activePlanModeCount;
      }

      const initial = await app.request(sidebarPath);
      expect(await planCount(initial)).toBe(0);
      const registered = deps.providerRegistry.register({
        ...codex,
        info: { ...codex.info, id: providerId },
      });
      let registeredETag: string;
      try {
        const updated = await app.request(sidebarPath, {
          headers: { "if-none-match": responseETag(initial) },
        });
        expect(await planCount(updated)).toBe(1);
        registeredETag = responseETag(updated);
      } finally {
        registered.dispose();
      }

      const removed = await app.request(sidebarPath, {
        headers: { "if-none-match": registeredETag },
      });
      expect(await planCount(removed)).toBe(0);
      expect(responseETag(removed)).toBe(responseETag(initial));
    });
  });

  it("refreshes when a host disconnects in memory or its reconnect window expires", async () => {
    await withTestHarness(async ({ app, db, deps, hub }) => {
      const { host, session } = seedHostSession(deps);
      const { project } = seedProjectWithSource(deps, { hostId: host.id });
      const environment = seedEnvironment(deps, {
        hostId: host.id,
        projectId: project.id,
      });
      seedThread(deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "active",
      });

      async function getRuntimeStatus(response: Response) {
        return sidebarBootstrapResponseSchema.parse(await response.json())
          .projects[0]?.threads[0]?.runtime.displayStatus;
      }

      const connected = await app.request(sidebarPath);
      expect(await getRuntimeStatus(connected)).toBe("active");
      const connectedETag = responseETag(connected);

      hub.unregisterDaemon(session.id);
      const disconnected = await app.request(sidebarPath, {
        headers: { "if-none-match": connectedETag },
      });
      expect(disconnected.status).toBe(200);
      expect(await getRuntimeStatus(disconnected)).toBe("waiting-for-host");

      const closed = closeSession(db, hub, session.id, "daemon-disconnect");
      if (closed?.closedAt == null)
        throw new Error("Expected a closed daemon session");
      const clock = vi.spyOn(Date, "now").mockReturnValue(closed.closedAt);
      try {
        const grace = await app.request(sidebarPath, {
          headers: { "if-none-match": responseETag(disconnected) },
        });
        expect(grace.status).toBe(200);
        expect(await getRuntimeStatus(grace)).toBe("active");

        clock.mockReturnValue(closed.closedAt + HOST_RECONNECT_GRACE_MS);
        const expired = await app.request(sidebarPath, {
          headers: { "if-none-match": responseETag(grace) },
        });
        expect(expired.status).toBe(200);
        expect(await getRuntimeStatus(expired)).toBe("waiting-for-host");
      } finally {
        clock.mockRestore();
      }
    });
  });
});
