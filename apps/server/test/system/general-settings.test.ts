import { describe, expect, it } from "vitest";
import { getAppSettings } from "@bb/db";
import { appSettingsSchema, defaultAppSettings } from "@bb/domain";
import { systemConfigResponseSchema } from "@bb/server-contract";
import { readJson } from "../helpers/json.js";
import { withTestHarness } from "../helpers/test-app.js";
import {
  seedHostSession,
  seedPrimaryHost,
  seedThreadFixture,
} from "../helpers/seed.js";
import { createMockHubSocket } from "../helpers/mock-hub-socket.js";

describe("general settings", () => {
  it("persists idle timeout changes, pushes them to daemons and preserves them for older clients", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      const socket = createMockHubSocket();
      harness.hub.registerDaemon(session.id, host.id, socket);
      const put = (settings: unknown) =>
        harness.app.request("/api/v1/settings/general", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(settings),
        });
      for (const minutes of [5, 60, 0]) {
        const response = await put({
          ...defaultAppSettings,
          idleProviderSessionTimeoutMinutes: minutes,
        });
        expect(response.status).toBe(200);
        expect(
          getAppSettings(harness.db).idleProviderSessionTimeoutMinutes,
        ).toBe(minutes);
        expect(
          socket.messages.map((message) => JSON.parse(message)),
        ).toContainEqual({
          type: "provider-session-policy.replace",
          idleProviderSessionTimeoutMinutes: minutes,
        });
        const config = systemConfigResponseSchema.parse(
          await readJson(await harness.app.request("/api/v1/system/config")),
        );
        expect(config.generalSettings.idleProviderSessionTimeoutMinutes).toBe(
          minutes,
        );
      }
      const legacySettings = { ...defaultAppSettings };
      const { idleProviderSessionTimeoutMinutes, ...legacyPayload } =
        legacySettings;
      expect(idleProviderSessionTimeoutMinutes).toBe(30);
      expect((await put(legacyPayload)).status).toBe(200);
      expect(getAppSettings(harness.db).idleProviderSessionTimeoutMinutes).toBe(
        0,
      );

      const reconnected = createMockHubSocket();
      harness.hub.registerDaemon(session.id, host.id, reconnected);
      expect(
        reconnected.messages.map((message) => JSON.parse(message)),
      ).toContainEqual({
        type: "provider-session-policy.replace",
        idleProviderSessionTimeoutMinutes: 0,
      });

      for (const invalid of [-1, 17, null, "never"]) {
        expect(
          (
            await put({
              ...defaultAppSettings,
              idleProviderSessionTimeoutMinutes: invalid,
            })
          ).status,
        ).toBe(400);
      }
      expect(getAppSettings(harness.db).idleProviderSessionTimeoutMinutes).toBe(
        0,
      );
    });
  });

  it("reports only the server's local host in /system/config", async () => {
    await withTestHarness(async (harness) => {
      seedHostSession(harness.deps, { name: "remote" });
      const before = await harness.app.request("/api/v1/system/config");
      const uninitialized = systemConfigResponseSchema.parse(
        await readJson(before),
      );
      expect(uninitialized.primaryHostId).toBeNull();
      expect(uninitialized.primaryHostPlatform).toBeNull();

      const { host: local } = seedHostSession(harness.deps, { name: "local" });
      seedPrimaryHost(harness.deps, local.id);
      const after = await harness.app.request("/api/v1/system/config");
      const initialized = systemConfigResponseSchema.parse(
        await readJson(after),
      );
      expect(initialized.primaryHostId).toBe(local.id);
      expect(initialized.primaryHostPlatform).toBe("darwin");
    });
  });

  it("defaults general settings in /system/config", async () => {
    await withTestHarness(async (harness) => {
      const response = await harness.app.request("/api/v1/system/config");
      expect(response.status).toBe(200);
      const body = systemConfigResponseSchema.parse(await readJson(response));
      expect(body.generalSettings).toEqual({
        ...defaultAppSettings,
        machineGitCredentialsEnabled: false,
        showUnhandledProviderEvents: false,
      });
      expect(body.primaryHostId).toBeNull();
    });
  });

  it("persists a PUT and reflects it in /system/config", async () => {
    await withTestHarness(async (harness) => {
      const put = await harness.app.request("/api/v1/settings/general", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...defaultAppSettings,
          showKeyboardHints: false,
          allowFastServiceTier: false,
          steerActiveThreadOnEnter: true,
          providerOrder: ["pi", "codex"],
          defaultProviderId: "pi",
        }),
      });
      expect(put.status).toBe(200);
      expect(
        appSettingsSchema
          .extend({
            showUnhandledProviderEvents:
              appSettingsSchema.shape.showDiagnosticEvents,
          })
          .parse(await readJson(put)),
      ).toEqual({
        ...defaultAppSettings,
        showKeyboardHints: false,
        allowFastServiceTier: false,
        steerActiveThreadOnEnter: true,
        providerOrder: ["pi", "codex"],
        defaultProviderId: "pi",
        showUnhandledProviderEvents: false,
      });
      expect(getAppSettings(harness.db)).toEqual({
        ...defaultAppSettings,
        showKeyboardHints: false,
        allowFastServiceTier: false,
        steerActiveThreadOnEnter: true,
        providerOrder: ["pi", "codex"],
        defaultProviderId: "pi",
      });

      const config = await harness.app.request("/api/v1/system/config");
      const parsedConfig = systemConfigResponseSchema.parse(
        await readJson(config),
      );
      expect(parsedConfig.generalSettings).toEqual({
        ...defaultAppSettings,
        showUnhandledProviderEvents: false,
        showKeyboardHints: false,
        allowFastServiceTier: false,
        steerActiveThreadOnEnter: true,
        providerOrder: ["pi", "codex"],
        defaultProviderId: "pi",
      });
    });
  });

  it("rejects payloads that are not the full general settings object", async () => {
    await withTestHarness(async (harness) => {
      const response = await harness.app.request("/api/v1/settings/general", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(response.status).toBe(400);
    });
  });

  it("rejects unknown general settings fields", async () => {
    await withTestHarness(async (harness) => {
      const response = await harness.app.request("/api/v1/settings/general", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...defaultAppSettings,
          unused: true,
        }),
      });
      expect(response.status).toBe(400);
    });
  });
});

