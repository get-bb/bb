/**
 * Signing in to a model provider through the platform, as the page does (the `model-access`
 * operations, named `modelAccess.*` in the catalog): with a stand-in
 * provider of the test's own (`stand-in-provider.ts`), whose token endpoint and completion
 * endpoint are a server here. No test reaches a real provider.
 *
 * Ada signs in to her own account by pasting the code the provider showed; its model is offered
 * to her and not to Bea; a thread answers with it; Bea, who reads Ada's shared thread, can
 * neither write in it nor use, read or sign out Ada's own account; in Bea's own thread her own
 * key is used, and the server's once Ada, its owner, signs the server in, never Ada's; Ada
 * signs out. Nothing the provider issued, nor the
 * code, is in anything the platform or the backend printed, nor in plain in the data folder.
 */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ThreadState } from "@do-code/protocol";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  cleanUp,
  type Person,
  type Running,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
import { Client, doCodeApps, doCodeSecret, echoEnv, requestId, settled } from "./helpers.ts";

const secret = (what: string) => `${what}-${randomBytes(16).toString("hex")}`;
/** The code the stand-in "shows" once the person signs in, and what it issues for it. */
const CODE = secret("code");
const ACCESS = secret("access");
const REFRESH = secret("refresh");
/** A code the token endpoint answers with an access token and no refresh token. */
const LEAKY_CODE = secret("leaky");
const LEAKED = secret("leaked");
/** Keys typed in: Ada's own, and the server's. */
const OWN_KEY = secret("sk-own");
const TEAM_KEY = secret("sk-team");
const SECRETS = { CODE, ACCESS, REFRESH, LEAKY_CODE, LEAKED, OWN_KEY, TEAM_KEY };
const ANSWER = "The stand-in answers.";
const MODEL = "standin/big-1";

/** The bearer of each completion the stand-in was asked for. */
const completions: string[] = [];
let standIn: Server;
let platform: Running;
let ws: string;
let ada: Client;
let bea: Client;

beforeAll(async () => {
  standIn = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      const json = (data: unknown, status = 200) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(data));
      };
      if (request.url === "/token") {
        const asked = JSON.parse(body) as Record<string, string>;
        if (asked["grant_type"] === "authorization_code" && asked["code"] === CODE) {
          return json({ access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600 });
        }
        if (asked["grant_type"] === "authorization_code" && asked["code"] === LEAKY_CODE) {
          return json({ access_token: LEAKED, expires_in: 3600 });
        }
        // As a provider answers a code it did not issue: the code, said back.
        return json({ error: "invalid_grant", code: asked["code"] ?? null }, 400);
      }
      if (request.url === "/complete") {
        const bearer = (request.headers.authorization ?? "").replace(/^Bearer /, "");
        completions.push(bearer);
        if (![ACCESS, OWN_KEY, TEAM_KEY].includes(bearer)) return json({ error: "no" }, 401);
        response.writeHead(200, { "content-type": "text/plain" });
        return response.end(ANSWER);
      }
      response.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => standIn.listen(0, "127.0.0.1", resolve));
  const { port } = standIn.address() as AddressInfo;

  let people: { ada: Person; bea: Person };
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo({
    apps: doCodeApps(),
    env: {
      ...echoEnv,
      DOCODE_TEST_MODEL_PROVIDERS: fileURLToPath(
        new URL("./stand-in-provider.ts", import.meta.url),
      ),
      DOCODE_TEST_STAND_IN_URL: `http://127.0.0.1:${port}`,
      // A model granted to everyone's email address, which is not served (an email here is not
      // one anybody checked).
      DOCODE_EXTRA_MODELS: "standin/extra-1",
      DOCODE_EXTRA_MODELS_FOR: "*",
      // No titles from a model: the completions counted here are the ones the messages made.
      DOCODE_TITLE_MODEL: "off",
    },
  }));
  await platform.waitFor(/\[do-code\] ready/);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
  await new Promise((resolve) => standIn.close(resolve));
});

/** What the composer offers: for a new thread (as the page asks), or in a thread. */
const offered = async (client: Client, input: object = {}) =>
  ((await client.ok("models.list", input)).models as { id: string; source?: string }[]).map(
    (option) => option.id,
  );

