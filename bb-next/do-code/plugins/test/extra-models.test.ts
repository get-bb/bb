import type { ModelOption, ThreadState } from "@do-code/protocol";
import type { Api, Model } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { SignIn } from "../model-access/contract.ts";
import { isExtraModel, parseExtraModels } from "../model-access/extra-models.ts";
import { modelProviders } from "../model-access/providers.ts";
import { createModelAccessPlugin } from "../model-access/server.ts";
import { type Bb, deployment } from "./helpers.ts";

/** A model no provider's list has, as a deployment's settings would name it. */
const ADDED = "claude-new-1";

const anthropic = (extra: readonly string[]) =>
  modelProviders(extra).find((provider) => provider.id === "anthropic")!;

const found = (extra: readonly string[], id = ADDED) =>
  anthropic(extra)
    .getModels()
    .find((model) => model.id === id);

describe("the models a deployment's settings add", () => {
  it("are read as a provider, a model, and what is written after it", () => {
    expect(
      parseExtraModels([
        `anthropic/${ADDED}`,
        ` anthropic/${ADDED}[1m] `,
        `anthropic/${ADDED}[1m]=claude-opus-5-5`,
        `anthropic/${ADDED}=claude-opus-5-5`,
        "openrouter/acme/new-2",
        // Neither is a provider and a model.
        "claude-new-1",
        "anthropic/",
      ]),
    ).toEqual([
      { provider: "anthropic", id: ADDED, longContext: false, like: undefined },
      { provider: "anthropic", id: ADDED, longContext: true, like: undefined },
      { provider: "anthropic", id: ADDED, longContext: true, like: "claude-opus-5-5" },
      { provider: "anthropic", id: ADDED, longContext: false, like: "claude-opus-5-5" },
      { provider: "openrouter", id: "acme/new-2", longContext: false, like: undefined },
    ]);
  });

  it("join their provider's list, treated as the provider's usual model", () => {
    const before = anthropic([]).getModels();
    expect(before.some((model) => model.id === ADDED)).toBe(false);

    const model = found([`anthropic/${ADDED}`])!;
    const sonnet = before.find((other) => other.id === "claude-sonnet-5-5")!;
    expect(model).toEqual({ ...sonnet, id: ADDED, name: ADDED });
    expect(isExtraModel(model)).toBe(true);
    expect(isExtraModel(sonnet)).toBe(false);
    // The provider's own are all still there, and no other provider gained anything.
    expect(anthropic([`anthropic/${ADDED}`]).getModels()).toHaveLength(before.length + 1);
    const others = (extra: string[]) =>
      modelProviders(extra)
        .filter((provider) => provider.id !== "anthropic")
        .map((provider) => provider.getModels().length);
    expect(others([`anthropic/${ADDED}`])).toEqual(others([]));
  });

  it("are treated as the model they name, without the models that may answer for it", () => {
    const fable = anthropic([])
      .getModels()
      .find((other) => other.id === "claude-fable-5")! as Model<"anthropic-messages">;
    expect(fable.compat?.allowedFallbackModels).not.toBeUndefined();

    const model = found([`anthropic/${ADDED}=claude-fable-5`])! as Model<"anthropic-messages">;
    expect(model.cost).toEqual(fable.cost);
    expect(model.thinkingLevelMap).toEqual(fable.thinkingLevelMap);
    const { allowedFallbackModels: _, ...compat } = fable.compat!;
    expect(model.compat).toEqual(compat);
  });

  it("hold a million tokens when asked to, whatever the model they are treated as holds", () => {
    const haiku = anthropic([])
      .getModels()
      .find((other) => other.id === "claude-haiku-4-5")!;
    expect(haiku.contextWindow).toBe(200_000);
    expect(found([`anthropic/${ADDED}=claude-haiku-4-5`])!.contextWindow).toBe(200_000);
    expect(found([`anthropic/${ADDED}[1m]=claude-haiku-4-5`])!.contextWindow).toBe(1_000_000);
  });

  it("are passed over where they cannot be placed", () => {
    // No such provider, no such model to be treated as, and a model the provider has.
    expect(modelProviders([`nobody/${ADDED}`]).flatMap((p) => p.getModels())).toHaveLength(
      modelProviders().flatMap((p) => p.getModels()).length,
    );
    expect(found([`anthropic/${ADDED}=claude-nothing`])).toBeUndefined();
    const sonnet = found(
      ["anthropic/claude-sonnet-5-5[1m]=claude-haiku-4-5"],
      "claude-sonnet-5-5",
    )!;
    expect(isExtraModel(sonnet)).toBe(false);
    expect(sonnet.name).toBe("Claude Sonnet 5.5");
  });
});

