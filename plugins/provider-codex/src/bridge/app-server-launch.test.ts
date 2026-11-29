import { describe, expect, it } from "vitest";
import { resolveAppServerLaunch } from "./bridge.js";

describe("Codex Account Pool launch", () => {
  it.each(["https://bb.example/pool/v1", "https://bb.example/pool/v1/"])(
    "uses the same pool for models and responses at %s",
    (poolBaseUrl) => {
      const launch = resolveAppServerLaunch({
        CODEX_OPENAI_BASE_URL: poolBaseUrl,
        CODEX_POOL_AUTH_TOKEN: "secret-machine-token",
      });
      expect(launch.command).toBe("codex");
      expect(
        launch.args.some((arg) => arg.startsWith("openai_base_url=")),
      ).toBe(false);
      expect(launch.args).toContain('model_provider="bb-account-pool"');
      expect(launch.args).toContain(
        'model_providers.bb-account-pool.model_catalog_url="https://bb.example/pool/v1/models"',
      );
      expect(launch.args).toContain(
        'model_providers.bb-account-pool.env_key="CODEX_POOL_AUTH_TOKEN"',
      );
      expect(launch.args).toContain(
        'model_providers.bb-account-pool.env_http_headers.x-bb-account-pool-token="CODEX_POOL_AUTH_TOKEN"',
      );
      expect(launch.args).toContain(
        "model_providers.bb-account-pool.supports_websockets=false",
      );
      expect(JSON.stringify(launch.args)).not.toContain("secret-machine-token");
    },
  );

  it("leaves Codex's default transport alone when the pool is not routed", () => {
    const launch = resolveAppServerLaunch({});
    expect(launch).toEqual({ command: "codex", args: ["app-server"] });
    expect(JSON.stringify(launch.args)).not.toContain("supports_websockets");
  });

  it("does not partially route when either required variable is missing", () => {
    expect(
      resolveAppServerLaunch({
        CODEX_OPENAI_BASE_URL: "https://bb.example/pool/v1",
      }),
    ).toEqual({
      command: "codex",
      args: ["app-server"],
    });
  });
});

describe("Codex Account Pool isolation", () => {
  it.each([
    { label: "base URL", env: { CODEX_OPENAI_BASE_URL: "" } },
    { label: "hub token", env: { CODEX_POOL_AUTH_TOKEN: "" } },
    {
      label: "both values",
      env: { CODEX_OPENAI_BASE_URL: "", CODEX_POOL_AUTH_TOKEN: "" },
    },
  ])(
    "drops pool routing when an inherited $label is neutralised with an empty value",
    (args) => {
      const launch = resolveAppServerLaunch({
        CODEX_OPENAI_BASE_URL: "https://parent.example/pool/v1",
        CODEX_POOL_AUTH_TOKEN: "inherited-parent-token",
        ...args.env,
      });
      expect(launch).toEqual({ command: "codex", args: ["app-server"] });
      expect(JSON.stringify(launch.args)).not.toContain("parent.example");
      expect(JSON.stringify(launch.args)).not.toContain(
        "inherited-parent-token",
      );
    },
  );
});