/** Send in a thread, and the thread once it has answered (or failed to). */
const say = async (client: Client, threadId: string, text: string): Promise<ThreadState> => {
  const before = ((await client.ok("threads.state", { threadId })) as ThreadState).messages.length;
  await client.ok("threads.send", { threadId, text, requestId: requestId() });
  let state: ThreadState | undefined;
  await waitUntil(async () => {
    state = (await client.ok("threads.state", { threadId })) as ThreadState;
    return settled(state) && state.messages.length >= before + 2;
  }, 60_000);
  return state!;
};
const last = (state: ThreadState) => state.messages.at(-1)!;
const textOf = (state: ThreadState) =>
  last(state)
    .parts.flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("");

let threadId: string;

test("Ada signs in to her own account by pasting the code the provider showed", async () => {
  const { providers } = await ada.ok("modelAccess.providers", {});
  expect(providers.map((one: { id: string }) => one.id)).toEqual(["standin"]);
  expect(await offered(ada)).toEqual(["echo/echo-1"]);

  // The first step: a link to open, and a question for the code it ends on.
  const started = await ada.ok("modelAccess.startSignIn", {
    scope: "personal",
    provider: "standin",
  });
  expect(started.step).toMatchObject({
    status: "waiting",
    kind: "subscription",
    authUrl: {
      url: expect.stringMatching(/\/authorize$/),
      instructions:
        "Open the link and sign in, then copy the code Stand-in shows and paste it below.",
    },
    prompt: { type: "manual_code" },
  });
  // Bea has no sign-in of her own under way, and cannot reach Ada's: "personal" is the caller's.
  expect(
    (await bea.ok("modelAccess.signIn", { scope: "personal", provider: "standin" })).step,
  ).toBe(null);

  // A code the provider did not issue: the sign-in fails, in words without the code.
  const wrong = await ada.ok("modelAccess.completeSignIn", {
    scope: "personal",
    provider: "standin",
    code: `not-${CODE}`,
  });
  expect(wrong.step.status).toBe("failed");
  expect(wrong.step.error).toMatch(/^Stand-in token exchange failed \(400\)/);
  expect(wrong.step.error).not.toContain(CODE);

  // An answer that has the access token and lacks the rest: failed, without the token.
  await ada.ok("modelAccess.startSignIn", { scope: "personal", provider: "standin" });
  const leaky = await ada.ok("modelAccess.completeSignIn", {
    scope: "personal",
    provider: "standin",
    code: LEAKY_CODE,
  });
  expect(leaky.step.status).toBe("failed");
  expect(leaky.step.error).toBe("Stand-in token exchange response missing fields: [not shown]");

  await ada.ok("modelAccess.startSignIn", { scope: "personal", provider: "standin" });
  const done = await ada.ok("modelAccess.completeSignIn", {
    scope: "personal",
    provider: "standin",
    code: CODE,
  });
  expect(done.step).toMatchObject({
    status: "done",
    signIn: { provider: "standin", kind: "subscription", scope: "personal" },
  });
  const { signIns } = await ada.ok("modelAccess.list", { scope: "personal" });
  expect(signIns.map((one: { provider: string }) => one.provider)).toEqual(["standin"]);
  expect(JSON.stringify(signIns)).not.toContain(ACCESS);

  // Its model is offered to her, and not to Bea; the model granted by email to nobody.
  expect(await offered(ada)).toEqual([MODEL]);
  expect(await offered(bea)).toEqual(["echo/echo-1"]);
  expect((await bea.ok("modelAccess.list", { scope: "personal" })).signIns).toEqual([]);
});

test("a thread of Ada's answers with it", async () => {
  const thread = await ada.ok("threads.create", { requestId: requestId() });
  expect(thread).toMatchObject({ model: MODEL, private: false });
  threadId = thread.id;
  completions.length = 0;
  const state = await say(ada, threadId, "hello");
  expect(textOf(state)).toBe(ANSWER);
  expect(completions).toEqual([ACCESS]);
});

