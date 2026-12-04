/**
 * "The platform is stopping." (`503 Unavailable` from the platform) is one error everywhere a
 * backend asks the platform for something: `PlatformStopping`, a `BbError` an app can tell by
 * `instanceof` and not log. Any other refusal is what it was.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  BbError,
  call,
  defineApi,
  members,
  PlatformStopping,
  publish,
  query,
  revoke,
  s,
  topic,
} from "../src/index.ts";

vi.hoisted(() => {
  process.env["BB_APP_TOKEN"] = "the-app-token";
});

const api = defineApi({
  name: "test.bb.stopping",
  permissions: { use: { title: "Use", grantedTo: "member", apps: true } },
  operations: {
    ping: query({
      permission: "use",
      input: s.object({}),
      output: s.object({}),
    }),
  },
  topics: {
    ticks: topic({
      permission: "use",
      keyed: false,
      events: { tick: s.object({}) },
    }),
  },
});

/** What the platform answers next: its status and its error. */
let answer = {
  status: 503,
  error: { name: "Unavailable", message: "", from: "platform" },
};
const platform = createServer((request, response) => {
  request.resume();
  request.on("end", () => {
    response.writeHead(answer.status, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: answer.error }));
  });
});

beforeAll(async () => {
  await new Promise<void>((resolve) =>
    platform.listen(0, "127.0.0.1", resolve),
  );
  process.env["BB_PLATFORM_URL"] =
    `http://127.0.0.1:${(platform.address() as AddressInfo).port}`;
  process.env["BB_WORKSPACE"] = "wsp_test";
});
afterAll(async () => {
  platform.closeAllConnections();
  await new Promise((resolve) => platform.close(resolve));
});

const asks = {
  publish: () => publish(api, "ticks", undefined, { type: "tick" }),
  revoke: () => revoke(api, "ticks", undefined),
  members: () => members(),
  call: () => call(api, "ping", {}),
};

test("each ask of a stopping platform rejects with PlatformStopping", async () => {
  answer = {
    status: 503,
    error: {
      name: "Unavailable",
      message: "The platform is stopping.",
      from: "platform",
    },
  };
  for (const [name, ask] of Object.entries(asks)) {
    const error = await ask().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(error, name).toBeInstanceOf(PlatformStopping);
    expect(error, name).toBeInstanceOf(BbError);
    expect(error, name).toMatchObject({
      name: "Unavailable",
      status: 503,
      from: "platform",
    });
    expect((error as Error).message, name).toContain(
      "The platform is stopping.",
    );
  }
});

test("any other refusal is not PlatformStopping", async () => {
  for (const other of [
    {
      status: 502,
      error: { name: "BackendUnavailable", message: "No.", from: "platform" },
    },
    {
      status: 503,
      error: { name: "Unavailable", message: "No.", from: "app" },
    },
    {
      status: 500,
      error: { name: "Failed", message: "No.", from: "platform" },
    },
  ]) {
    answer = other;
    for (const [name, ask] of Object.entries(asks)) {
      const error = await ask().then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(error, `${name} ${other.status}`).toBeInstanceOf(Error);
      expect(error, `${name} ${other.status}`).not.toBeInstanceOf(
        PlatformStopping,
      );
    }
  }
});