type Asked = { url: string; headers: Headers; body: { model: string } };

/** Stands in for Anthropic: notes a request, and turns it down once it has been read. */
const turningDown =
  (requests: Asked[]): typeof fetch =>
  async (input, init) => {
    requests.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as { model: string },
    });
    return Response.json(
      { type: "error", error: { type: "invalid_request_error", message: "Turned down." } },
      { status: 400 },
    );
  };

/** What a call to one of Anthropic's models sends, read from the request it would make. */
async function sent(extra: string, key: string) {
  const models = createModels({
    authContext: { env: async () => undefined, fileExists: async () => false },
  });
  for (const provider of modelProviders([extra])) models.setProvider(provider);
  const model = models.getModel("anthropic", ADDED)!;
  const requests: Asked[] = [];
  const message = await models.complete(
    model as Model<Api>,
    { messages: [{ role: "user", content: "Hello", timestamp: 0 }] },
    { apiKey: key, maxRetries: 0, fetch: turningDown(requests) },
  );
  expect(message.stopReason).toBe("error");
  expect(requests).toHaveLength(1);
  return requests[0]!;
}

describe("a call to a model that was added", () => {
  it("asks for the model by the name it was given", async () => {
    const request = await sent(`anthropic/${ADDED}`, "sk-ant-api-test");
    expect(request.url).toContain("https://api.anthropic.com/v1/messages");
    expect(request.body.model).toBe(ADDED);
    expect(request.headers.get("anthropic-beta") ?? "").not.toContain("context-1m");
  });

  it("asks for the long context beside whatever else the request asks for", async () => {
    const request = await sent(`anthropic/${ADDED}[1m]`, "sk-ant-api-test");
    expect(request.body.model).toBe(ADDED);
    const features = request.headers.get("anthropic-beta")!.split(",");
    expect(features).toContain("context-1m-2025-08-07");
    // What a call to the model it is treated as names is all still named.
    const plain = await sent(`anthropic/${ADDED}`, "sk-ant-api-test");
    const usual = (plain.headers.get("anthropic-beta") ?? "").split(",").filter(Boolean);
    expect(features).toEqual([...usual, "context-1m-2025-08-07"]);
  });

  it("asks for it on a subscription too, where a request says it is Claude Code's", async () => {
    const request = await sent(`anthropic/${ADDED}[1m]`, "sk-ant-oat01-test");
    const features = request.headers.get("anthropic-beta")!.split(",");
    expect(features).toEqual(
      expect.arrayContaining(["claude-code-20250219", "oauth-2025-04-20", "context-1m-2025-08-07"]),
    );
    expect(request.headers.get("authorization")).toBe("Bearer sk-ant-oat01-test");
  });
});

/**
 * A whole deployment whose settings add a model to Anthropic's list, for one of its two
 * people. Each signs in with a key of their own. Nothing is asked of Anthropic: the one
 * request a thread makes is answered here.
 */
