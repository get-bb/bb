import {
  WORKSPACE_CONNECTION_SCOPES,
  connectionRouteScopes,
  publicApiRoutes,
} from "@bb/server-contract";
import { describe, expect, it } from "vitest";
import {
  collectContractRoutes,
  connectionRouteRequirement,
} from "../../src/services/connections/scopes.js";

function leafKeys(tree: object, prefix: string[] = []): string[] {
  return Object.entries(tree).flatMap(([name, value]) => {
    const key = [...prefix, name];
    if (
      value === null ||
      typeof value === "string" ||
      (typeof value === "object" && "path" in value && "method" in value)
    ) {
      return [key.join(".")];
    }
    return leafKeys(value, key);
  });
}

describe("connection route scopes", () => {
  it("has exactly one decision for every contract route", () => {
    expect(leafKeys(connectionRouteScopes).sort()).toEqual(
      leafKeys(publicApiRoutes).sort(),
    );
    const compiled = collectContractRoutes(
      publicApiRoutes,
      connectionRouteScopes,
    );
    expect(compiled).toHaveLength(leafKeys(publicApiRoutes).length);
    for (const route of compiled) {
      expect([null, ...WORKSPACE_CONNECTION_SCOPES]).toContain(route.decision);
    }
  });

  it("refuses to build a gate when a route lacks a decision", () => {
    const { list: _omitted, ...threads } = connectionRouteScopes.threads;
    expect(() =>
      collectContractRoutes(publicApiRoutes, {
        ...connectionRouteScopes,
        threads,
      }),
    ).toThrow("connection scope decision missing for threads.list");
  });

  it.each([
    ["GET", "/api/v1/threads", { kind: "scope", scope: "threads:read" }],
    ["GET", "/api/v1/threads/count", { kind: "scope", scope: "threads:read" }],
    ["GET", "/api/v1/threads/thr_a1", { kind: "scope", scope: "threads:read" }],
    [
      "GET",
      "/api/v1/threads/thr_a1/messages/3",
      { kind: "scope", scope: "threads:read" },
    ],
    [
      "POST",
      "/api/v1/threads/thr_a1/send",
      { kind: "scope", scope: "threads:tell" },
    ],
    ["GET", "/api/v1/threads/running", { kind: "denied" }],
    ["GET", "/api/v1/threads/search", { kind: "denied" }],
    ["POST", "/api/v1/threads/thr_a1/archive", { kind: "denied" }],
    ["DELETE", "/api/v1/threads/thr_a1", { kind: "denied" }],
    ["GET", "/api/v1/system/config", { kind: "denied" }],
    ["GET", "/api/v1/connections", { kind: "denied" }],
    [
      "POST",
      "/api/v1/connections/incoming/device-approvals",
      { kind: "denied" },
    ],
    ["GET", "/api/v1/not-a-route", { kind: "denied" }],
    ["GET", "/internal/anything", { kind: "denied" }],
    ["GET", "/api/v1/threads/thr_a1/../../system/config", { kind: "denied" }],
    ["POST", "/api/v1/plugins/bb--git/rpc/diff", { kind: "plugin-rpc" }],
    ["GET", "/api/v1/plugins/bb--git/rpc/diff", { kind: "denied" }],
  ])("%s %s", (method, path, expected) => {
    expect(connectionRouteRequirement(method, path)).toEqual(expected);
  });
});
