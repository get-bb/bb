import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { AuthSessionState, sessionGrantsScope } from "./auth.ts";

describe("authorization grants", () => {
  it("ignores unknown response permissions without falling back to broader scopes", () => {
    const session = Schema.decodeUnknownSync(AuthSessionState)({
      authenticated: true,
      auth: {
        policy: "loopback-browser",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "session",
      },
      scopes: ["orchestration:operate"],
      permissions: ["future:permission"],
    });
    expect(session.permissions).toEqual([]);
    expect(sessionGrantsScope(session, "orchestration:operate")).toBe(false);
    expect(sessionGrantsScope(session, "settings:write")).toBe(false);
  });

  it.each([
    {
      label: "exact permissions over the legacy presentation",
      session: {
        authenticated: true,
        scopes: ["orchestration:operate"],
        permissions: ["filesystem:read"],
      },
      scope: "settings:write",
      expected: false,
    },
    {
      label: "a permission absent from the legacy presentation",
      session: {
        authenticated: true,
        scopes: [],
        permissions: ["filesystem:read"],
      },
      scope: "filesystem:read",
      expected: true,
    },

    {
      label: "the parent on a server that predates the split",
      session: {
        authenticated: true,
        scopes: ["orchestration:operate"],
        auth: {},
      },
      scope: "settings:write",
      expected: true,
    },
    {
      label: "only the exact scope on a server that knows the split",
      session: {
        authenticated: true,
        scopes: ["orchestration:operate"],
        auth: { serverUpdateScope: "environment:maintain" },
      },
      scope: "settings:write",
      expected: false,
    },
    {
      label: "the exact scope regardless of server version",
      session: { authenticated: true, scopes: ["settings:write"], auth: {} },
      scope: "settings:write",
      expected: true,
    },
    {
      label: "nothing for an unauthenticated session",
      session: {
        authenticated: false,
        scopes: ["orchestration:operate"],
        auth: {},
      },
      scope: "settings:write",
      expected: false,
    },
    {
      label: "no parent for scopes that were never split",
      session: {
        authenticated: true,
        scopes: ["orchestration:operate"],
        auth: {},
      },
      scope: "access:write",
      expected: false,
    },
  ] as const)(
    "sessionGrantsScope accepts $label",
    ({ session, scope, expected }) => {
      expect(sessionGrantsScope(session, scope)).toBe(expected);
    },
  );
});