describe("a deployment with a model added", () => {
  const ID = `anthropic/${ADDED}`;
  let bb: Bb;
  let team: string;
  let alone: string;

  const offered = async (user: string, workspaceId?: string) =>
    (
      await bb.api<{ models: ModelOption[] }>(
        user,
        "GET",
        workspaceId === undefined ? "/api/v1/models" : `/api/v1/models?workspaceId=${workspaceId}`,
      )
    ).models;
  const signIns = async (user: string) =>
    (
      await bb.api<{ signIns: SignIn[] }>(
        user,
        "GET",
        "/api/v1/model-access/sign-ins?scope=personal",
      )
    ).signIns;

  beforeAll(async () => {
    bb = await deployment(
      {
        DOCODE_EXTRA_MODELS: `${ID}[1m]`,
        DOCODE_EXTRA_MODELS_FOR: "Sawyer@example.com, nobody@example.com",
        // No titles from a model: the request looked at here is the one the message made.
        DOCODE_TITLE_MODEL: "off",
      },
      // The plugin as a deployment has it: its providers are pi's, with what the settings add.
      [createModelAccessPlugin()],
    );
    await bb.person("maya");
    for (const user of ["sawyer", "maya"]) {
      await bb.api(user, "PUT", "/api/v1/model-access/sign-ins/key", {
        scope: "personal",
        provider: "anthropic",
        key: `sk-ant-api-${user}`,
      });
    }
    const workspace = async (name: string) =>
      (await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", { name })).id;
    alone = await workspace("Alone");
    team = await workspace("Team");
    const invited = await bb.api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${team}/invitations`,
      { who: ["maya@example.com"] },
    );
    const key = invited.invitations[0]!.link.split("/").at(-1)!;
    await bb.api("maya", "POST", `/api/v1/workspaces/invitation/${key}/accept`);
  });
  afterAll(() => bb.close());
  afterEach(() => vi.unstubAllGlobals());

  it("is offered to the person it is for, as the model its entry describes", async () => {
    const mine = await offered("sawyer");
    const added = mine.find((option) => option.id === ID)!;
    const sonnet = mine.find((option) => option.id === "anthropic/claude-sonnet-5-5")!;
    expect(added).toEqual({ ...sonnet, id: ID, name: ADDED, contextWindow: 1_000_000 });
    expect(added.source).toBe("personal");
    // Their sign-in counts it among its models.
    const theirs = (await offered("maya")).filter((option) => option.source === "personal");
    expect((await signIns("sawyer"))[0]!.models).toBe(theirs.length + 1);
  });

  it("is not offered to anyone else, who cannot start a thread on it either", async () => {
    const theirs = await offered("maya");
    expect(theirs.some((option) => option.id === "anthropic/claude-sonnet-5-5")).toBe(true);
    expect(theirs.some((option) => option.id === ID)).toBe(false);
    expect((await signIns("maya"))[0]!.models).toBe(
      theirs.filter((option) => option.source === "personal").length,
    );
    const refused = await bb.request("maya", "POST", "/api/v1/threads", { model: ID });
    expect(refused.status).toBe(400);
  });

  it("is offered in a team of the people it is for alone", async () => {
    // A team of one such person has it. With someone else in the team, nobody there does:
    // a thread on it would be read by all of them.
    expect((await offered("sawyer", alone)).some((option) => option.id === ID)).toBe(true);
    expect((await offered("sawyer", team)).some((option) => option.id === ID)).toBe(false);
    expect((await offered("maya", team)).some((option) => option.id === ID)).toBe(false);
    const refused = await bb.request("sawyer", "POST", "/api/v1/threads", {
      workspaceId: team,
      model: ID,
    });
    expect(refused.status).toBe(400);
  });

  it("counts an address only where it is known to be its account's own", async () => {
    // Where anyone can sign up, an address nobody verified could be anybody's.
    const open = await deployment(
      {
        DOCODE_SIGNUP: "open",
        DOCODE_EXTRA_MODELS: ID,
        DOCODE_EXTRA_MODELS_FOR: "sawyer@example.com",
      },
      [createModelAccessPlugin()],
    );
    try {
      await open.api("sawyer", "PUT", "/api/v1/model-access/sign-ins/key", {
        scope: "personal",
        provider: "anthropic",
        key: "sk-ant-api-sawyer",
      });
      const has = async () =>
        (await open.api<{ models: ModelOption[] }>("sawyer", "GET", "/api/v1/models")).models.some(
          (option) => option.id === ID,
        );
      expect(await has()).toBe(true);
      await open.platform.db.run("UPDATE user SET emailVerified = 0 WHERE id = ?", "sawyer");
      expect(await has()).toBe(false);
    } finally {
      await open.close();
    }
  });

  it("is for everyone where the deployment names `*`, once their address is their own", async () => {
    const everyone = await deployment(
      { DOCODE_SIGNUP: "open", DOCODE_EXTRA_MODELS: ID, DOCODE_EXTRA_MODELS_FOR: "*" },
      [createModelAccessPlugin()],
    );
    try {
      await everyone.person("maya");
      const has = async (user: string) => {
        await everyone.api(user, "PUT", "/api/v1/model-access/sign-ins/key", {
          scope: "personal",
          provider: "anthropic",
          key: `sk-ant-api-${user}`,
        });
        return (
          await everyone.api<{ models: ModelOption[] }>(user, "GET", "/api/v1/models")
        ).models.some((option) => option.id === ID);
      };
      expect(await has("sawyer")).toBe(true);
      expect(await has("maya")).toBe(true);
      await everyone.platform.db.run("UPDATE user SET emailVerified = 0 WHERE id = ?", "maya");
      expect(await has("maya")).toBe(false);
    } finally {
      await everyone.close();
    }
  });

  it("is for nobody where the deployment names nobody", async () => {
    const unnamed = await deployment({ DOCODE_EXTRA_MODELS: ID }, [createModelAccessPlugin()]);
    try {
      await unnamed.api("sawyer", "PUT", "/api/v1/model-access/sign-ins/key", {
        scope: "personal",
        provider: "anthropic",
        key: "sk-ant-api-sawyer",
      });
      const { models } = await unnamed.api<{ models: ModelOption[] }>(
        "sawyer",
        "GET",
        "/api/v1/models",
      );
      expect(models.some((option) => option.id === "anthropic/claude-sonnet-5-5")).toBe(true);
      expect(models.some((option) => option.id === ID)).toBe(false);
    } finally {
      await unnamed.close();
    }
  });

  it("runs a thread: the request names the model, asks for its long context, and is made with its owner's key", async () => {
    const requests: Asked[] = [];
    const real = globalThis.fetch;
    const anthropics = turningDown(requests);
    vi.stubGlobal("fetch", ((input, init) =>
      String(input instanceof Request ? input.url : input).startsWith("https://api.anthropic.com/")
        ? anthropics(input, init)
        : real(input, init)) as typeof fetch);

    const thread = await bb.api<{ id: string; model: string }>(
      "sawyer",
      "POST",
      "/api/v1/threads",
      {
        model: ID,
      },
    );
    expect(thread.model).toBe(ID);
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "hello",
      requestId: "extra-model-1",
    });
    const ended = await bb.follow(
      "sawyer",
      thread.id,
      (state: ThreadState) => !state.busy && state.status !== "working" && requests.length > 0,
    );
    const request = requests[0]!;
    expect(request.url).toContain("https://api.anthropic.com/v1/messages");
    expect(request.body.model).toBe(ADDED);
    expect(request.headers.get("anthropic-beta")!.split(",")).toContain("context-1m-2025-08-07");
    expect(request.headers.get("x-api-key")).toBe("sk-ant-api-sawyer");
    // A thread asks for the hour-long cache, not the five minutes a request has by default.
    const ttls = JSON.stringify(request.body).match(/"cache_control":\{[^}]*\}/g) ?? [];
    expect(ttls.length).toBeGreaterThan(0);
    for (const one of ttls) expect(one).toContain('"ttl":"1h"');
    // What Anthropic answered is what the thread says went wrong.
    expect(JSON.stringify(ended)).toContain("Turned down.");
  });
});