it("accepts old SDK payloads and round-trips edits through either setting name", async () => {
  await withTestHarness(async (harness) => {
    const { showDiagnosticEvents, ...legacy } = defaultAppSettings;
    expect(showDiagnosticEvents).toBe(false);
    const update = async (settings: object) => {
      const response = await harness.app.request("/api/v1/settings/general", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(settings),
      });
      expect(response.status).toBe(200);
      return appSettingsSchema
        .extend({
          showUnhandledProviderEvents:
            appSettingsSchema.shape.showDiagnosticEvents,
        })
        .parse(await readJson(response));
    };
    const enabled = await update({
      ...legacy,
      showUnhandledProviderEvents: true,
    });
    expect(enabled.showDiagnosticEvents).toBe(true);
    const disabled = await update({
      ...enabled,
      showUnhandledProviderEvents: false,
    });
    expect(disabled.showDiagnosticEvents).toBe(false);
    const newEnabled = await update({
      ...disabled,
      showDiagnosticEvents: true,
    });
    expect(newEnabled.showUnhandledProviderEvents).toBe(true);
    expect(getAppSettings(harness.db).showDiagnosticEvents).toBe(true);
  });
});

it("persists terminal copy-on-select and preserves opt-out for older clients", async () => {
  await withTestHarness(async (harness) => {
    const put = (settings: object) =>
      harness.app.request("/api/v1/settings/general", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(settings),
      });
    expect(
      (await put({ ...defaultAppSettings, terminalCopyOnSelect: false }))
        .status,
    ).toBe(200);
    const { terminalCopyOnSelect, ...legacy } = defaultAppSettings;
    expect(terminalCopyOnSelect).toBe(true);
    expect((await put({ ...legacy, showKeyboardHints: false })).status).toBe(
      200,
    );
    const config = systemConfigResponseSchema.parse(
      await readJson(await harness.app.request("/api/v1/system/config")),
    );
    expect(config.generalSettings.terminalCopyOnSelect).toBe(false);
    expect(getAppSettings(harness.db).terminalCopyOnSelect).toBe(false);
    expect(
      (await put({ ...defaultAppSettings, terminalCopyOnSelect: "false" }))
        .status,
    ).toBe(400);
  });
});

