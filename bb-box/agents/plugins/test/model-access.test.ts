import {
  resetAtOf,
  type ModelOption,
  type ThreadState,
} from "@bb-box/agents-protocol";
import {
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai/providers/faux";
import type { Provider } from "@earendil-works/pi-ai/models";
import { createDeploymentModels, threadModels } from "@bb-box/agents-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SignIn, Step } from "../model-access/contract.ts";
import { modelProviders, signInMethods } from "../model-access/providers.ts";
import { open, seal } from "../model-access/seal.ts";
import {
  createModelAccessPlugin,
  forTheWeb,
  reason,
  withoutSecrets,
} from "../model-access/server.ts";
import type { Summary } from "../usage/contract.ts";
import {
  type Bb,
  callTool,
  deployment,
  newThread,
  settled,
} from "./helpers.ts";

/**
 * A provider that stands in for a real one: pi's faux provider, which answers without a
 * network, behind the kinds of sign-in a real one has. It notes what every request was made
 * with and how often a token was exchanged. No real provider is asked anything in this file.
 */
function standIn(id: string, name: string) {
  const faux = fauxProvider({
    provider: id,
    models: [{ id: "big-1", name: `${name} Big` }],
    tokensPerSecond: 100_000,
  });
  faux.appendResponses(
    Array.from(
      { length: 300 },
      () => () => fauxAssistantMessage(`This is ${name} answering.`),
    ),
  );
  const seen = {
    keys: [] as (string | undefined)[],
    refreshes: 0,
    expiresIn: 3_600_000,
  };
  const noting =
    (name: "stream" | "streamSimple") =>
    (model: never, context: never, options?: { apiKey?: string }) => {
      seen.keys.push(options?.apiKey);
      return faux.provider[name](model, context, options as never);
    };
  const provider = {
    ...faux.provider,
    id,
    name,
    getModels: () => faux.provider.getModels(),
    stream: noting("stream"),
    streamSimple: noting("streamSimple"),
    auth: {
      apiKey: {
        name: "API key",
        login: async (ask) => ({
          type: "api_key",
          key: await ask.prompt({ type: "secret", message: "Paste the key" }),
        }),
        resolve: async ({ credential }) =>
          credential?.key === undefined
            ? undefined
            : { auth: { apiKey: credential.key } },
      },
      oauth: {
        name: `${name} Plan`,
        isSubscription: true,
        login: async (ask) => {
          ask.notify({
            type: "auth_url",
            url: "https://stand-in.test/authorize",
            instructions: "Continue in your browser.",
          });
          let code = await ask.prompt({
            type: "manual_code",
            message: "Paste the code",
          });
          // As GitHub Copilot asks for a host that most people leave out.
          if (code === "enterprise") {
            const host = await ask.prompt({
              type: "text",
              message: "GitHub Enterprise URL/domain (blank for github.com)",
            });
            code = host === "" ? "good-code" : "a host was given";
          }
          if (code !== "good-code")
            throw new Error("That code is not the one that was shown.");
          return {
            type: "oauth",
            access: "access-1",
            refresh: "refresh-1",
            expires: Date.now() + seen.expiresIn,
          };
        },
        refresh: async (credential) => {
          seen.refreshes++;
          await new Promise((resolve) => setTimeout(resolve, 40));
          return {
            ...credential,
            type: "oauth",
            access: `access-${seen.refreshes + 1}`,
            expires: Date.now() + 3_600_000,
          };
        },
        toAuth: async (credential) => ({ apiKey: credential.access }),
      },
    },
  } as Provider;
  return { provider, seen };
}

const MODEL = "standin/big-1";
const PLAN = "plan/big-1";

describe("what a provider says beside its sign-in link", () => {
  it("is put for a page in a browser where the words are known, and left alone otherwise", () => {
    expect(
      forTheWeb(
        "Complete sign-in in your browser. If the browser is on another machine, paste the final redirect URL here.",
      ),
    ).toBe(
      "Open the link and sign in. The page you end on may not load: copy its whole address from the address bar and paste it below.",
    );
    expect(
      forTheWeb(
        "Complete login in your browser, then copy the code Anthropic shows and paste it here.",
      ),
    ).toBe(
      "Open the link and sign in, then copy the code Anthropic shows and paste it below.",
    );
    expect(
      forTheWeb("A browser window should open. Complete login to finish."),
    ).toBe(
      "Open the link and sign in. The page you end on may not load: copy its whole address from the address bar and paste it below.",
    );
    expect(forTheWeb("Scan the code with your phone.")).toBe(
      "Scan the code with your phone.",
    );
  });
});

describe("what a provider's error says", () => {
  it("leaves out a body, an answer in braces, and anything that looks like a token", () => {
    expect(
      reason(
        new Error(
          'OpenAI Codex token exchange response missing fields: {"access_token":"eyJhbGciOi.payload.sig","id_token":"x"}',
        ),
      ),
    ).toBe("OpenAI Codex token exchange response missing fields: [not shown]");
    expect(
      reason(
        new Error(
          "Anthropic token exchange returned invalid JSON. url=https://platform.claude.com/v1/oauth/token; body=access=sk-ant-oat01-abc; details=Unexpected token",
        ),
      ),
    ).toBe(
      "Anthropic token exchange returned invalid JSON. url=https://platform.claude.com/v1/oauth/token; body=[not shown]; details=Unexpected token",
    );
    expect(
      reason(
        new Error(
          "Bad code Xk3mQ9vT2pLw8RzY4nBc6HdJ#state1234567890abcdefghij",
        ),
      ),
    ).toBe("Bad code [not shown]#[not shown]");
    expect(withoutSecrets("That code is not the one that was shown.")).toBe(
      "That code is not the one that was shown.",
    );
  });
});

describe("model sign-ins", () => {
  let bb: Bb;
  const one = standIn("standin", "Stand-in");
  const plan = standIn("plan", "Plan");
  /** Everything any operation answered, to see that no credential is in it. */
  const answered: string[] = [];
  let sent = 0;

  const call = async <T>(
    user: string,
    method: string,
    path: string,
    body?: unknown,
  ) => {
    const response = await bb.request(user, method, `/api/v1${path}`, body);
    const text = await response.text();
    answered.push(text);
    return {
      status: response.status,
      body: (text === "" ? null : JSON.parse(text)) as T,
    };
  };
  const offered = async (user: string) =>
    (
      await call<{ models: ModelOption[]; default: string }>(
        user,
        "GET",
        "/models",
      )
    ).body;
  const say = async (
    user: string,
    threadId: string,
    text = "hello",
  ): Promise<ThreadState> => {
    const before = (
      await bb.api<{ messages: unknown[] }>(
        user,
        "GET",
        `/api/v1/threads/${threadId}/state`,
      )
    ).messages.length;
    const response = await bb.request(
      user,
      "POST",
      `/api/v1/threads/${threadId}/messages`,
      {
        text,
        requestId: `sign-in-test-${++sent}`,
      },
    );
    expect(response.status).toBe(202);
    return bb.follow(
      user,
      threadId,
      (s) => settled(s) && s.messages.length >= before + 2,
    );
  };
  const last = (state: ThreadState) => state.messages.at(-1)!;
  const text = (state: ThreadState) =>
    last(state)
      .parts.flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("");

  beforeAll(async () => {
    // No titles from a model: the requests counted here are the ones the messages made.
    bb = await deployment(
      { AGENTS_TEST_PRICE_PER_MTOK: "1000000", AGENTS_TITLE_MODEL: "off" },
      [
        createModelAccessPlugin({
          providers: () => [one.provider, plan.provider],
        }),
      ],
    );
    await bb.person("maya");
  });
  afterAll(() => bb.close());

  it("answers with the echo model when nobody is signed in to anything", async () => {
    const list = await offered("sawyer");
    expect(list.models.map((option) => option.id)).toEqual(["echo/echo-1"]);
    expect(list.models[0]!.source).toBe("deployment");
    const thread = await newThread(bb);
    expect(text(await say("sawyer", thread.id))).toContain("You said: hello");
    const listed = await call<{ signIns: SignIn[] }>(
      "sawyer",
      "GET",
      "/model-access/sign-ins?scope=personal",
    );
    expect(listed.body.signIns).toEqual([]);
  });

  it("says what can be signed in to, and how", async () => {
    const { body } = await call<{
      providers: { id: string; methods: { kind: string }[] }[];
    }>("sawyer", "GET", "/model-access/providers");
    expect(body.providers.map((entry) => entry.id)).toEqual([
      "standin",
      "plan",
    ]);
    expect(body.providers[0]!.methods.map((method) => method.kind)).toEqual([
      "subscription",
      "key",
    ]);
    // pi's own list, as a deployment has it: no provider that signs in with the server's files.
    const real = modelProviders();
    const ids = real.map((entry) => entry.id);
    expect(ids).toContain("anthropic");
    expect(ids).toContain("openai-codex");
    for (const left of ["amazon-bedrock", "google-vertex", "radius"])
      expect(ids).not.toContain(left);
    const claude = signInMethods(
      real.find((entry) => entry.id === "anthropic")!,
    );
    expect(
      claude.some(
        (method) => method.kind === "subscription" && method.subscription,
      ),
    ).toBe(true);
  });

  it("gives a person's own key to that person's threads, and to nobody else", async () => {
    const set = await call<{ signIn: SignIn }>(
      "sawyer",
      "PUT",
      "/model-access/sign-ins/key",
      {
        scope: "personal",
        provider: "standin",
        key: "sk-sawyer-own",
      },
    );
    expect(set.status).toBe(200);
    expect(set.body.signIn).toMatchObject({
      provider: "standin",
      kind: "key",
      scope: "personal",
      by: { id: "sawyer", name: "Sawyer" },
      models: 1,
    });
    const mine = await offered("sawyer");
    expect(mine.models.map((option) => [option.id, option.source])).toEqual([
      [MODEL, "personal"],
    ]);
    expect(mine.default).toBe(MODEL);
    expect((await offered("maya")).models.map((option) => option.id)).toEqual([
      "echo/echo-1",
    ]);

    // A new thread with no model chosen runs on the first one its starter is offered.
    const thread = await newThread(bb, "sawyer", { private: false });
    expect(thread.model).toBe(MODEL);
    one.seen.keys.length = 0;
    expect(text(await say("sawyer", thread.id))).toBe(
      "This is Stand-in answering.",
    );
    expect(one.seen.keys).toEqual(["sk-sawyer-own"]);

    // Another member is not offered it, and a thread of theirs cannot be started on it.
    const refused = await call("maya", "POST", "/threads", { model: MODEL });
    expect(refused.status).toBe(400);

    // She reads his thread, which is shared, and writes nothing in it: she is not told what it
    // may run on, and nothing she asks there runs, in words that say whose it is.
    const there = await call<{ error: string }>(
      "maya",
      "GET",
      `/models?threadId=${thread.id}`,
    );
    expect([there.status, there.body.error]).toEqual([
      403,
      "Only Sawyer, who created this thread, can write in it.",
    ]);
    one.seen.keys.length = 0;
    const asked = await bb.request(
      "maya",
      "POST",
      `/api/v1/threads/${thread.id}/messages`,
      {
        text: "may I?",
        requestId: "maya-may-i",
      },
    );
    expect(asked.status).toBe(403);
    expect(one.seen.keys).toEqual([]);
    // What he asks of it next runs on his key again.
    expect(text(await say("sawyer", thread.id, "mine"))).toBe(
      "This is Stand-in answering.",
    );
    expect(one.seen.keys).toEqual(["sk-sawyer-own"]);
  });

  it("counts what a person's own sign-in spent apart, and against no limit", async () => {
    // What the deployment's model cost the server so far, in the tests before, and half a
    // dollar more.
    const spent = (await bb.api<Summary>("sawyer", "GET", "/api/v1/usage"))
      .total.cost;
    await bb.api("sawyer", "PUT", "/api/v1/usage/budget", {
      monthlyUsd: spent + 0.5,
    });
    const thread = await newThread(bb, "sawyer", {
      private: false,
      model: MODEL,
    });
    await say("sawyer", thread.id);
    const until = Date.now() + 10_000;
    let summary: Summary;
    for (;;) {
      await bb.api("sawyer", "GET", `/api/v1/threads/${thread.id}/state`);
      summary = await bb.api<Summary>("sawyer", "GET", "/api/v1/usage");
      if (summary.signIns.personal.output > 0 || Date.now() > until) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    // Priced at a dollar a token here, so the deployment's key would be far past half a dollar.
    expect(summary.signIns.personal.cost).toBeGreaterThan(0.5);
    expect(summary.total.cost).toBe(spent);
    expect(summary.budget.reached).toBe(false);
    await say("sawyer", thread.id, "and again");
    await bb.api("sawyer", "PUT", "/api/v1/usage/budget", { monthlyUsd: null });
  });

  it("serves everyone's threads once the server is signed in, a person's own first", async () => {
    const member = await call("maya", "PUT", "/model-access/sign-ins/key", {
      scope: "workspace",
      provider: "standin",
      key: "sk-maya-tries",
    });
    expect(member.status).toBe(403);
    const set = await call("sawyer", "PUT", "/model-access/sign-ins/key", {
      scope: "workspace",
      provider: "standin",
      key: "sk-team-shared",
    });
    expect(set.status).toBe(200);
    // Members read the server's sign-ins. Nobody reads another person's.
    const read = await call<{ signIns: SignIn[] }>(
      "maya",
      "GET",
      "/model-access/sign-ins?scope=workspace",
    );
    expect(
      read.body.signIns.map((signIn) => [signIn.provider, signIn.by.name]),
    ).toEqual([["standin", "Sawyer"]]);
    expect((await offered("maya")).models.map((o) => [o.id, o.source])).toEqual(
      [[MODEL, "workspace"]],
    );
    expect(
      (await offered("sawyer")).models.map((o) => [o.id, o.source]),
    ).toEqual([[MODEL, "personal"]]);

    one.seen.keys.length = 0;
    const hers = await newThread(bb, "maya", { private: false });
    expect(hers.model).toBe(MODEL);
    await say("maya", hers.id);
    expect(one.seen.keys).toEqual(["sk-team-shared"]);

    one.seen.keys.length = 0;
    const his = await newThread(bb, "sawyer", { private: false });
    await say("sawyer", his.id);
    expect(one.seen.keys).toEqual(["sk-sawyer-own"]);
  });

  it("fails a run in words when the sign-in its model needs is gone", async () => {
    const thread = await newThread(bb, "sawyer", { model: MODEL });
    await say("sawyer", thread.id);
    // His own sign-in, and the server's, which would answer for him without it.
    for (const scope of ["personal", "workspace"]) {
      const out = await call(
        "sawyer",
        "DELETE",
        `/model-access/sign-ins?scope=${scope}&provider=standin`,
      );
      expect(out.status).toBe(200);
    }
    one.seen.keys.length = 0;
    const state = await say("sawyer", thread.id, "still there?");
    expect(last(state).status).toBe("error");
    expect(last(state).error).toMatch(
      /^Not signed in to Stand-in: .*neither Sawyer, whose thread/,
    );
    expect(last(state).errorClass).toBe("sign_in_missing");
    // It was not answered by anything else.
    expect(one.seen.keys).toEqual([]);
    expect((await offered("sawyer")).models.map((option) => option.id)).toEqual(
      ["echo/echo-1"],
    );
  });

  it("takes nothing for an answer where the provider allows it, and only there", async () => {
    const complete = (code: string) =>
      call<{ step: Step }>("maya", "POST", "/model-access/sign-ins/complete", {
        scope: "personal",
        provider: "plan",
        code,
      });
    const started = await call<{ step: Step }>(
      "maya",
      "POST",
      "/model-access/sign-ins/start",
      {
        scope: "personal",
        provider: "plan",
        kind: "subscription",
      },
    );
    // The provider's words are a command line's: they are put for a page.
    expect(started.body.step.authUrl).toMatchObject({
      instructions: "Open the link and continue there.",
    });
    expect(started.body.step.prompt?.allowEmpty).toBeUndefined();
    expect((await complete("")).status).toBe(400);
    const asked = await complete("enterprise");
    expect(asked.body.step.prompt).toMatchObject({
      type: "text",
      allowEmpty: true,
    });
    const done = await complete("");
    expect(done.status).toBe(200);
    expect(done.body.step).toMatchObject({ status: "done" });
  });

  it("refuses the server's sign-in to anyone but the owner, and says what to do", async () => {
    const refused = await call<{ error: string }>(
      "maya",
      "POST",
      "/model-access/sign-ins/start",
      {
        scope: "workspace",
        provider: "plan",
        kind: "subscription",
      },
    );
    expect(refused.status).toBe(403);
    expect(refused.body.error).toContain("Sign in for yourself");
  });

  it("signs in with a subscription, and exchanges a token that ran out once", async () => {
    // The token this sign-in comes to has run out already.
    plan.seen.expiresIn = -1000;
    const started = await call<{ step: Step }>(
      "sawyer",
      "POST",
      "/model-access/sign-ins/start",
      {
        scope: "personal",
        provider: "plan",
        kind: "subscription",
      },
    );
    expect(started.body.step).toMatchObject({
      status: "waiting",
      kind: "subscription",
      authUrl: { url: "https://stand-in.test/authorize" },
      prompt: { type: "manual_code", message: "Paste the code" },
    });
    // Somebody else cannot answer it.
    const other = await call(
      "maya",
      "POST",
      "/model-access/sign-ins/complete",
      {
        scope: "workspace",
        provider: "plan",
        code: "good-code",
      },
    );
    expect(other.status).toBeGreaterThanOrEqual(400);
    const done = await call<{ step: Step }>(
      "sawyer",
      "POST",
      "/model-access/sign-ins/complete",
      {
        scope: "personal",
        provider: "plan",
        code: "good-code",
      },
    );
    expect(done.body.step).toMatchObject({
      status: "done",
      prompt: null,
      signIn: {
        provider: "plan",
        kind: "subscription",
        subscription: true,
        scope: "personal",
      },
    });
    const mine = await offered("sawyer");
    expect(mine.models.find((option) => option.id === PLAN)).toMatchObject({
      source: "personal",
      subscription: true,
      inputCost: 0,
    });

    const threads = await Promise.all([
      newThread(bb, "sawyer", { model: PLAN }),
      newThread(bb, "sawyer", { model: PLAN }),
    ]);
    const states = await Promise.all(
      threads.map((thread) => say("sawyer", thread.id)),
    );
    for (const state of states)
      expect(text(state)).toBe("This is Plan answering.");
    expect(plan.seen.refreshes).toBe(1);
    expect(plan.seen.keys).toEqual(["access-2", "access-2"]);
    const kept = await call<{ signIns: SignIn[] }>(
      "sawyer",
      "GET",
      "/model-access/sign-ins?scope=personal",
    );
    expect(kept.body.signIns[0]!.expiresAt).toBeGreaterThan(Date.now());
  });

  it("returns no credential from any operation, and keeps the thread's door shut", async () => {
    // What was written is in the audit log, by name, without what was typed.
    const log = await call<unknown>("sawyer", "GET", "/audit");
    expect(log.status).toBe(200);
    expect(JSON.stringify(log.body)).toContain("model-access.setKey");
    await call<unknown>("sawyer", "GET", "/audit");
    const all = answered.join("\n");
    for (const secret of [
      "sk-sawyer-own",
      "sk-team-shared",
      "access-",
      "refresh-1",
      "good-code",
    ]) {
      expect(all).not.toContain(secret);
    }
    for (const name of ["model-access.resolve", "model-access.held"]) {
      const response = await bb.request(
        "sawyer",
        "POST",
        `/api/v1/ops/${name}`,
        {
          threadId: "x",
          ownerId: "sawyer",
          action: "credential",
          scope: "workspace",
          provider: "standin",
        },
      );
      expect(response.status).toBe(404);
    }
  });
});

describe("several accounts with one provider", () => {
  let bb: Bb;
  const one = standIn("standin", "Stand-in");
  let sent = 0;
  let echoParent: string;
  type Accounts = {
    accounts: {
      scope: string;
      accountId: string;
      label: string;
      default: boolean;
    }[];
    chosen: { scope: string; accountId: string } | null;
    via: string;
    inUse: { scope: string; accountId: string } | null;
    canChoose: boolean;
  };

  const say = async (user: string, threadId: string, text = "hello") => {
    const before = (
      await bb.api<{ messages: unknown[] }>(
        user,
        "GET",
        `/api/v1/threads/${threadId}/state`,
      )
    ).messages.length;
    await bb.api(user, "POST", `/api/v1/threads/${threadId}/messages`, {
      text,
      requestId: `accounts-test-${++sent}`,
    });
    return bb.follow(
      user,
      threadId,
      (s) => settled(s) && s.messages.length >= before + 2,
    );
  };
  const keyed = async (user: string, body: object) =>
    (
      await bb.api<{ signIn: SignIn }>(
        user,
        "PUT",
        "/api/v1/model-access/sign-ins/key",
        body,
      )
    ).signIn;
  const accounts = (user: string, query: string) =>
    bb.api<Accounts>(
      user,
      "GET",
      `/api/v1/model-access/accounts?provider=standin&${query}`,
    );
  const choose = (user: string, body: object) =>
    bb.request(user, "PUT", "/api/v1/model-access/accounts", {
      provider: "standin",
      ...body,
    });
  /** The keys the requests made from here on were made with. */
  const keysOf = async (run: () => Promise<unknown>) => {
    one.seen.keys.length = 0;
    await run();
    return [...one.seen.keys];
  };

  beforeAll(async () => {
    bb = await deployment({ AGENTS_TITLE_MODEL: "off" }, [
      createModelAccessPlugin({ providers: () => [one.provider] }),
    ]);
    await bb.person("maya");
    // Made while nothing is signed in, so on the echo model, which can start a sub-thread.
    echoParent = (await newThread(bb, "sawyer")).id;
  });
  afterAll(() => bb.close());

  it("keeps a second account beside the first, each with a name, the first the default", async () => {
    const first = await keyed("sawyer", {
      scope: "personal",
      provider: "standin",
      key: "sk-a",
    });
    expect(first).toMatchObject({
      accountId: "standin",
      label: "Stand-in",
      default: true,
    });
    const second = await keyed("sawyer", {
      scope: "personal",
      provider: "standin",
      key: "sk-b",
      label: "Work",
    });
    expect(second.accountId).toMatch(/^standin~/);
    expect(second).toMatchObject({ label: "Work", default: false });
    const third = await keyed("sawyer", {
      scope: "personal",
      provider: "standin",
      key: "sk-c",
    });
    expect(third.label).toBe("Stand-in 2");
    // Replacing one account's key leaves the others alone.
    await keyed("sawyer", {
      scope: "personal",
      provider: "standin",
      key: "sk-c2",
      accountId: third.accountId,
    });
    const listed = await bb.api<{ signIns: SignIn[] }>(
      "sawyer",
      "GET",
      "/api/v1/model-access/sign-ins?scope=personal",
    );
    expect(
      listed.signIns.map((signIn) => [signIn.label, signIn.default]),
    ).toEqual([
      ["Stand-in", true],
      ["Work", false],
      ["Stand-in 2", false],
    ]);
    await bb.api(
      "sawyer",
      "DELETE",
      `/api/v1/model-access/sign-ins?scope=personal&provider=standin&accountId=${encodeURIComponent(third.accountId)}`,
    );
    await keyed("sawyer", {
      scope: "workspace",
      provider: "standin",
      key: "sk-team",
    });
    // One model for the provider, however many accounts.
    const offered = await bb.api<{ models: ModelOption[] }>(
      "sawyer",
      "GET",
      "/api/v1/models",
    );
    expect(offered.models.map((option) => option.id)).toEqual([MODEL]);
  });

  it("signs in to a subscription as another account, or as the same one again", async () => {
    const signIn = async (body: object) => {
      await bb.api("sawyer", "POST", "/api/v1/model-access/sign-ins/start", {
        scope: "personal",
        provider: "standin",
        kind: "subscription",
        ...body,
      });
      const done = await bb.api<{ step: Step }>(
        "sawyer",
        "POST",
        "/api/v1/model-access/sign-ins/complete",
        { scope: "personal", provider: "standin", code: "good-code" },
      );
      expect(done.step.status).toBe("done");
      return done.step.signIn!;
    };
    const plan = await signIn({ label: "Max" });
    expect(plan).toMatchObject({
      label: "Max",
      kind: "subscription",
      default: false,
    });
    const again = await signIn({ accountId: plan.accountId });
    expect(again).toMatchObject({ accountId: plan.accountId, label: "Max" });
    const all = await bb.api<{ signIns: SignIn[] }>(
      "sawyer",
      "GET",
      "/api/v1/model-access/sign-ins?scope=personal",
    );
    expect(all.signIns.filter((one) => one.label === "Max")).toHaveLength(1);
    await bb.api(
      "sawyer",
      "DELETE",
      `/api/v1/model-access/sign-ins?scope=personal&provider=standin&accountId=${encodeURIComponent(plan.accountId)}`,
    );
  });

  it("runs a thread on the account chosen for it, from its next request on", async () => {
    const thread = await newThread(bb, "sawyer", {
      private: false,
      model: MODEL,
    });
    expect(await keysOf(() => say("sawyer", thread.id))).toEqual(["sk-a"]);
    const before = await accounts("sawyer", `threadId=${thread.id}`);
    expect(
      before.accounts.map((account) => [account.scope, account.label]),
    ).toEqual([
      ["personal", "Stand-in"],
      ["personal", "Work"],
      ["workspace", "Stand-in"],
    ]);
    expect(before).toMatchObject({
      chosen: null,
      via: "default",
      canChoose: true,
    });
    expect(before.inUse).toEqual({ scope: "personal", accountId: "standin" });

    const work = before.accounts[1]!;
    const chose = await choose("sawyer", {
      threadId: thread.id,
      account: { scope: "personal", accountId: work.accountId },
    });
    expect(chose.status).toBe(200);
    expect(await keysOf(() => say("sawyer", thread.id, "again"))).toEqual([
      "sk-b",
    ]);
    const after = await accounts("sawyer", `threadId=${thread.id}`);
    expect(after).toMatchObject({
      via: "thread",
      inUse: { accountId: work.accountId },
    });

    await choose("sawyer", {
      threadId: thread.id,
      account: { scope: "workspace", accountId: "standin" },
    });
    expect(
      await keysOf(() => say("sawyer", thread.id, "and the team's")),
    ).toEqual(["sk-team"]);
    await choose("sawyer", { threadId: thread.id, account: null });
    expect(await keysOf(() => say("sawyer", thread.id, "back"))).toEqual([
      "sk-a",
    ]);

    // Nobody else chooses for it, or sees whose accounts it could run on.
    const theirs = await choose("maya", { threadId: thread.id, account: null });
    expect(theirs.status).toBe(403);
    expect(await accounts("maya", `threadId=${thread.id}`)).toMatchObject({
      accounts: [],
      canChoose: false,
    });
    // An account that is not there is not chosen.
    const missing = await choose("sawyer", {
      threadId: thread.id,
      account: { scope: "personal", accountId: "standin~nothere" },
    });
    expect(missing.status).toBe(404);
  });

  it("starts new threads on the account the person chose for them", async () => {
    const before = await accounts("sawyer", "");
    expect(before.inUse).toEqual({ scope: "personal", accountId: "standin" });
    await choose("sawyer", {
      account: { scope: "workspace", accountId: "standin" },
    });
    expect((await accounts("sawyer", "")).inUse).toEqual({
      scope: "workspace",
      accountId: "standin",
    });
    const thread = await newThread(bb, "sawyer", {
      private: false,
      model: MODEL,
    });
    expect(await keysOf(() => say("sawyer", thread.id))).toEqual(["sk-team"]);
    // The choice is the person's, for every new thread of theirs, a private one too.
    const own = await newThread(bb, "sawyer", { model: MODEL });
    expect(await keysOf(() => say("sawyer", own.id))).toEqual(["sk-team"]);
    await choose("sawyer", { account: null });
    const after = await newThread(bb, "sawyer", { model: MODEL });
    expect(await keysOf(() => say("sawyer", after.id))).toEqual(["sk-a"]);
  });

  it("falls back to the default when the chosen account is signed out", async () => {
    const thread = await newThread(bb, "sawyer", { model: MODEL });
    const work = (
      await accounts("sawyer", `threadId=${thread.id}`)
    ).accounts.find((account) => account.label === "Work")!;
    await choose("sawyer", {
      threadId: thread.id,
      account: { scope: "personal", accountId: work.accountId },
    });
    expect(await keysOf(() => say("sawyer", thread.id))).toEqual(["sk-b"]);
    const renamed = await bb.api<{ signIn: SignIn }>(
      "sawyer",
      "PATCH",
      "/api/v1/model-access/sign-ins/account",
      {
        scope: "personal",
        accountId: work.accountId,
        label: "Work Max",
        default: true,
      },
    );
    expect(renamed.signIn).toMatchObject({ label: "Work Max", default: true });
    await bb.api(
      "sawyer",
      "DELETE",
      `/api/v1/model-access/sign-ins?scope=personal&provider=standin&accountId=${encodeURIComponent(work.accountId)}`,
    );
    expect(await keysOf(() => say("sawyer", thread.id, "still?"))).toEqual([
      "sk-a",
    ]);
  });

  it("runs a sub-thread on its parent's choice, as the parent has it now", async () => {
    const work = await keyed("sawyer", {
      scope: "personal",
      provider: "standin",
      key: "sk-w",
      label: "Work",
    });
    // The parent runs on the echo model, which starts the sub-thread; the sub-thread on Stand-in.
    const parent = { id: echoParent };
    await choose("sawyer", {
      threadId: parent.id,
      account: { scope: "personal", accountId: work.accountId },
    });
    one.seen.keys.length = 0;
    const { call } = await callTool(bb, parent.id, "subthread", {
      action: "start",
      title: "Child",
      task: "say hello",
    });
    const childId = (call.output as string).match(/sub-thread (\S+),/)![1]!;
    const child = await bb.follow("sawyer", childId, settled);
    expect(child.messages.at(-1)!.status).not.toBe("error");
    expect(one.seen.keys).toEqual(["sk-w"]);
    expect(await accounts("sawyer", `threadId=${childId}`)).toMatchObject({
      via: "parent",
      inUse: { accountId: work.accountId },
    });
  });
});

describe("keeping a credential", () => {
  it("opens only for the holder it was sealed for, under the same secret", async () => {
    const credential = { type: "api_key", key: "sk-secret-value" };
    const sealed = await seal(
      "deployment-secret",
      "personal:sawyer",
      credential,
    );
    expect(sealed).not.toContain("sk-secret-value");
    expect(
      await seal("deployment-secret", "personal:sawyer", credential),
    ).not.toBe(sealed);
    expect(await open("deployment-secret", "personal:sawyer", sealed)).toEqual(
      credential,
    );
    await expect(
      open("deployment-secret", "personal:maya", sealed),
    ).rejects.toThrow();
    await expect(
      open("another-secret", "personal:sawyer", sealed),
    ).rejects.toThrow();
    const changed = `${sealed.slice(0, -4)}${sealed.at(-4) === "A" ? "B" : "A"}${sealed.slice(-3)}`;
    await expect(
      open("deployment-secret", "personal:sawyer", changed),
    ).rejects.toThrow();
    await expect(seal("", "personal:sawyer", credential)).rejects.toThrow();
  });
});

describe("when a limit is over", () => {
  it("reads the time a provider gave, and nothing where it gave none", () => {
    const at = 1_800_000_000_000;
    expect(resetAtOf("429 rate limit exceeded, try again in 30s", at)).toBe(
      at + 30_000,
    );
    expect(
      resetAtOf(
        '429 {"error":{"message":"Rate limit","retry_after_seconds":12}}',
        at,
      ),
    ).toBe(at + 12_000);
    expect(
      resetAtOf('429 usage limit reached {"resets_at":1800000600}', at),
    ).toBe(1_800_000_600_000);
    expect(resetAtOf("429 Too Many Requests", at)).toBeUndefined();
    expect(
      resetAtOf("500 the server fell over, retry in 5s", at),
    ).toBeUndefined();
  });
});

describe("the deployment's own key", () => {
  // Nothing is asked of OpenRouter here: only which key a request would be made with.
  const deployment = createDeploymentModels({
    openrouterApiKey: "sk-or-deployment",
  });

  it("is what a thread runs on when nobody is signed in, as before there were sign-ins", async () => {
    expect(deployment.options[0]!.source).toBe("deployment");
    expect(deployment.defaultModel.startsWith("openrouter/")).toBe(true);
    const alone = threadModels(deployment, () => null);
    expect((await alone.models.getAuth("openrouter"))?.auth.apiKey).toBe(
      "sk-or-deployment",
    );
    const asked = threadModels(deployment, () => ({
      providers: () => [],
      resolve: async () => ({
        missing: "Not signed in to OpenRouter: nobody is.",
      }),
    }));
    expect((await asked.models.getAuth("openrouter"))?.auth.apiKey).toBe(
      "sk-or-deployment",
    );
  });

  it("gives way to a sign-in to the same provider", async () => {
    const signedIn = threadModels(deployment, () => ({
      providers: () => [],
      resolve: async () => ({
        credential: { type: "api_key", key: "sk-or-my-own" },
        missing: "",
      }),
    }));
    expect((await signedIn.models.getAuth("openrouter"))?.auth.apiKey).toBe(
      "sk-or-my-own",
    );
  });
});