test("Bea, who reads Ada's shared thread, can neither write in it nor use, read or sign out Ada's account", async () => {
  const only = "Only Ada, who created this thread, can write in it.";
  // What Ada's thread may run on is not hers to ask, nor to choose, nor to see.
  const listed = await bea.call("models.list", { threadId });
  expect([listed.status, listed.body.error]).toEqual([
    422,
    expect.objectContaining({ name: "Denied", message: only }),
  ]);
  const accounts = await bea.ok("modelAccess.accounts", { provider: "standin", threadId });
  expect(accounts).toMatchObject({ accounts: [], inUse: null, canChoose: false });
  const chose = await bea.call("modelAccess.choose", {
    provider: "standin",
    threadId,
    account: { scope: "personal", accountId: "standin" },
  });
  expect([chose.status, chose.body.error?.name]).toEqual([422, "Denied"]);
  // Nothing she says in it runs, on Ada's account or any.
  completions.length = 0;
  const sent = await bea.call("threads.send", { threadId, text: "may I?", requestId: requestId() });
  expect([sent.status, sent.body.error]).toEqual([
    422,
    expect.objectContaining({ name: "Denied", message: only }),
  ]);
  expect(completions).toEqual([]);
  // A thread of her own cannot be started on it.
  const started = await bea.call("threads.create", {
    model: MODEL,
    requestId: requestId(),
  });
  expect([started.status, started.body.error?.name]).toEqual([422, "Invalid"]);

  // Signing out "her own" signs out nothing of Ada's.
  await bea.ok("modelAccess.signOut", { scope: "personal", provider: "standin" });
  expect((await ada.ok("modelAccess.list", { scope: "personal" })).signIns).toHaveLength(1);
  // Nor may she sign the server in or out: that is its owner's.
  const keyed = await bea.call("modelAccess.setKey", {
    scope: "workspace",
    provider: "standin",
    key: TEAM_KEY,
  });
  expect([keyed.status, keyed.body.error?.name]).toEqual([422, "Denied"]);
});

test("in Bea's own thread her own key is used, then the server's once Ada signs it in, and never Ada's", async () => {
  await bea.ok("modelAccess.setKey", { scope: "personal", provider: "standin", key: OWN_KEY });
  expect(await offered(bea)).toContain(MODEL);
  const hers = (await bea.ok("threads.create", { model: MODEL, requestId: requestId() })) as {
    id: string;
  };
  completions.length = 0;
  expect(textOf(await say(bea, hers.id, "on my key"))).toBe(ANSWER);
  expect(textOf(await say(ada, threadId, "and on mine"))).toBe(ANSWER);
  expect(completions).toEqual([OWN_KEY, ACCESS]);
  // Ada reads Bea's thread, and nothing she asks runs in it.
  const asked = await ada.call("threads.send", {
    threadId: hers.id,
    text: "mine now?",
    requestId: requestId(),
  });
  expect([asked.status, asked.body.error?.message]).toEqual([
    422,
    "Only Bea, who created this thread, can write in it.",
  ]);

  // Signed out of her own, with the server signed in: the server's, and still never Ada's.
  await bea.ok("modelAccess.signOut", { scope: "personal", provider: "standin" });
  await ada.ok("modelAccess.setKey", {
    scope: "workspace",
    provider: "standin",
    key: TEAM_KEY,
  });
  completions.length = 0;
  expect(textOf(await say(bea, hers.id, "and now?"))).toBe(ANSWER);
  expect(textOf(await say(ada, threadId, "and mine?"))).toBe(ANSWER);
  expect(completions).toEqual([TEAM_KEY, ACCESS]);
  expect((await ada.ok("modelAccess.list", { scope: "personal" })).signIns).toHaveLength(1);
  await ada.ok("modelAccess.signOut", {
    scope: "workspace",
    provider: "standin",
  });
});

test("Ada signs out, and her thread says it is not signed in", async () => {
  expect((await ada.ok("modelAccess.signOut", { scope: "personal", provider: "standin" })).ok).toBe(
    true,
  );
  expect((await ada.ok("modelAccess.list", { scope: "personal" })).signIns).toEqual([]);
  expect(await offered(ada)).toEqual(["echo/echo-1"]);
  completions.length = 0;
  const state = await say(ada, threadId, "still there?");
  expect(last(state).status).toBe("error");
  expect(last(state).error).toMatch(/^Not signed in to Stand-in/);
  expect(completions).toEqual([]);
});

test("no token, code or key is in what was printed, nor in plain in the data folder", async () => {
  const output = platform.output();
  expect(output).toContain("[do-code]");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(path);
    }
  };
  walk(platform.dataDir);
  // What sign-ins are sealed with is not in the data folder: it comes from the app's secret.
  expect(files.some((file) => file.endsWith(join("do-code", "auth-secret")))).toBe(false);
  for (const [name, value] of Object.entries({ ...SECRETS, key: doCodeSecret(platform.dataDir) })) {
    expect(output.includes(value), `${name} in the output`).toBe(false);
    for (const file of files) {
      expect(readFileSync(file).includes(value), `${name} in ${file}`).toBe(false);
    }
  }
});
