import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  createProject,
  createThread,
  getOwnerUserId,
  threads,
  upsertHost,
  noopNotifier,
  type DbConnection,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import type { Logger } from "@bb/logger";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAiServices } from "../../../src/services/ai/ai-services.js";
import {
  createPluginService,
  type PluginService,
} from "../../../src/services/plugins/plugin-service.js";
import { createNoopTelemetryService } from "../../../src/services/system/telemetry.js";
import { testLogger } from "../../helpers/test-app.js";

const modules = resolve(import.meta.dirname, "../../../node_modules");
const source = `
  import { index, text } from "drizzle-orm/sqlite-core";
  import { definePlugin } from "@get-bb/plugin/server";
  import { Database, tablesOf, threads } from "@get-bb/plugin/bb-only/tables";
  const stars = tablesOf("stars")("stars", {
    id: text("id").primaryKey(),
    threadId: text("thread_id").notNull().references(() => threads.id, { onDelete: "cascade" }),
  }, (row) => [index("stars__stars_thread").on(row.threadId)]);
  export default definePlugin({
    inject: [Database],
    apply(ctx) {
      const db = ctx.database.open(stars);
      globalThis.__stars = {
        add: (threadId) => void db.insert(stars).values({ id: "star_" + threadId, threadId }).run(),
        list: () => db.select({ id: stars.id }).from(stars).all().map(({ id }) => id),
      };
    },
  });
`;
interface Stars {
  add(threadId: string): void;
  list(): string[];
}
const stars = () => (globalThis as unknown as { __stars: Stars }).__stars;

describe("tables of a plugin in bb's database", () => {
  let dir: string;
  let root: string;
  let db: DbConnection;
  let service: PluginService | undefined;

  const start = async (bundled: boolean) => {
    service = createPluginService({
      aiServices: createAiServices({ changed: () => {} }),
      telemetry: createNoopTelemetryService(),
      db,
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginChanged: () => {},
        onWatchedTargets: () => () => {},
        notifyPluginSignal: () => 0,
        notifySystem: () => {},
      },
      logger: testLogger as unknown as Logger,
      dataDir: join(dir, "data"),
      appVersion: "0.9.0",
      bundledPlugins: bundled
        ? [
            {
              name: "stars",
              pluginId: "stars",
              autoInstall: true,
              rootDir: root,
              defaultEnabled: true,
            },
          ]
        : [],
      loadTimeoutMs: 20_000,
    });
    await service.start();
    return service;
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bb-plugin-tables-"));
    root = join(dir, "bb-plugin-stars");
    db = createMigratedConnection();
    await mkdir(join(root, "node_modules", "@get-bb"), { recursive: true });
    for (const name of ["drizzle-orm", "@get-bb/plugin"])
      await symlink(
        join(modules, name),
        join(root, "node_modules", name),
        "dir",
      );
    await writeFile(join(root, "server.ts"), source);
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        name: "bb-plugin-stars",
        version: "0.1.0",
        type: "module",
        bb: {
          name: "Stars",
          description: "Test plugin.",
          branding: { icon: "Zap" },
          server: "./server.ts",
        },
      }),
    );
  });
  afterEach(async () => {
    await service?.stop();
    service = undefined;
    await rm(dir, { recursive: true, force: true });
  });

  it("keeps the rows between starts, and drops those of a deleted thread while it is off", async () => {
    const running = await start(true);
    expect(running.list()).toMatchObject([
      { id: "stars", status: "running", statusDetail: null },
    ]);
    const host = upsertHost(db, noopNotifier, {
      name: "h",
      type: "persistent",
    });
    const { project } = createProject(db, noopNotifier, {
      name: "p",
      source: { type: "local_path", hostId: host.id, path: "/tmp/p" },
    });
    const [first, second] = [1, 2].map(() =>
      createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        createdByUserId: getOwnerUserId(db),
      }),
    );
    const old = stars();
    old.add(first!.id);
    old.add(second!.id);
    expect(() => old.add("thr_missing")).toThrow(/FOREIGN KEY/);
    await running.stop();
    expect(() => old.list()).toThrow();

    db.delete(threads).where(eq(threads.id, first!.id)).run();
    expect(db.all(sql`SELECT id FROM stars__stars`)).toHaveLength(1);

    await start(true);
    expect(stars().list()).toEqual(["star_" + second!.id]);
  });

  it("is only for the plugins that ship with bb", async () => {
    const running = await start(false);
    await running.installPath(root).catch(() => {});
    expect(running.list()).toMatchObject([
      {
        id: "stars",
        status: "error",
        statusDetail: expect.stringContaining("Only plugins that ship with bb"),
      },
    ]);
  });
});
