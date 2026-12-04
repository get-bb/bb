import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAppSettings, setAppSettings } from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import { defaultAppSettings } from "@bb/domain";
import { withTestHarness } from "../helpers/test-app.js";
import { DEFAULTS } from "@bb/config/defaults";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appInstallFromServerConfig,
  createTelemetryService,
  runWithTelemetryRequest,
} from "../../src/services/system/telemetry.js";

const URL = "https://telemetry.test/api/telemetry/v1/batch";

interface SentBatch {
  v: number;
  install_id: string;
  common: Record<string, unknown>;
  events: {
    id: string;
    name: string;
    timestamp: string;
    properties: Record<string, unknown>;
  }[];
}

function createTestLogger() {
  return {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  };
}

describe("telemetry service", () => {
  let dataDir: string;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  let clock: Date;

  function sent(): SentBatch[] {
    return fetchMock.mock.calls.map(([url, init]) => {
      expect(url).toBe(URL);
      return JSON.parse(String(init?.body)) as SentBatch;
    });
  }

  function baseArgs() {
    return {
      url: URL,
      appInstall: null,
      appSurface: "web" as const,
      appVersion: "1.2.3",
      dataDir,
      telemetryEnabled: true,
      enabled: true,
      logger: createTestLogger(),
      fetch: fetchMock,
      now: () => clock,
      flushIntervalMs: 3_600_000,
    };
  }

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "bb-telemetry-test-"));
    fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(null, { status: 200 }));
    clock = new Date("2026-11-30T10:00:00.000Z");
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it("batches events with a stable anonymous install id", async () => {
    const telemetry = await createTelemetryService(baseArgs());

    telemetry.capture({ name: "app_started" });
    runWithTelemetryRequest(
      { appSurface: "desktop", accessRoute: "connect" },
      () => {
        telemetry.capture({
          name: "plugin_use",
          properties: { plugin_id: "github" },
        });
      },
    );
    expect(fetchMock).not.toHaveBeenCalled();
    await telemetry.flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const persistedId = (
      await readFile(join(dataDir, "telemetry-id-v2"), "utf8")
    ).trim();
    expect(persistedId).toMatch(/^[0-9a-f]{32}$/);
    const [batch] = sent();
    expect(batch).toMatchObject({
      v: 1,
      install_id: persistedId,
      common: {
        app_version: "1.2.3",
        arch: process.arch,
        platform: process.platform,
      },
    });
    expect(batch?.events).toEqual([
      {
        id: expect.any(String),
        name: "app_started",
        timestamp: clock.toISOString(),
        properties: { app_surface: "web" },
      },
      {
        id: expect.any(String),
        name: "plugin_use",
        timestamp: clock.toISOString(),
        properties: {
          plugin_id: "github",
          app_surface: "desktop",
          access_route: "connect",
        },
      },
    ]);
    await telemetry.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(readdir(dataDir)).resolves.toEqual(["telemetry-id-v2"]);
  });

  it("sends thread and message counts once their day is over", async () => {
    const telemetry = await createTelemetryService(baseArgs());
    telemetry.count({
      name: "thread_created",
      provider: "codex",
      isChildThread: false,
    });
    telemetry.count({
      name: "message_sent",
      provider: "codex",
      initiator: "user",
      isChildThread: false,
      messageSource: "thread_create",
    });
    telemetry.count({
      name: "message_sent",
      provider: "codex",
      initiator: "user",
      isChildThread: false,
      messageSource: "thread_send",
    });
    telemetry.count({
      name: "thread_created",
      provider: "claude-code",
      initiator: "automation",
      isChildThread: true,
    });

    await telemetry.flush();
    expect(
      sent().flatMap((batch) => batch.events.map((event) => event.name)),
    ).not.toContain("usage_counts");

    clock = new Date("2026-12-01T00:00:05.000Z");
    telemetry.count({
      name: "message_sent",
      provider: "codex",
      initiator: "user",
      isChildThread: false,
      messageSource: "thread_send",
    });
    await telemetry.flush();

    const counts = sent()
      .flatMap((batch) => batch.events)
      .filter((event) => event.name === "usage_counts");
    expect(counts).toEqual([
      {
        id: expect.any(String),
        name: "usage_counts",
        timestamp: "2026-11-30T00:00:00.000Z",
        properties: {
          period: "day",
          period_start: "2026-11-30T00:00:00.000Z",
          provider: "codex",
          threads_created: 1,
          messages_sent: 0,
        },
      },
      {
        id: expect.any(String),
        name: "usage_counts",
        timestamp: "2026-11-30T00:00:00.000Z",
        properties: {
          period: "day",
          period_start: "2026-11-30T00:00:00.000Z",
          provider: "codex",
          initiator: "user",
          threads_created: 0,
          messages_sent: 2,
        },
      },
      {
        id: expect.any(String),
        name: "usage_counts",
        timestamp: "2026-11-30T00:00:00.000Z",
        properties: {
          period: "day",
          period_start: "2026-11-30T00:00:00.000Z",
          provider: "claude-code",
          initiator: "automation",
          threads_created: 1,
          messages_sent: 0,
        },
      },
    ]);

    await telemetry.stop();
    const last = sent().at(-1)?.events;
    expect(last).toEqual([
      expect.objectContaining({
        name: "usage_counts",
        properties: expect.objectContaining({
          period: "day",
          period_start: "2026-12-01T00:00:00.000Z",
          messages_sent: 1,
        }),
      }),
    ]);
  });

  it("also sends each thread and message as its own event within the minute", async () => {
    const telemetry = await createTelemetryService(baseArgs());
    runWithTelemetryRequest(
      { appSurface: "desktop", accessRoute: "loopback" },
      () => {
        telemetry.count({
          name: "thread_created",
          provider: "codex",
          initiator: "user",
          isChildThread: true,
        });
        telemetry.count({
          name: "message_sent",
          provider: "codex",
          initiator: "user",
          isChildThread: true,
          messageSource: "queued_message",
        });
      },
    );
    telemetry.count({
      name: "thread_created",
      provider: "pi",
      isChildThread: false,
    });
    await telemetry.flush();

    expect(sent()).toHaveLength(1);
    expect(sent()[0]?.events).toEqual([
      {
        id: expect.any(String),
        name: "thread_created",
        timestamp: clock.toISOString(),
        properties: {
          provider: "codex",
          initiator: "user",
          is_child_thread: true,
          app_surface: "desktop",
          access_route: "loopback",
        },
      },
      {
        id: expect.any(String),
        name: "user_message_sent",
        timestamp: clock.toISOString(),
        properties: {
          provider: "codex",
          initiator: "user",
          is_child_thread: true,
          message_source: "queued_message",
          app_surface: "desktop",
          access_route: "loopback",
        },
      },
      {
        id: expect.any(String),
        name: "thread_created",
        timestamp: clock.toISOString(),
        properties: {
          provider: "pi",
          is_child_thread: false,
          app_surface: "web",
        },
      },
    ]);
  });

  it("gives up per-thread and per-message events first when the queue is full", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    const telemetry = await createTelemetryService(baseArgs());
    telemetry.capture({ name: "app_started" });
    for (let index = 0; index < 1_200; index += 1) {
      telemetry.count({
        name: "message_sent",
        provider: "codex",
        isChildThread: false,
        messageSource: "thread_send",
      });
    }
    telemetry.capture({ name: "telemetry_disabled" });
    await telemetry.flush();

    const persisted = JSON.parse(
      await readFile(join(dataDir, "telemetry-outbox.json"), "utf8"),
    ) as {
      counts: { messages_sent: number }[];
      queue: { name: string }[];
      inflight: { name: string }[];
    };
    const kept = [...persisted.inflight, ...persisted.queue].map(
      (event) => event.name,
    );
    expect(kept).toHaveLength(1_000);
    expect(kept[0]).toBe("app_started");
    expect(kept.at(-1)).toBe("telemetry_disabled");
    expect(kept.filter((name) => name === "user_message_sent")).toHaveLength(
      998,
    );
    expect(persisted.counts).toEqual([
      expect.objectContaining({ messages_sent: 1_200 }),
    ]);
  });

  it("keeps unsent telemetry on disk and resends the same ids after a restart", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    const first = await createTelemetryService(baseArgs());
    first.capture({ name: "app_started" });
    first.count({
      name: "thread_created",
      provider: "codex",
      isChildThread: false,
    });
    await first.stop();
    const failedIds = sent()[0]?.events.map((event) => event.id);
    expect(failedIds).toHaveLength(3);
    await expect(readdir(dataDir)).resolves.toContain("telemetry-outbox.json");

    fetchMock.mockReset();
    fetchMock.mockImplementation(
      async () => new Response(null, { status: 200 }),
    );
    const second = await createTelemetryService(baseArgs());
    await second.flush();
    expect(sent()[0]?.events.map((event) => event.id)).toEqual(failedIds);
    await expect(readdir(dataDir)).resolves.toEqual(["telemetry-id-v2"]);
  });

  it("drops a batch the endpoint rejects for good but retries server errors", async () => {
    fetchMock.mockImplementation(
      async () => new Response(null, { status: 503 }),
    );
    const telemetry = await createTelemetryService(baseArgs());
    telemetry.capture({ name: "app_started" });
    await telemetry.flush();
    await telemetry.flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockImplementation(
      async () => new Response(null, { status: 400 }),
    );
    await telemetry.flush();
    await telemetry.flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await expect(readdir(dataDir)).resolves.toEqual(["telemetry-id-v2"]);
  });

  it("tags batches with how bb was installed without sending any commits", async () => {
    const commit = "a".repeat(40);
    const installs = [
      appInstallFromServerConfig({}),
      appInstallFromServerConfig({ BB_APP_INSTALL_KIND: "npm" }),
      appInstallFromServerConfig({
        BB_APP_INSTALL_KIND: "source",
        BB_APP_SOURCE_COMMIT: commit,
        BB_APP_SOURCE_ORIGIN: "official",
      }),
      appInstallFromServerConfig({
        BB_APP_INSTALL_KIND: "source",
        BB_APP_SOURCE_COMMIT: commit,
        BB_APP_SOURCE_ORIGIN: "fork",
      }),
    ];
    for (const appInstall of installs) {
      const telemetry = await createTelemetryService({
        ...baseArgs(),
        appInstall,
      });
      telemetry.capture({ name: "app_started" });
      await telemetry.flush();
    }

    const common = sent().map((batch) => batch.common);
    expect(common[0]).toMatchObject({
      install_kind: "unmanaged",
      node_version: process.version,
    });
    expect(common[0]).not.toHaveProperty("source_origin");
    expect(common[1]).toMatchObject({ install_kind: "npm" });
    expect(common[2]).toMatchObject({
      install_kind: "source",
      source_origin: "official",
    });
    expect(common[3]).toMatchObject({
      install_kind: "source",
      source_origin: "fork",
    });
    for (const batch of sent()) {
      expect(JSON.stringify(batch)).not.toContain(commit);
    }
  });

  it("reuses the persisted install id across restarts", async () => {
    const first = await createTelemetryService(baseArgs());
    first.capture({ name: "app_started" });
    await first.flush();
    const second = await createTelemetryService(baseArgs());
    second.capture({ name: "app_started" });
    await second.flush();

    const ids = sent().map((batch) => batch.install_id);
    expect(ids[0]).toBe(ids[1]);
  });

  it.each([
    {
      url: "",
      appVersion: "1.2.3",
      enabled: true,
      label: "there is no telemetry URL",
    },
    {
      url: URL,
      appVersion: "1.2.3",
      enabled: false,
      label: "the user opted out",
    },
    {
      url: URL,
      appVersion: DEFAULTS.appVersion,
      enabled: true,
      label: "the release version is unresolved",
    },
  ])("is fully inert when $label", async ({ url, appVersion, enabled }) => {
    const telemetry = await createTelemetryService({
      ...baseArgs(),
      url,
      appVersion,
      enabled,
    });
    telemetry.setEnabled(true);
    telemetry.capture({ name: "app_started" });
    telemetry.count({
      name: "thread_created",
      provider: "codex",
      isChildThread: false,
    });
    await telemetry.stop();

    expect(fetchMock).not.toHaveBeenCalled();
    await expect(readdir(dataDir)).resolves.toEqual([]);
  });

  it("honors persisted opt-out at startup and changes without restarting", async () => {
    const db = createMigratedConnection();
    try {
      setAppSettings(db, { ...getAppSettings(db), telemetryEnabled: false });
      const args = {
        ...baseArgs(),
        telemetryEnabled: getAppSettings(db).telemetryEnabled,
      };
      const telemetry = await createTelemetryService(args);
      telemetry.capture({ name: "app_started" });
      telemetry.count({
        name: "thread_created",
        provider: "codex",
        isChildThread: false,
      });
      await telemetry.stop();
      expect(fetchMock).not.toHaveBeenCalled();

      setAppSettings(db, { ...getAppSettings(db), telemetryEnabled: true });
      telemetry.setEnabled(true);
      telemetry.capture({ name: "app_started" });
      await telemetry.flush();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Opting out sends what was recorded while on, then keeps nothing.
      telemetry.count({
        name: "thread_created",
        provider: "codex",
        isChildThread: false,
      });
      telemetry.capture({ name: "telemetry_disabled" });
      setAppSettings(db, { ...getAppSettings(db), telemetryEnabled: false });
      telemetry.setEnabled(false);
      await telemetry.flush();
      telemetry.capture({ name: "app_started" });
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      expect(sent()[1]?.events.map((event) => event.name)).toEqual([
        "thread_created",
        "telemetry_disabled",
        "usage_counts",
      ]);

      const restarted = await createTelemetryService({
        ...args,
        telemetryEnabled: getAppSettings(db).telemetryEnabled,
      });
      restarted.capture({ name: "app_started" });
      await restarted.stop();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await expect(readdir(dataDir)).resolves.toEqual(["telemetry-id-v2"]);
    } finally {
      db.$client.close();
    }
  });

  it("updates the cached preference only after valid settings writes", async () => {
    await withTestHarness(async (harness) => {
      const telemetry = await createTelemetryService({
        ...baseArgs(),
        telemetryEnabled: getAppSettings(harness.db).telemetryEnabled,
      });
      harness.deps.telemetry = telemetry;
      const put = (settings: object) =>
        harness.app.request("/api/v1/settings/general", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(settings),
        });
      const sentNames = () =>
        sent().flatMap((batch) => batch.events.map((event) => event.name));

      telemetry.capture({ name: "app_started" });
      expect(
        (await put({ ...defaultAppSettings, telemetryEnabled: false })).status,
      ).toBe(200);
      await vi.waitFor(() =>
        expect(sentNames()).toEqual(["app_started", "telemetry_disabled"]),
      );
      telemetry.capture({ name: "app_started" });
      expect(
        (await put({ ...defaultAppSettings, telemetryEnabled: false })).status,
      ).toBe(200);
      expect((await put({ telemetryEnabled: true })).status).toBe(400);
      const { telemetryEnabled, ...legacy } = defaultAppSettings;
      expect(telemetryEnabled).toBe(true);
      expect((await put(legacy)).status).toBe(200);
      telemetry.capture({ name: "app_started" });
      await telemetry.flush();
      expect(sentNames()).toEqual(["app_started", "telemetry_disabled"]);

      expect((await put(defaultAppSettings)).status).toBe(200);
      telemetry.capture({ name: "app_started" });
      await telemetry.flush();
      expect(sentNames()).toEqual([
        "app_started",
        "telemetry_disabled",
        "app_started",
      ]);
    });
  });
});
