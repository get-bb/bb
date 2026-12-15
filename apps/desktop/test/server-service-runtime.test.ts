import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { shouldRestartStaleServerService } from "../src/server-service-runtime.js";

const APP_ROOT = join("/Applications", "bb.app", "Contents", "Resources");

describe("shouldRestartStaleServerService", () => {
  it("restarts a service that still runs an older copy of this app's bundled bb", () => {
    expect(
      shouldRestartStaleServerService({
        appRoot: APP_ROOT,
        desktopVersion: "0.53.0",
        runtimeEntryPath: join(APP_ROOT, "app.asar", "dist", "bb-app.js"),
        runtimeVersion: "0.52.0",
      }),
    ).toBe(true);
  });

  it("keeps a service that already runs this version", () => {
    expect(
      shouldRestartStaleServerService({
        appRoot: APP_ROOT,
        desktopVersion: "0.53.0",
        runtimeEntryPath: join(APP_ROOT, "app.asar", "dist", "bb-app.js"),
        runtimeVersion: "0.53.0",
      }),
    ).toBe(false);
  });

  it("keeps a service that runs bb-app from npm, which updates itself", () => {
    expect(
      shouldRestartStaleServerService({
        appRoot: APP_ROOT,
        desktopVersion: "0.53.0",
        runtimeEntryPath: join(
          "/opt",
          "bb",
          "lib",
          "node_modules",
          "bb-app",
          "dist",
          "bb-app.js",
        ),
        runtimeVersion: "0.52.0",
      }),
    ).toBe(false);
  });

  it("does not treat a sibling directory with the same prefix as this app", () => {
    expect(
      shouldRestartStaleServerService({
        appRoot: APP_ROOT,
        desktopVersion: "0.53.0",
        runtimeEntryPath: `${APP_ROOT}-old${join("/", "dist", "bb-app.js")}`,
        runtimeVersion: "0.52.0",
      }),
    ).toBe(false);
  });
});
