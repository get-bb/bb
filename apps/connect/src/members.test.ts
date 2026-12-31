import {
  type TestConnectDb,
  createTestConnectDb,
} from "@bb/connect-db-pg/testing";
import {
  auditLog,
  machine,
  profile,
  server,
  serverMember,
  session,
  sha256Hex,
  user,
  type ConnectDb,
} from "@bb/connect-db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replaceServerMembers } from "./members.js";

vi.mock("@bb/connect-db-pg", () => ({ openConnectDb: vi.fn() }));
vi.mock("./cache.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./cache.js")>()),
  serveWithCache: vi.fn(async (_request, _namespace, _ctx, fetchOrigin) => ({
    cacheable: false,
    response: await fetchOrigin(),
  })),
}));

import { openConnectDb } from "@bb/connect-db-pg";
import { serveWithCache } from "./cache.js";
import worker from "./worker.js";

const SECRET = "test-secret";
const now = new Date();
let round = 0;
let database: TestConnectDb;
let db: ConnectDb;
let id: (name: string) => string;
let host: string;

async function cookieFor(userId: string): Promise<string> {
  const token = `token-${userId}`;
  await db
    .insert(session)
    .values({
      id: `session-${userId}`,
      token,
      userId,
      expiresAt: new Date(Date.now() + 7 * 86_400_000),
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(token),
  );
  const value = `${token}.${btoa(String.fromCharCode(...new Uint8Array(signature)))}`;
  return `__Secure-better-auth.session_token=${encodeURIComponent(value)}`;
}

beforeEach(async () => {
  database = await createTestConnectDb();
  db = database.db;
  vi.mocked(openConnectDb).mockReturnValue({
    db,
    close: async () => {},
  } as never);
  // The gate remembers for a minute who came in, so every test has its own.
  round += 1;
  const suffix = round;
  id = (name) => `${name}-${suffix}`;
  host = `sawyer${suffix}.getbb.app`;
  for (const name of ["owner", "sam", "eve"]) {
    await db.insert(user).values({
      id: id(name),
      name: name === "sam" ? "Säm" : name,
      email: `${id(name)}@example.com`,
      createdAt: now,
      updatedAt: now,
    });
  }
  await db.insert(profile).values({
    userId: id("owner"),
    handle: `sawyer${suffix}`,
    createdAt: now,
  });
  await db.insert(server).values({
    id: id("srv"),
    userId: id("owner"),
    subdomain: `sawyer${suffix}`,
    credentialHash: await sha256Hex(id("server-credential")),
    createdAt: now,
  });
});

afterEach(async () => {
  await database.close();
  vi.clearAllMocks();
});

/** Asks the gate, and tells what reached the server behind it. */
async function ask(
  path: string,
  init: RequestInit & { as?: string; answer?: Response; at?: string } = {},
) {
  const { as, answer = new Response("ok"), at = host, ...rest } = init;
  const reached: Request[] = [];
  const headers = new Headers(rest.headers);
  headers.set("host", at);
  if (as !== undefined) headers.set("cookie", await cookieFor(id(as)));
  const response = await worker.fetch(
    new Request(`https://${at}${path}`, { ...rest, headers }),
    {
      TUNNEL_DO: {
        idFromName: (name: string) => name,
        get: () => ({
          fetch: async (request: Request) => {
            reached.push(request);
            return answer;
          },
        }),
      },
      BASE_DOMAIN: "getbb.app",
      BETTER_AUTH_SECRET: SECRET,
      GATE_EVENTS: { writeDataPoint: () => {} },
    } as never,
    { waitUntil: () => {} } as never,
  );
  const gate = Object.fromEntries(
    [...(reached[0]?.headers ?? [])].filter(
      ([name]) => name.startsWith("x-bb-gate-") && name !== "x-bb-gate-owner",
    ),
  );
  return { response, gate, reached: reached.length > 0 };
}

const setMembers = (credential: string, body: unknown) =>
  ask("/api/connect/members", {
    method: "POST",
    headers: { "x-bb-connect-machine": credential },
    body: JSON.stringify(body),
  });

const members = async () =>
  (await db.select().from(serverMember)).map(({ userId }) => userId).sort();

describe("other people's accounts at the gate", () => {
  it("keeps everyone but the owner out until the server says otherwise", async () => {
    expect((await ask("/api/v1/threads", { as: "owner" })).gate).toEqual({
      "x-bb-gate-auth": "session",
    });
    for (const path of ["/", "/api/v1/threads", "/join", "/assets/app.js"]) {
      const { response, reached } = await ask(path, { as: "sam" });
      expect([path, response.status, reached]).toEqual([path, 403, false]);
    }

    const { response } = await setMembers(id("server-credential"), {
      accounts: [id("sam"), id("owner"), "gone"],
      acceptsJoins: false,
    });
    expect(response.status).toBe(200);
    expect(await members()).toEqual([id("sam")]);

    const sam = await ask("/api/v1/threads", {
      as: "sam",
      headers: {
        "x-bb-gate-auth": "session",
        "x-bb-gate-account-id": id("owner"),
        "x-bb-gate-anything": "forged",
      },
    });
    expect(sam.gate).toEqual({
      "x-bb-gate-auth": "account",
      "x-bb-gate-account-id": id("sam"),
    });
    expect(serveWithCache).toHaveBeenCalledTimes(1);
    expect((await ask("/api/v1/threads", { as: "eve" })).reached).toBe(false);
  });

  it("refuses what a page of somebody else's server sends with the visitor's cookie", async () => {
    await db.insert(server).values({
      id: id("eves"),
      userId: id("eve"),
      subdomain: id("eve"),
      credentialHash: "x",
      createdAt: now,
    });
    const label = host.split(".")[0];
    const port = `${label}--3000.getbb.app`;
    const from = async (at: string, headers: Record<string, string>) =>
      (await ask("/run", { as: "owner", method: "POST", at, headers })).reached;
    for (const at of [host, port]) {
      for (const headers of [
        { origin: `https://${id("eve")}.getbb.app` },
        { origin: `https://${id("eve")}--3000.getbb.app` },
        { origin: "https://nobody.getbb.app" },
        { origin: "null", "sec-fetch-site": "same-site" },
      ] as Record<string, string>[])
        expect([at, headers, await from(at, headers)]).toEqual([
          at,
          headers,
          false,
        ]);
      for (const headers of [
        {},
        { origin: `https://${at}` },
        { origin: `https://${label}--4000.getbb.app` },
        { origin: "https://getbb.app" },
      ] as Record<string, string>[])
        expect([at, headers, await from(at, headers)]).toEqual([
          at,
          headers,
          true,
        ]);
    }
  });

  it("closes the gate again when the server leaves someone out", async () => {
    const update = (accounts: string[]) =>
      setMembers(id("server-credential"), { accounts, acceptsJoins: false });
    await update([id("sam"), id("eve")]);
    expect((await ask("/", { as: "sam" })).reached).toBe(true);
    await update([id("eve")]);
    expect((await ask("/", { as: "sam" })).reached).toBe(false);
    expect((await ask("/", { as: "eve" })).reached).toBe(true);
    await update([]);
    expect(await members()).toEqual([]);
  });

  it("shows anybody with an account the join page, and nothing else, while an invite is open", async () => {
    await ask("/", { as: "sam" });
    await setMembers(id("server-credential"), {
      accounts: [],
      acceptsJoins: true,
    });
    const html = { accept: "text/html" };
    const reaches = async (path: string, init: RequestInit = {}) =>
      (await ask(path, { as: "sam", ...init })).reached;
    expect(await reaches("/join", { headers: html })).toBe(true);
    expect(await reaches("/assets/app.js")).toBe(true);
    expect(await reaches("/", { headers: html })).toBe(false);
    expect(await reaches("/threads/thr_1", { headers: html })).toBe(false);
    expect(await reaches("/api/v1/threads")).toBe(false);
    expect(await reaches("/api/v1/people")).toBe(false);
    expect(await reaches("/ws")).toBe(false);
    expect(await reaches("/internal/hosts")).toBe(false);

    const preview = await ask("/api/v1/people/join/preview", {
      as: "sam",
      method: "POST",
      body: "{}",
    });
    expect(preview.gate).toEqual({
      "x-bb-gate-auth": "account",
      "x-bb-gate-account-id": id("sam"),
      "x-bb-gate-account-name": "S%C3%A4m",
    });
  });

  it("lets someone in as soon as the server has taken their invite", async () => {
    await setMembers(id("server-credential"), {
      accounts: [],
      acceptsJoins: true,
    });
    const join = (answer: Response) =>
      ask("/api/v1/people/join", {
        as: "sam",
        method: "POST",
        body: "{}",
        answer,
      });
    await join(new Response("{}", { status: 404 }));
    expect(await members()).toEqual([]);
    await join(new Response("{}", { headers: { "x-bb-gate-joined": "1" } }));
    expect(await members()).toEqual([id("sam")]);
    expect((await ask("/", { as: "sam" })).reached).toBe(true);
    expect(
      await db
        .select()
        .from(auditLog)
        .where(eq(auditLog.userId, id("sam"))),
    ).toMatchObject([{ action: "server-joined" }]);
  });

  it("takes the list only from the server itself", async () => {
    await db.insert(machine).values({
      id: id("machine"),
      userId: id("owner"),
      credentialHash: await sha256Hex(id("machine-credential")),
      createdAt: now,
    });
    const update = { accounts: [id("eve")], acceptsJoins: true };
    for (const credential of ["", "wrong", id("machine-credential")])
      expect((await setMembers(credential, update)).response.status).toBe(401);
    for (const body of [{}, { accounts: "x", acceptsJoins: true }, [1]])
      expect(
        (await setMembers(id("server-credential"), body)).response.status,
      ).toBe(400);
    expect(await members()).toEqual([]);
  });

  it("lets a member's machine in under its owner's name", async () => {
    await db.insert(machine).values({
      id: id("laptop"),
      userId: id("sam"),
      credentialHash: await sha256Hex(id("laptop-credential")),
      createdAt: now,
    });
    const asMachine = (path: string, method = "GET") =>
      ask(path, {
        method,
        headers: { "x-bb-connect-machine": id("laptop-credential") },
      });
    expect((await asMachine("/api/v1/threads")).response.status).toBe(403);
    await replaceServerMembers(
      db,
      { serverId: id("srv"), userId: id("owner") },
      { accounts: [id("sam")], acceptsJoins: false },
    );
    expect((await asMachine("/internal/session")).gate).toEqual({
      "x-bb-gate-auth": "machine",
      "x-bb-gate-machine-id": id("laptop"),
      "x-bb-gate-account-id": id("sam"),
    });
    expect(
      (await asMachine("/api/v1/hosts/join-codes", "POST")).response.status,
    ).toBe(403);
  });

  it("lists shared servers apart from an account's own", async () => {
    await setMembers(id("server-credential"), {
      accounts: [id("sam")],
      acceptsJoins: false,
    });
    const list = async (as: string) =>
      (await ask("/api/connect/servers", { as })).response.json();
    const listing = {
      handle: host.split(".")[0],
      name: "default",
      live: false,
    };
    expect(await list("sam")).toEqual({
      servers: [],
      shared: [{ ...listing, owner: "owner" }],
    });
    expect(await list("owner")).toEqual({ servers: [listing], shared: [] });
  });
});
