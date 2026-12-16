import { afterEach, expect, it, vi } from "vitest";
import { Releases } from "@get-bb/plugin/releases";
import { installServiceReader } from "../helpers/service-reader.js";
import { startTestServer, withTestHarness } from "../helpers/test-app.js";

const manifest = {
  version: "0.39.0",
  versionCode: 4,
  size: 147311657,
  sha256: "a".repeat(64),
};
const asset = {
  name: `${manifest.sha256}.apk`,
  size: manifest.size,
  state: "uploaded",
  updated_at: "2026-09-29T19:28:00Z",
};
afterEach(() => vi.unstubAllGlobals());

it("shares verified release metadata with an installed reader without granting app updates", async () => {
  const server = await startTestServer();
  try {
    const original = globalThis.fetch;
    const remote = vi.fn(async (url: string) => {
      if (url.endsWith("latest.json")) return Response.json(manifest);
      if (url.endsWith("/tags/android-testing"))
        return Response.json({ assets: [asset] });
      throw Error("Unexpected request: " + url);
    });
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
        );
        if (url.origin === new URL(server.baseUrl).origin)
          return original(input, init);
        return remote(url.href);
      },
    );
    const info = vi
      .spyOn(server.deps.appVersion, "getSystemVersion")
      .mockResolvedValue({
        currentVersion: "1.0.0",
        latestVersion: "1.1.0",
        currentCommit: null,
        installKind: "npm",
        source: "npm",
        isDevelopment: false,
        updateAvailable: true,
        upgradeCommand: "test-only",
      });
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client, refused } = await installServiceReader(
      server,
      "versions",
      Releases,
      (c) => c.version(),
    );
    expect(refused).toContain("active plugin");
    expect(client).not.toHaveProperty("applyAppUpdate");
    const legacy = server.pluginService.getApi("versions")!.sdk.system;
    await expect(client.version({}, AbortSignal.abort())).rejects.toThrow();
    expect(info).not.toHaveBeenCalled();
    const actual = await client.version({ force: true });
    expect(info).toHaveBeenCalledWith({ forceRefresh: true });
    expect(actual).toEqual(await legacy.version({ force: true }));
    expect(client.mobileDownloads()).toEqual(legacy.mobileAppDownloads());
    const [a, b] = await Promise.all([
      client.mobileReleases(),
      legacy.mobileAppReleases(),
    ]);
    expect(a).toEqual({
      android: { ...manifest, updatedAt: asset.updated_at },
    });
    expect(a).toEqual(b);
    expect(remote).toHaveBeenCalledTimes(2);
    await server.pluginService.setEnabled("versions", false);
    expect(() => client.mobileDownloads()).toThrow();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await server.close();
  }
});

it("reads metadata only, matches the checksum asset, and caches concurrent requests", async () => {
  await withTestHarness(async ({ app }) => {
    const request = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith("latest.json")) return Response.json(manifest);
      if (String(url).endsWith("/tags/android-testing"))
        return Response.json({
          assets: [
            { ...asset, name: "old.apk", updated_at: "2025-01-01T00:00:00Z" },
            asset,
          ],
        });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", request);
    const results = await Promise.all([
      app.request("/api/v1/system/mobile-app-releases"),
      app.request("/api/v1/system/mobile-app-releases"),
    ]);
    for (const result of results)
      expect(await result.json()).toEqual({
        android: { ...manifest, updatedAt: asset.updated_at },
      });
    expect(request).toHaveBeenCalledTimes(2);
  });
});

it.each(["unavailable", "mismatch", "invalid"])(
  "omits unverified release details when metadata is %s",
  async (failure) => {
    await withTestHarness(async ({ app }) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string | URL | Request) => {
          if (failure === "unavailable")
            return new Response(null, { status: 503 });
          if (String(url).endsWith("latest.json"))
            return Response.json(failure === "invalid" ? {} : manifest);
          return Response.json({ assets: [{ ...asset, size: 1 }] });
        }),
      );
      const result = await app.request("/api/v1/system/mobile-app-releases");
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({ android: null });
    });
  },
);