it("preserves telemetry opt-out when older clients update other settings", async () => {
  await withTestHarness(async (harness) => {
    const put = (settings: object) =>
      harness.app.request("/api/v1/settings/general", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(settings),
      });
    expect(
      (await put({ ...defaultAppSettings, telemetryEnabled: false })).status,
    ).toBe(200);
    expect(getAppSettings(harness.db).telemetryEnabled).toBe(false);
    const { telemetryEnabled, ...legacy } = defaultAppSettings;
    expect(telemetryEnabled).toBe(true);
    expect((await put({ ...legacy, showKeyboardHints: false })).status).toBe(
      200,
    );
    const config = systemConfigResponseSchema.parse(
      await readJson(await harness.app.request("/api/v1/system/config")),
    );
    expect(config.generalSettings.telemetryEnabled).toBe(false);
    expect(config.generalSettings.showKeyboardHints).toBe(false);
  });
});

it.each([
  "confirmThreadArchive",
  "confirmDesktopQuit",
  "summarizeShellCommands",
  "markThreadsReadOnView",
] as const)(
  "persists %s opt-out and preserves it for older clients",
  async (key) => {
    await withTestHarness(async (harness) => {
      const put = (settings: object) =>
        harness.app.request("/api/v1/settings/general", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(settings),
        });
      expect(getAppSettings(harness.db)[key]).toBe(true);
      expect((await put({ ...defaultAppSettings, [key]: false })).status).toBe(
        200,
      );
      expect(getAppSettings(harness.db)[key]).toBe(false);
      const { [key]: omitted, ...legacy } = defaultAppSettings;
      expect(omitted).toBe(true);
      expect((await put({ ...legacy, showKeyboardHints: false })).status).toBe(
        200,
      );
      const config = systemConfigResponseSchema.parse(
        await readJson(await harness.app.request("/api/v1/system/config")),
      );
      expect(config.generalSettings[key]).toBe(false);
      expect(config.generalSettings.showKeyboardHints).toBe(false);
      expect((await put({ ...defaultAppSettings, [key]: true })).status).toBe(
        200,
      );
      expect(getAppSettings(harness.db)[key]).toBe(true);
    });
  },
);

it("reports working agents and the saved quit preference in quit status", async () => {
  await withTestHarness(async (harness) => {
    const status = () => harness.app.request("/api/v1/system/quit-status");
    expect(await readJson(await status())).toEqual({
      confirmDesktopQuit: true,
      runningAgentCount: 0,
    });
    seedThreadFixture(harness, { thread: { status: "active" } });
    seedThreadFixture(harness, { thread: { status: "starting" } });
    seedThreadFixture(harness, { thread: { status: "idle" } });
    const { generalSettings } = systemConfigResponseSchema.parse(
      await readJson(await harness.app.request("/api/v1/system/config")),
    );
    const before = getAppSettings(harness.db);
    const response = await harness.app.request("/api/v1/settings/general", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...appSettingsSchema.strip().parse(generalSettings),
        confirmDesktopQuit: false,
      }),
    });
    expect(response.status).toBe(200);
    expect(getAppSettings(harness.db)).toEqual({
      ...before,
      confirmDesktopQuit: false,
    });
    expect(await readJson(await status())).toEqual({
      confirmDesktopQuit: false,
      runningAgentCount: 2,
    });
  });
});
