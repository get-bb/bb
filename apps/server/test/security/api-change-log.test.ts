import { afterEach, describe, expect, it, vi } from "vitest";
import { seedThreadFixture } from "../helpers/seed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const LAN_PEER = "192.168.1.20";
const LAN_HOST = `${LAN_PEER}:3334`;
const LOOPBACK_PEER = "127.0.0.1";

const harnesses: TestAppHarness[] = [];

afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()!.cleanup();
});

function send(
  harness: TestAppHarness,
  path: string,
  args: {
    peer: string;
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
  },
): Promise<Response> {
  const host = args.peer === LAN_PEER ? LAN_HOST : "127.0.0.1:3334";
  const headers = new Headers(args.headers);
  headers.set("host", host);
  if (args.body !== undefined) headers.set("content-type", "application/json");
  return Promise.resolve(
    harness.app.fetch(
      new Request(`http://${host}${path}`, {
        method: args.method ?? "GET",
        headers,
        ...(args.body === undefined ? {} : { body: JSON.stringify(args.body) }),
      }),
      { incoming: { socket: { remoteAddress: args.peer } } },
    ),
  );
}

function apiChangeLogs(debug: { mock: { calls: unknown[][] } }): unknown[] {
  return debug.mock.calls
    .filter((call) => call[1] === "API change")
    .map((call) => call[0]);
}

describe("API change log", () => {
  it("logs each change with its route, access and source, and never the credential", async () => {
    const harness = await createTestAppHarness();
    harnesses.push(harness);
    const { thread } = seedThreadFixture(harness, {
      thread: { status: "idle" },
    });
    const origin = `http://${LAN_HOST}`;
    const pairing = await send(harness, "/api/v1/access/pairings", {
      peer: LAN_PEER,
      method: "POST",
      headers: { origin },
    });
    const { code } = (await pairing.json()) as { code: string };
    const redeemed = await send(harness, "/api/v1/access/pairings/redeem", {
      peer: LAN_PEER,
      method: "POST",
      headers: { origin },
      body: { kind: "browser", code },
    });
    const cookie = redeemed.headers.get("set-cookie")?.split(";", 1)[0];
    if (cookie === undefined) throw new Error("expected a session cookie");
    const debug = vi.spyOn(harness.deps.logger, "debug");

    const fromSignedInBrowser = await send(
      harness,
      "/api/v1/access/require-sign-in",
      {
        peer: LAN_PEER,
        method: "PUT",
        headers: { origin, cookie, "x-bb-app-surface": "web" },
        body: { enabled: false },
      },
    );
    expect(fromSignedInBrowser.status).toBe(200);
    const read = await send(harness, "/api/v1/projects", {
      peer: LAN_PEER,
      headers: { origin, cookie },
    });
    expect(read.status).toBe(200);
    const fromAgent = await send(
      harness,
      `/api/v1/threads/${thread.id}/archive-all`,
      {
        peer: LOOPBACK_PEER,
        method: "POST",
        headers: {
          "x-bb-cli": "1",
          "x-bb-caller-thread": thread.id,
          "x-bb-caller-thread-token": harness.deps.threadTokens.issue(
            thread.id,
          ),
        },
      },
    );
    expect(fromAgent.status).toBe(200);

    const logs = apiChangeLogs(debug);
    expect(logs).toEqual([
      {
        method: "PUT",
        route: "/api/v1/access/require-sign-in",
        status: 200,
        access: {
          kind: "owner",
          via: "credential",
          credentialId: expect.any(String),
        },
        source: { kind: "app", surface: "web" },
      },
      {
        method: "POST",
        route: "/api/v1/threads/:id/archive-all",
        status: 200,
        access: { kind: "owner", via: "open" },
        source: { kind: "agent", threadId: thread.id },
      },
    ]);
    expect(JSON.stringify(logs)).not.toContain(cookie.split("=", 2)[1]);
  });
});
