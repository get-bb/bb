/**
 * An operation's own input limit (docs/protocol/1-manifest.md, `maxInputBytes`; page 2, check
 * 6), against a real platform running the keeper fixture, whose `long` allows 1.5 MB.
 */
import { afterAll, beforeAll, expect, test } from "vitest";
import { maxInputCap } from "../src/apps.ts";
import { appsDir, cleanUp, fixture, frameCall, type Running, withTwo } from "./platform.ts";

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
  const over = await call("say", { topic: "open", key: "k", text: "x".repeat(300 * 1024) });
  expect(over.status).toBe(400);
  expect(over.body.error.message).toContain("larger than 256 KB");
  expect(maxInputCap).toBe(2 * 1024 * 1024);
});
