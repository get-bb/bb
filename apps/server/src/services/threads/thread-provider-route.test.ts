import { describe, expect, it } from "vitest";
import { REQUIRED_PROVIDER_ROUTE_METADATA_KEY } from "@bb/domain";
import type { HostDaemonContributedEnvEntry } from "@bb/host-daemon-contract";
import { ApiError } from "../../errors.js";
import { assertRequiredProviderRoute } from "./thread-provider-route.js";

const PLUGIN_ID = "account-pool";
const MARKER_NAME = "BB_ACCOUNT_POOL_REQUIRED_ACCOUNT_ID";
const BASE_URL_NAME = "CODEX_OPENAI_BASE_URL";
const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";

function requiredMetadata(providerId = "codex", value = ACCOUNT_ID) {
  return {
    [REQUIRED_PROVIDER_ROUTE_METADATA_KEY]: {
      providerId,
      marker: { name: MARKER_NAME, value },
      requiredEnv: [BASE_URL_NAME],
    },
  };
}

function pluginMarkerEntry(
  overrides: Partial<HostDaemonContributedEnvEntry> = {},
): HostDaemonContributedEnvEntry {
  return {
    name: MARKER_NAME,
    value: ACCOUNT_ID,
    source: { plugin: PLUGIN_ID },
    reason: "This thread requires the selected Account Pooler account",
    recordValue: true,
    ...overrides,
  };
}

function baseUrlEntry(
  source: HostDaemonContributedEnvEntry["source"] = { plugin: PLUGIN_ID },
): HostDaemonContributedEnvEntry {
  return {
    name: BASE_URL_NAME,
    value: { serverPath: `/api/v1/plugins/${PLUGIN_ID}/http/threads/thr_1/v1` },
    source,
    reason: "Routed through the Account Pooler hub",
    recordValue: true,
  };
}

describe("assertRequiredProviderRoute", () => {
  it("allows plugin-originated threads with no required provider route metadata", () => {
    expect(() =>
      assertRequiredProviderRoute({
        providerId: "codex",
        pluginId: PLUGIN_ID,
        metadata: {},
        corrupt: false,
        contributedEnv: [],
      }),
    ).not.toThrow();
  });

  it("allows dispatch when the originating plugin contributes the exact required marker", () => {
    expect(() =>
      assertRequiredProviderRoute({
        providerId: "codex",
        pluginId: PLUGIN_ID,
        metadata: requiredMetadata("codex", ACCOUNT_ID),
        corrupt: false,
        contributedEnv: [baseUrlEntry(), pluginMarkerEntry()],
      }),
    ).not.toThrow();
  });

  it.each([
    ["is missing", []],
    ["comes from another plugin", [baseUrlEntry({ plugin: "other-plugin" })]],
    ["comes from the machine", [baseUrlEntry({ core: "machine-environment" })]],
  ])(
    "fails closed when the marker is present but the base URL %s",
    (_case, entries) => {
      expect(() =>
        assertRequiredProviderRoute({
          providerId: "codex",
          pluginId: PLUGIN_ID,
          metadata: requiredMetadata(),
          corrupt: false,
          contributedEnv: [...entries, pluginMarkerEntry()],
        }),
      ).toThrowError(/selected provider account is unavailable/u);
    },
  );

  it("fails closed when the originating plugin is disabled, failed, or omitted the marker", () => {
    expect(() =>
      assertRequiredProviderRoute({
        providerId: "codex",
        pluginId: PLUGIN_ID,
        metadata: requiredMetadata(),
        corrupt: false,
        contributedEnv: [],
      }),
    ).toThrowError(ApiError);
  });

  it("fails closed when the marker value does not match or is a serverPath object", () => {
    expect(() =>
      assertRequiredProviderRoute({
        providerId: "codex",
        pluginId: PLUGIN_ID,
        metadata: requiredMetadata(),
        corrupt: false,
        contributedEnv: [
          baseUrlEntry(),
          pluginMarkerEntry({
            value: "22222222-2222-4222-8222-222222222222",
          }),
        ],
      }),
    ).toThrowError(/selected provider account is unavailable/u);

    expect(() =>
      assertRequiredProviderRoute({
        providerId: "codex",
        pluginId: PLUGIN_ID,
        metadata: requiredMetadata(),
        corrupt: false,
        contributedEnv: [
          baseUrlEntry(),
          pluginMarkerEntry({
            value: { serverPath: `/api/v1/plugins/${PLUGIN_ID}/http` },
          }),
        ],
      }),
    ).toThrowError(/selected provider account is unavailable/u);
  });

  it("fails closed when the marker comes from host env or a different plugin", () => {
    expect(() =>
      assertRequiredProviderRoute({
        providerId: "codex",
        pluginId: PLUGIN_ID,
        metadata: requiredMetadata(),
        corrupt: false,
        contributedEnv: [
          baseUrlEntry(),
          pluginMarkerEntry({ source: { core: "machine-environment" } }),
          pluginMarkerEntry({ source: { plugin: "other-plugin" } }),
        ],
      }),
    ).toThrowError(/selected provider account is unavailable/u);
  });

  it("fails closed when persisted metadata is corrupt or mismatches the provider", () => {
    expect(() =>
      assertRequiredProviderRoute({
        providerId: "codex",
        pluginId: PLUGIN_ID,
        metadata: {},
        corrupt: true,
        contributedEnv: [pluginMarkerEntry()],
      }),
    ).toThrowError(/required provider route is invalid/u);

    expect(() =>
      assertRequiredProviderRoute({
        providerId: "claude-code",
        pluginId: PLUGIN_ID,
        metadata: requiredMetadata("codex"),
        corrupt: false,
        contributedEnv: [pluginMarkerEntry()],
      }),
    ).toThrowError(/required provider route is invalid/u);
  });
});
