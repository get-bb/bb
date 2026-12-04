/**
 * Open routes' time limits (docs/protocol/3-live.md, "Open routes"), each at its real length: 30 s
 * for a body that stops coming, a large body's 30 s without a byte and no limit while it keeps
 * coming, and 60 s for a backend's answer. They wait, so they run at once, in a file of their own
 * that runs beside the rest (open.test.ts has every other open-route test).
 */
import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import { afterAll, beforeAll, expect, test } from "vitest";
import { openSandbox } from "../src/live/front.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  type Running,
  startPlatform,
  withTwo,
} from "./platform.ts";

// Post-merge runs use the unmodified production launcher at its real deadlines.
const shortDeadlines = process.env.BB_BOX_EXTENDED !== "1";
const span = (ms: number) => (shortDeadlines ? ms / 10 : ms);
let platform: Running;
let links: Record<string, string>;

beforeAll(async () => {
  // As behind `tailscale serve`: each test is its own caller, by X-Forwarded-For.
  const two = await withTwo({
    shortDeadlines,
    apps: appsDir(fixture("apps", "door")),
    env: { BB_BOX_TRUST_PROXY: "1" },
  });
  platform = two.platform;
  await platform.waitFor(/\[door\] ready/);
  links = (
    await frameCall(
      platform.url,
      await two.ada.frameToken("door"),
      `/api/w/${two.workspace}/test.bb.door/links`,
    )
  ).body;
});
afterAll(cleanUp);

test.concurrent("a large body may take longer than 30 s, as long as it keeps coming", async () => {
  const answer = await new Promise<{ status: number; body: string }>(
    (resolve, reject) => {
      const request = httpRequest(`${links["openUrl"]}/uploads`, {
        method: "POST",
        headers: {
          "x-forwarded-for": "198.51.100.61",
          "content-length": String(8 * 1024),
        },
      });
      request.on("response", (response) => {
        let body = "";
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode!, body }),
        );
      });
      request.on("error", reject);
      // 1 KB every 5 s: 35 s in all, past the 30 s a body has on any other route.
      let sent = 0;
      const more = setInterval(() => {
        request.write(Buffer.alloc(1024));
        if (++sent === 8) {
          clearInterval(more);
          request.end();
        }
      }, span(5000));
    },
  );
  expect(answer).toEqual({
    status: 200,
    body: JSON.stringify({ bytes: 8 * 1024 }),
  });
}, 60_000);

test.concurrent("a large body that stops coming is cut off after 30 s without a byte", async () => {
  const status = await new Promise<{ code: number; cors: unknown }>(
    (resolve, reject) => {
      const request = httpRequest(`${links["openUrl"]}/uploads`, {
        method: "POST",
        headers: {
          "x-forwarded-for": "198.51.100.62",
          "content-length": String(8 * 1024),
        },
      });
      request.on("response", (response) => {
        response.resume();
        resolve({
          code: response.statusCode!,
          cors: response.headers["access-control-allow-origin"],
        });
      });
      request.on("error", reject);
      request.write(Buffer.alloc(1024));
    },
  );
  expect(status).toEqual({ code: 408, cors: "*" });
}, 60_000);

test.concurrent("an open request whose backend never answers gets the platform's refusal at 60 s, its place given back", async () => {
  // At its real length: 60 s, as a call's answer has.
  const silent = await startPlatform({
    shortDeadlines,
    apps: appsDir(fixture("apps", "door")),
    env: { BB_BOX_OPEN_PER_ADDRESS: "1" },
  });
  try {
    await silent.waitFor(/\[door\] ready on/);
    const started = Date.now();
    const answer = await fetch(`${silent.url}/open/door/computers/silent`, {
      method: "POST",
      body: "all of it",
    });
    expect(answer.status).toBe(502);
    expect((await answer.json()).error).toMatchObject({
      name: "BackendUnavailable",
      message: "The app's backend did not answer in time.",
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(span(59_900));
    // Its one place is free again.
    const next = await fetch(`${silent.url}/open/door/computers/install.sh`);
    expect(next.status).toBe(200);
  } finally {
    await silent.stop();
  }
}, 120_000);

test.concurrent("a body that stops coming is cut off at 30 s, dressed as every open answer", async () => {
  const answer = await new Promise<{
    status: number;
    headers: Record<string, unknown>;
  }>((resolve, reject) => {
    // The echo reads the whole body before it answers.
    const request = httpRequest(links["echo"]!, {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.41", "content-length": "10" },
    });
    request.on("response", (response) => {
      response.resume();
      resolve({ status: response.statusCode!, headers: response.headers });
    });
    request.on("error", reject);
    request.write("12345");
  });
  expect(answer.status).toBe(408);
  expect(answer.headers["content-security-policy"]).toBe(openSandbox);
  expect(answer.headers["x-content-type-options"]).toBe("nosniff");
  expect(answer.headers["access-control-allow-origin"]).toBeUndefined();
});

test.concurrent("an answer already started when the body stops coming is cut off, not written over", async () => {
  // Every byte that arrives, as the socket has them: a second status line would be among them.
  const bytes = await new Promise<string>((resolve) => {
    const socket = connect(platform.port, "127.0.0.1");
    let text = "";
    socket.setEncoding("latin1");
    socket.on("data", (chunk) => (text += chunk));
    socket.on("close", () => resolve(text));
    socket.on("error", () => undefined);
    socket.write(
      `POST /open/door/computers/hold HTTP/1.1\r\nHost: 127.0.0.1:${platform.port}\r\n` +
        "X-Forwarded-For: 198.51.100.42\r\nContent-Length: 10\r\n\r\n12345",
    );
  });
  expect(bytes).toMatch(/^HTTP\/1\.1 200 /);
  expect(bytes).toContain("started");
  expect(bytes).not.toContain("408");
  expect(bytes).not.toContain("ended");
});
