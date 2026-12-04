/**
 * An operation's own input limit (docs/protocol/1-manifest.md, `maxInputBytes`; page 2, check
 * 6), against a real platform running the keeper fixture, whose `long` allows 1.5 MB.
 */
import { afterAll, beforeAll, expect, test } from "vitest";
import { maxInputCap } from "../src/apps.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  type Running,
  withTwo,
} from "./platform.ts";

let platform: Running;
let token: string;
let ws: string;

beforeAll(async () => {
  const two = await withTwo({ apps: appsDir(fixture("apps", "keeper")) });
  ({ platform, workspace: ws } = two);
  await platform.waitFor(/\[keeper\] ready/);
  token = await two.ada.frameToken("keeper");
});
afterAll(cleanUp);

const call = (op: string, input: unknown) =>
  frameCall(platform.url, token, `/api/w/${ws}/test.bb.keeper/${op}`, input);

test("an operation that declares a larger input takes it, to its limit and no further", async () => {
  // 1.2 MB of text: past the 256 KB of every other call, and past app-kit's own 1 MB.
  const text = "x".repeat(1200 * 1024);
  expect((await call("long", { text })).body).toEqual({ length: text.length });
  const over = await call("long", { text: "x".repeat(1536 * 1024) });
  expect(over.status).toBe(400);
  expect(over.body.error.name).toBe("InvalidInput");
  expect(over.body.error.message).toContain("larger than 1536 KB");
});

test("an operation that declares nothing keeps 256 KB", async () => {
  const over = await call("say", {
    topic: "open",
    key: "k",
    text: "x".repeat(300 * 1024),
  });
  expect(over.status).toBe(400);
  expect(over.body.error.message).toContain("larger than 256 KB");
  expect(maxInputCap).toBe(2 * 1024 * 1024);
});

test("the backend is given the bytes that were checked, not the input written again", async () => {
  // 1.4 MB as sent; written out again, each 9e20 is 21 digits, and the whole past 4 MB.
  const pad = `[${Array(280_000).fill("9e20").join(",")}]`;
  const body = `{"text":"short","pad":${pad}}`;
  expect(body.length).toBeLessThan(1536 * 1024);
  expect(JSON.stringify(JSON.parse(body)).length).toBeGreaterThan(
    4 * 1024 * 1024,
  );
  const answer = await call("long", body);
  expect(answer.status).toBe(200);
  expect(answer.body).toEqual({ length: 5 });
});

test("a body that is not UTF-8 is refused, not read one way here and another there", async () => {
  const response = await fetch(
    `${platform.url}/api/w/${ws}/test.bb.keeper/long`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        origin: "null",
      },
      body: Buffer.concat([
        Buffer.from('{"text":"'),
        Buffer.from([0xff, 0xfe]),
        Buffer.from('"}'),
      ]),
    },
  );
  expect(response.status).toBe(400);
  expect((await response.json()).error.name).toBe("InvalidInput");
});

test("a body that starts with a byte order mark is refused here, not passed on to be refused there", async () => {
  const response = await fetch(
    `${platform.url}/api/w/${ws}/test.bb.keeper/long`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        origin: "null",
      },
      body: Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from('{"text":"short"}'),
      ]),
    },
  );
  expect(response.status).toBe(400);
  const { error } = await response.json();
  expect(error.name).toBe("InvalidInput");
  expect(error.from).toBe("platform");
});
