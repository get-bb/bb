/**
 * Time limits on bodies (docs/protocol/3-live.md): an ndjson publish may stay open as long as
 * lines keep coming, and ends after 30 seconds without one; every other body must have arrived
 * 30 seconds after its headers. These take half a minute or a minute each, so they run at once,
 * in a file of their own.
 */
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  appsDir,
  cleanUp,
  frameCall,
  helloApp,
  type Running,
  withTwo,
} from "./platform.ts";

// Post-merge runs use the unmodified production launcher at its real deadlines.
const shortDeadlines = process.env.BB_BOX_EXTENDED !== "1";
const span = (ms: number) => (shortDeadlines ? ms / 10 : ms);
let platform: Running;
let ws: string;
let frameToken: string;
let appToken: string;

beforeAll(async () => {
  const two = await withTwo({ shortDeadlines, apps: appsDir(helloApp) });
  ({ platform, workspace: ws } = two);
  await platform.waitFor(/\[hello\] ready/);
  frameToken = await two.ada.frameToken("hello");
  const stats = await frameCall(
    platform.url,
    frameToken,
    `/api/w/${ws}/app.bb.hello/internal.stats`,
  );
  appToken = readFileSync(`/proc/${stats.body.pid}/environ`, "utf8")
    .split("\0")
    .find((entry) => entry.startsWith("BB_APP_TOKEN="))!
    .slice("BB_APP_TOKEN=".length);
});
afterAll(cleanUp);

/** A request whose body is written by `write`; resolves with the answer, or how it ended. */
const slow = (
  path: string,
  headers: Record<string, string>,
  write: (body: { write: (text: string) => void; end: () => void }) => void,
) =>
  new Promise<{ status: number; body: any; at: number }>((resolve) => {
    const started = Date.now();
    const request = httpRequest({
      host: "127.0.0.1",
      port: platform.port,
      method: "POST",
      path,
      headers: { host: `127.0.0.1:${platform.port}`, ...headers },
    });
    request.on("response", (response) => {
      let text = "";
      response.on("data", (chunk) => (text += chunk));
      response.on("end", () => {
        let body: any = text;
        try {
          body = JSON.parse(text);
        } catch {
          // Not JSON.
        }
        resolve({
          status: response.statusCode!,
          body,
          at: Date.now() - started,
        });
      });
    });
    request.on("error", () =>
      resolve({ status: 0, body: undefined, at: Date.now() - started }),
    );
    request.flushHeaders();
    write({ write: (text) => request.write(text), end: () => request.end() });
  });

const line = (value: number) =>
  `${JSON.stringify({ topic: "counter", event: { type: "count", value } })}\n`;
const publishing = () => ({
  authorization: `Bearer ${appToken}`,
  "content-type": "application/x-ndjson",
});

describe("body time limits", { timeout: 90_000 }, () => {
  // Node's own limit, which this replaces, was checked every 30 seconds, so it cut a body
  // somewhere between 30 and 60 seconds: past 60 here, and within a few seconds of 30 below.
  test.concurrent("an ndjson publish with a line every 3 s stays open past 60 s", async () => {
    const answer = await slow("/bb/publish", publishing(), (body) => {
      let n = 0;
      const timer = setInterval(() => {
        body.write(line(-++n));
        if (n === 22) {
          clearInterval(timer);
          body.end();
        }
      }, span(3000));
    });
    expect(answer.at).toBeGreaterThan(span(65_000));
    expect(answer.status).toBe(200);
    expect(answer.body.count).toBe(22);
  });

  test.concurrent("an ndjson publish with no line for 30 s is ended, TimedOut", async () => {
    const answer = await slow("/bb/publish", publishing(), (body) =>
      body.write(line(-1)),
    );
    expect(answer.status).toBe(408);
    expect(answer.body.error.name).toBe("TimedOut");
    expect(answer.at).toBeGreaterThan(span(29_000));
    expect(answer.at).toBeLessThan(span(33_000));
  });

  test.concurrent("an ndjson publish that sends part of a line every 3 s, never ending it, is ended at 30 s", async () => {
    let timer: NodeJS.Timeout | undefined;
    const answer = await slow("/bb/publish", publishing(), (body) => {
      body.write(line(-1));
      body.write('{"topic":"counter","event":{"type":"count","value":1');
      // Digits of a value that never ends, for 45 s (then nothing, still not ended).
      let n = 0;
      timer = setInterval(
        () => (++n < 15 ? body.write("1") : clearInterval(timer)),
        span(3000),
      );
    });
    clearInterval(timer);
    expect(answer.status).toBe(408);
    expect(answer.body.error.name).toBe("TimedOut");
    expect(answer.at).toBeGreaterThan(span(29_000));
    expect(answer.at).toBeLessThan(span(33_000));
  });

  test.concurrent("a publish refused before its body is read is closed after five seconds, though the body keeps coming", async () => {
    const started = Date.now();
    const closed = await new Promise<{ status: number; at: number }>(
      (resolve) => {
        let status = 0;
        const request = httpRequest({
          host: "127.0.0.1",
          port: platform.port,
          method: "POST",
          path: "/bb/publish",
          agent: false,
          headers: {
            host: `127.0.0.1:${platform.port}`,
            connection: "keep-alive",
            authorization: "Bearer not-a-backend",
            "content-type": "application/x-ndjson",
          },
        });
        request.on("response", (response) => {
          status = response.statusCode!;
          response.resume();
        });
        const timer = setInterval(() => request.write("\n"), 500);
        request.on("error", () => undefined);
        request.on("socket", (socket) =>
          socket.on("close", () => {
            clearInterval(timer);
            resolve({ status, at: Date.now() - started });
          }),
        );
        // Not closed after 20 s: stop sending (the test fails below).
        setTimeout(() => {
          clearInterval(timer);
          request.destroy();
        }, 20_000);
        request.flushHeaders();
      },
    );
    expect(closed.status).toBe(401);
    expect(closed.at).toBeGreaterThan(4_000);
    expect(closed.at).toBeLessThan(8_000);
  });

  test.concurrent("a JSON publish whose body stops coming is cut off at 30 s", async () => {
    const answer = await slow(
      "/bb/publish",
      {
        authorization: `Bearer ${appToken}`,
        "content-type": "application/json",
      },
      (body) => body.write('{"topic":'),
    );
    expect(answer.status).toBe(408);
    expect(answer.at).toBeGreaterThan(span(29_000));
    expect(answer.at).toBeLessThan(span(33_000));
  });

  test.concurrent("a call whose body stops coming is cut off at 30 s", async () => {
    const answer = await slow(
      `/api/w/${ws}/app.bb.hello/whoami`,
      {
        authorization: `Bearer ${frameToken}`,
        "content-type": "application/json",
        origin: "null",
      },
      (body) => body.write("{"),
    );
    expect(answer.status).toBe(408);
    expect(answer.at).toBeGreaterThan(span(29_000));
    expect(answer.at).toBeLessThan(span(33_000));
  });
});
