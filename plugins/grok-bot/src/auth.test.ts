import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAuth } from "./auth";

let directory = "";
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "grok-bot-auth-"));
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

const token = (sub: string, seconds: number) =>
  "x." +
  Buffer.from(
    JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + seconds }),
  ).toString("base64url") +
  ".x";
const file = () => join(directory, "grok-bot-login.json");

it("signs in, keeps the login private and refreshes it for the same account", async () => {
  let polls = 0;
  let next = token("someone-else", 3600);
  const request = vi.fn(async (input: unknown) => {
    const path = new URL(String(input)).pathname;
    if (path === "/auth/login_intent")
      return Response.json({ shortCode: "123456" }, { status: 201 });
    if (path === "/auth/poll")
      return ++polls < 2
        ? new Response("Not found", { status: 404 })
        : Response.json({
            accessToken: token("me", 60),
            refreshToken: "r1",
            selectedTeamId: 7,
          });
    if (path === "/oauth/token") return Response.json({ access_token: next });
    throw new Error("Unexpected path " + path);
  });
  const auth = createAuth(directory, () => {}, request, 1);
  const login = await auth.connect();
  expect(login.code).toBe("123456");
  expect(new URL(login.url).origin).toBe("https://cursor.com");
  await expect(auth.connect()).rejects.toThrow("previous sign-in");
  await vi.waitFor(() => expect(auth.status().connected).toBe(true));
  if (process.platform !== "win32")
    expect(statSync(file()).mode & 0o777).toBe(0o600);

  await expect(auth.read()).rejects.toThrow("expired");
  next = token("me", 3600);
  expect(await auth.read()).toMatchObject({
    user: "me",
    team: 7,
    access: next,
  });
  expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({
    access: next,
    refresh: "r1",
    team: 7,
  });
  expect(auth.status().error).toBeNull();

  const { signal } = await auth.read();
  auth.disconnect();
  expect(signal.aborted).toBe(true);
  expect(() => statSync(file())).toThrow();
});

it("reports a denied sign-in and lets the person try again", async () => {
  const auth = createAuth(
    directory,
    () => {},
    async (input) =>
      String(input).endsWith("login_intent")
        ? Response.json({ shortCode: "123456" })
        : new Response(null, { status: 403 }),
    1,
  );
  await auth.connect();
  await vi.waitFor(() =>
    expect(auth.status()).toMatchObject({
      waiting: false,
      connected: false,
      error: expect.stringContaining("denied"),
    }),
  );
  await expect(auth.connect()).resolves.toMatchObject({ code: "123456" });
  auth.dispose();
});
