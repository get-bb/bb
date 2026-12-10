import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hosts } from "@bb/db";
import {
  startModelStandIn,
  type ModelStandIn,
} from "../helpers/model-stand-in.js";
import {
  installBbHarnessPlugin,
  setToolMode,
  turnOnBbHarness,
} from "../helpers/bb-harness.js";
import {
  api,
  completedTurns,
  createServerPlacedThread,
  getThread,
  send,
  storedRows,
  timelineText,
  waitFor,
  waitForStatus,
  waitForTimeline,
} from "../helpers/server-placed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const PLUGIN_ID = "bb--harness";
const PROVIDER_ID = "bb-harness";
const LARGE = "stand-in/standin-large";
const SMALL = "stand-in/standin-small";
const DEVICE = "stand-in-device/standin-device-1";
const WHERE = "Settings, Plugins, bb harness";
const SLOW = 20_000;

interface Step {
  id: string;
  rev: number;
  provider: string;
  status: "waiting" | "done" | "failed" | "cancelled";
  prompt: { id: string; type: string; message: string } | null;
  authUrl: { url: string; instructions?: string } | null;
  deviceCode: { userCode: string; verificationUri: string } | null;
  error: string | null;
}

interface ListedProvider {
  id: string;
  name: string;
  featured: boolean;
  methods: { kind: string; label: string; subscription: boolean }[];
  signIn: {
    kind: string;
    subscription: boolean;
    at: number;
    expiresAt?: number;
    models: number;
  } | null;
}

interface OfferedModel {
  model: string;
  displayName: string;
  description: string;
  isDefault: boolean;
  defaultReasoningEffort: string;
  supportedReasoningEfforts: { reasoningEffort: string }[];
}

interface RpcAnswer<T> {
  status: number;
  text: string;
  body: { ok: boolean; result?: T; error?: { code: string; message: string } };
}

function seam(): { crashOnClose?: boolean } {
  const holder = globalThis as Record<string, unknown>;
  holder.__bbHarnessTestSeam ??= {};
  return holder.__bbHarnessTestSeam as { crashOnClose?: boolean };
}

function filesUnder(directory: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      found.push(...filesUnder(path));
    } else {
      found.push(path);
    }
  }
  return found;
}

describe("bb harness: signing in to model providers", () => {
  let harness: TestAppHarness;
  let standIn: ModelStandIn;
  let answers: string[];
  let logLines: string[];

  async function install(): Promise<void> {
    turnOnBbHarness(harness);
    const entry = await installBbHarnessPlugin(harness);
    expect(entry.statusDetail ?? entry.status).toBe("running");
    await setToolMode(harness, "direct");
  }

  beforeEach(async () => {
    answers = [];
    logLines = [];
    delete (globalThis as Record<string, unknown>).__bbHarnessTestSeam;
    delete process.env.BB_HARNESS_ECHO;
    standIn = await startModelStandIn();
    process.env.BB_HARNESS_STAND_IN = standIn.url;
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      logSink: (line) => logLines.push(line),
    });
    await install();
  }, 60_000);

  afterEach(async () => {
    delete (globalThis as Record<string, unknown>).__bbHarnessTestSeam;
    delete process.env.BB_HARNESS_STAND_IN;
    delete process.env.BB_HARNESS_ECHO;
    await harness.cleanup();
    await standIn.close();
  });

  async function call<T>(
    method: string,
    input: unknown,
  ): Promise<RpcAnswer<T>> {
    const response = await harness.app.request(
      `/api/v1/plugins/${PLUGIN_ID}/rpc/${method}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    const text = await response.text();
    answers.push(text);
    return {
      status: response.status,
      text,
      body: JSON.parse(text) as RpcAnswer<T>["body"],
    };
  }

  async function rpc<T>(method: string, input: unknown): Promise<T> {
    const answer = await call<T>(method, input);
    if (!answer.body.ok) {
      throw new Error(`${method} -> ${answer.status}: ${answer.text}`);
    }
    return answer.body.result as T;
  }

  async function listed(): Promise<ListedProvider[]> {
    return (await rpc<{ providers: ListedProvider[] }>("signIns.list", null))
      .providers;
  }

  async function listedOne(id: string): Promise<ListedProvider> {
    const found = (await listed()).find((provider) => provider.id === id);
    if (found === undefined) {
      throw new Error(`${id} is not offered`);
    }
    return found;
  }

  async function offeredModels(): Promise<OfferedModel[]> {
    const response = await harness.app.request(
      `/api/v1/system/execution-options?providerId=${PROVIDER_ID}`,
    );
    const text = await response.text();
    answers.push(text);
    return (JSON.parse(text) as { models: OfferedModel[] }).models;
  }

  async function signInByKey(key: string): Promise<void> {
    standIn.validKeys.add(key);
    await rpc("signIns.setKey", { provider: "stand-in", key });
  }

  async function signInByCode(): Promise<void> {
    const started = await rpc<Step>("signIns.start", {
      provider: "stand-in",
      kind: "subscription",
    });
    if (started.prompt === null) {
      throw new Error(`no question was asked: ${JSON.stringify(started)}`);
    }
    const ended = await rpc<Step>("signIns.answer", {
      id: started.id,
      promptId: started.prompt.id,
      value: standIn.issueCode(),
    });
    expect(ended.status).toBe("done");
  }

  function thread(prompt: string, model: string | undefined, extra = {}) {
    return createServerPlacedThread(harness, PROVIDER_ID, prompt, {
      title: "Stand-in requests are turns only",
      ...(model === undefined ? {} : { model }),
      ...extra,
    });
  }

  async function settled(threadId: string): Promise<void> {
    await waitFor(
      `thread ${threadId} to settle`,
      async () => {
        const current = await getThread(harness, threadId);
        return current.status !== "active" && current.status !== "starting"
          ? current
          : null;
      },
      SLOW,
    );
  }

  async function restart(kind: "a clean stop" | "a crash"): Promise<void> {
    seam().crashOnClose = kind === "a crash";
    await harness.shutdown();
    seam().crashOnClose = false;
    const first = harness;
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      restartOn: { dataDir: first.config.dataDir, db: first.db },
      logSink: (line) => logLines.push(line),
    });
    await harness.pluginService.reload();
  }

  it("D1: an API key is kept, the provider shows as signed in, and a turn runs on it", async () => {
    expect((await listedOne("stand-in")).signIn).toBeNull();
    const key = "standin-key-0123456789abcdef";
    standIn.validKeys.add(key);
    const saved = await call<ListedProvider>("signIns.setKey", {
      provider: "stand-in",
      key,
    });
    expect(saved.body.ok).toBe(true);
    expect(saved.text).not.toContain(key);
    expect(saved.body.result?.signIn).toMatchObject({
      kind: "key",
      subscription: false,
      models: 2,
    });

    const created = await thread("hello with a key", LARGE);
    await waitForTimeline(harness, created.id, "hello with a key", SLOW);
    await waitForStatus(harness, created.id, "idle", SLOW);
    expect(completedTurns(harness, created.id)).toEqual(["completed"]);
    expect(await timelineText(harness, created.id)).toContain(
      "stand-in (standin-large): hello with a key",
    );
    expect(standIn.requests.at(-1)?.auth).toBe(key);
  }, 60_000);

  it("D1: a subscription sign-in by a pasted code works with the browser on another machine, and a turn runs on its token", async () => {
    const started = await rpc<Step>("signIns.start", {
      provider: "stand-in",
      kind: "subscription",
    });
    expect(started.status).toBe("waiting");
    expect(started.authUrl?.url).toContain(`${standIn.url}/oauth/authorize`);
    expect(started.authUrl?.url).not.toContain("localhost");
    expect(started.authUrl?.instructions).toBe(
      "Open the link and sign in, then copy the code Stand-in shows and paste it below.",
    );
    expect(started.prompt).toMatchObject({ type: "manual_code" });

    const pageText = await fetch(started.authUrl?.url ?? "").then((response) =>
      response.text(),
    );
    const code = /standin-code-[0-9a-f-]+/u.exec(pageText)?.[0] ?? "";
    expect(code).not.toBe("");
    const ended = await rpc<Step>("signIns.answer", {
      id: started.id,
      promptId: started.prompt?.id,
      value: `  ${code}  `,
    });
    expect(ended).toMatchObject({ status: "done", prompt: null, error: null });

    const provider = await listedOne("stand-in");
    expect(provider.signIn).toMatchObject({
      kind: "subscription",
      subscription: true,
      models: 2,
    });
    expect(provider.signIn?.expiresAt).toBeGreaterThan(Date.now());

    const created = await thread("hello with a subscription", SMALL);
    await waitForStatus(harness, created.id, "idle", SLOW);
    expect(await timelineText(harness, created.id)).toContain(
      "stand-in (standin-small): hello with a subscription",
    );
    expect(standIn.requests.at(-1)?.auth).toMatch(/^standin-access-/u);
  }, 60_000);

  it("D1: a subscription sign-in by a device code finishes when the person approves it", async () => {
    const started = await rpc<Step>("signIns.start", {
      provider: "stand-in-device",
      kind: "subscription",
    });
    expect(started.status).toBe("waiting");
    expect(started.prompt).toBeNull();
    expect(started.deviceCode?.userCode).toMatch(/^[0-9A-F]{8}$/u);
    expect(started.deviceCode?.verificationUri).toContain(standIn.url);

    const waiting = await rpc<Step>("signIns.step", {
      id: started.id,
      rev: started.rev,
      waitMs: 400,
    });
    expect(waiting.status).toBe("waiting");

    standIn.approveDevice(started.deviceCode?.userCode ?? "");
    const ended = await waitFor(
      "the device sign-in to finish",
      async () => {
        const step = await rpc<Step>("signIns.step", {
          id: started.id,
          rev: waiting.rev,
          waitMs: 2_000,
        });
        return step.status === "waiting" ? null : step;
      },
      SLOW,
    );
    expect(ended.status).toBe("done");
    expect((await listedOne("stand-in-device")).signIn?.kind).toBe(
      "subscription",
    );

    const created = await thread("hello from a device", DEVICE);
    await waitForStatus(harness, created.id, "idle", SLOW);
    expect(await timelineText(harness, created.id)).toContain(
      "stand-in (standin-device-1): hello from a device",
    );
  }, 60_000);

  it("D1: a wrong code, and a cancelled sign-in, keep nothing and say why", async () => {
    const started = await rpc<Step>("signIns.start", {
      provider: "stand-in",
      kind: "subscription",
    });
    const refused = await rpc<Step>("signIns.answer", {
      id: started.id,
      promptId: started.prompt?.id,
      value: "not-a-code",
    });
    expect(refused.status).toBe("failed");
    expect(refused.error).toContain(
      "The code was refused (400: invalid_grant)",
    );
    expect((await listedOne("stand-in")).signIn).toBeNull();

    const again = await rpc<Step>("signIns.start", {
      provider: "stand-in",
      kind: "subscription",
    });
    const stale = await call<Step>("signIns.answer", {
      id: again.id,
      promptId: "nothing",
      value: "x",
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error?.code).toBe("conflict");
    const cancelled = await rpc<Step>("signIns.cancel", { id: again.id });
    expect(cancelled.status).toBe("cancelled");
    expect((await listedOne("stand-in")).signIn).toBeNull();

    const unknown = await call<Step>("signIns.start", {
      provider: "nobody",
      kind: "key",
    });
    expect(unknown.status).toBe(404);
    const wrongWay = await call<Step>("signIns.start", {
      provider: "stand-in-device",
      kind: "key",
    });
    expect(wrongWay.status).toBe(422);
  }, 60_000);

  it("D1: a token about to run out is exchanged once though two turns ask at the same time, and the new one is kept", async () => {
    standIn.tokenLifetimeSeconds = 1;
    await signInByCode();
    standIn.tokenLifetimeSeconds = 3_600;
    standIn.refreshDelayMs = 400;
    const first = standIn.requests.length;

    const [one, two] = await Promise.all([
      thread("first of two", LARGE),
      thread("second of two", SMALL),
    ]);
    await waitForStatus(harness, one.id, "idle", SLOW);
    await waitForStatus(harness, two.id, "idle", SLOW);
    expect(completedTurns(harness, one.id)).toEqual(["completed"]);
    expect(completedTurns(harness, two.id)).toEqual(["completed"]);
    expect(standIn.refreshes).toBe(1);
    const used = new Set(
      standIn.requests.slice(first).map((request) => request.auth),
    );
    expect(used.size).toBe(1);

    await restart("a clean stop");
    await send(harness, one.id, "after the restart");
    await waitForTimeline(harness, one.id, "after the restart", SLOW);
    await waitForStatus(harness, one.id, "idle", SLOW);
    expect(completedTurns(harness, one.id)).toEqual(["completed", "completed"]);
    expect(standIn.refreshes).toBe(1);
    expect(standIn.requests.at(-1)?.auth).toBe([...used][0]);
    expect((await listedOne("stand-in")).signIn?.expiresAt).toBeGreaterThan(
      Date.now() + 3_000_000,
    );
  }, 90_000);

  it("D1: a turn with no sign-in ends saying where to sign in, and the next message works once signed in", async () => {
    const created = await thread("anyone there", LARGE);
    await settled(created.id);
    expect(completedTurns(harness, created.id)).toEqual(["failed"]);
    expect(await timelineText(harness, created.id)).toContain(
      `Not signed in to Stand-in. Sign in under ${WHERE}, then send the message again.`,
    );
    expect(standIn.requests).toHaveLength(0);

    await signInByKey("standin-key-late");
    await send(harness, created.id, "now it works");
    await waitForTimeline(harness, created.id, "now it works", SLOW);
    await waitForStatus(harness, created.id, "idle", SLOW);
    expect(completedTurns(harness, created.id)).toEqual([
      "failed",
      "completed",
    ]);
  }, 60_000);

  it("D1: a sign-in that ran out and cannot be renewed ends the turn saying so, and signing in again makes the next message work", async () => {
    standIn.tokenLifetimeSeconds = 1;
    await signInByCode();
    standIn.revokeRefresh();
    const created = await thread("is the sign-in still good", LARGE);
    await settled(created.id);
    expect(completedTurns(harness, created.id)).toEqual(["failed"]);
    const timeline = await timelineText(harness, created.id);
    expect(timeline).toContain(
      "The sign-in to Stand-in has run out and could not be renewed (The token exchange was refused (400: invalid_grant)).",
    );
    expect(timeline).toContain(`Sign in to Stand-in again under ${WHERE}`);
    const ranOut = async () =>
      ((await listedOne("stand-in")) as { accounts?: { ranOut?: boolean }[] })
        .accounts?.[0]?.ranOut;
    expect(await ranOut()).toBe(true);

    await signInByKey("standin-key-again");
    expect(await ranOut()).toBeUndefined();
    await send(harness, created.id, "and now");
    await waitForStatus(harness, created.id, "idle", SLOW);
    expect(completedTurns(harness, created.id)).toEqual([
      "failed",
      "completed",
    ]);
  }, 60_000);

  it("D1: a provider that refuses the request ends the turn with its words and what to do", async () => {
    await rpc("signIns.setKey", {
      provider: "stand-in",
      key: "standin-key-the-provider-does-not-know",
    });
    const created = await thread("will this be let in", LARGE);
    await settled(created.id);
    expect(completedTurns(harness, created.id)).toEqual(["failed"]);
    const timeline = await timelineText(harness, created.id);
    expect(timeline).toContain("Stand-in refused the request:");
    expect(timeline).toContain("invalid x-api-key");
    expect(timeline).toContain(
      `sign in to Stand-in again under ${WHERE}, then send the message again.`,
    );
    expect(timeline).not.toContain("standin-key-the-provider-does-not-know");
  }, 60_000);

  it("D1: signing out removes the credential and takes effect on the next message, with no restart", async () => {
    await signInByKey("standin-key-to-remove");
    const created = await thread("before signing out", LARGE);
    await waitForStatus(harness, created.id, "idle", SLOW);
    const before = standIn.requests.length;

    const out = await rpc<ListedProvider>("signIns.signOut", {
      provider: "stand-in",
    });
    expect(out.signIn).toBeNull();
    expect(
      readFileSync(
        join(
          harness.config.dataDir,
          "plugins",
          PLUGIN_ID,
          "files",
          "sign-ins.json",
        ),
        "utf8",
      ),
    ).not.toContain('"stand-in"');
    expect(await offeredModels()).toEqual([]);

    await send(harness, created.id, "after signing out");
    await settled(created.id);
    expect(completedTurns(harness, created.id)).toEqual([
      "completed",
      "failed",
    ]);
    expect(await timelineText(harness, created.id)).toContain(
      "Not signed in to Stand-in.",
    );
    expect(standIn.requests).toHaveLength(before);
    const asked = storedRows(harness, created.id)
      .filter((row) => row.type === "client/turn/requested")
      .map((row) => (row.data.execution as { model?: string }).model);
    expect(asked).toEqual([LARGE, LARGE]);
  }, 60_000);

  it.each(["a clean stop", "a crash"] as const)(
    "D1: a turn in flight across %s finds its credential again and finishes",
    async (kind) => {
      standIn.tokenLifetimeSeconds = 1;
      await signInByCode();
      standIn.tokenLifetimeSeconds = 3_600;
      const created = await thread(
        "/slow 250 one two three four five six seven eight nine ten eleven twelve",
        LARGE,
      );
      await waitFor(
        "the answer to start streaming",
        async () =>
          storedRows(harness, created.id).some(
            (row) =>
              row.type === "item/agentMessage/delta" &&
              String(row.data.delta).includes("two"),
          ),
        SLOW,
      );
      expect((await getThread(harness, created.id)).status).toBe("active");

      await restart(kind);
      await waitForStatus(harness, created.id, "idle", 40_000);
      expect(completedTurns(harness, created.id)).toEqual(["completed"]);
      expect(await timelineText(harness, created.id)).toContain(
        "eleven twelve",
      );
      expect(standIn.refreshes).toBe(1);
      expect((await listedOne("stand-in")).signIn?.kind).toBe("subscription");
    },
    90_000,
  );

  it("D1: no credential is in the database, a stored event, an API answer, the plugin's files or a log line", async () => {
    const key = "standin-key-that-must-stay-secret-7f3a9c";
    await signInByKey(key);
    const keyed = await thread("with the key", LARGE);
    await waitForStatus(harness, keyed.id, "idle", SLOW);

    standIn.tokenLifetimeSeconds = 1;
    await signInByCode();
    standIn.tokenLifetimeSeconds = 3_600;
    const tokened = await thread(
      '/tool wait {"seconds":0}\nwith the token after a refresh',
      SMALL,
    );
    await waitForStatus(harness, tokened.id, "idle", SLOW);
    expect(standIn.refreshes).toBe(1);

    standIn.revokeAccess();
    await send(harness, tokened.id, "refused now");
    await settled(tokened.id);
    expect(completedTurns(harness, tokened.id).at(-1)).toBe("failed");

    const secondKey = "standin-key-of-a-second-account-41d2e8";
    standIn.validKeys.add(secondKey);
    const added = await rpc<{ accounts: { id: string }[] }>("signIns.setKey", {
      provider: "stand-in",
      key: secondKey,
      add: true,
    });
    expect(added.accounts).toHaveLength(2);
    const second = added.accounts.find((one) => one.id !== "stand-in")!.id;
    const seconded = await thread("with a second account", LARGE, {
      sessionOptions: { "account:stand-in": second },
    });
    await waitForStatus(harness, seconded.id, "idle", SLOW);
    expect(standIn.requests.at(-1)?.auth).toBe(secondKey);

    await listed();
    await offeredModels();
    for (const id of [keyed.id, tokened.id, seconded.id]) {
      answers.push(JSON.stringify(await getThread(harness, id)));
      answers.push(await timelineText(harness, id));
    }
    answers.push(JSON.stringify(await api(harness, "GET", "/plugins")));
    const pluginLog =
      (await harness.pluginService.readLogTail(PLUGIN_ID, 5_000)) ?? [];

    const secrets = standIn.secrets();
    expect(secrets.length).toBeGreaterThanOrEqual(6);
    expect(secrets).toContain(key);
    const used = new Set(standIn.requests.map((request) => request.auth));
    expect(secrets.filter((secret) => used.has(secret)).length).toBe(3);

    const database = harness.db.$client.serialize();
    const tables = harness.db.$client
      .prepare("select name from sqlite_master where type = 'table'")
      .all() as { name: string }[];
    const rows = tables
      .map((table) =>
        JSON.stringify(
          harness.db.$client.prepare(`select * from "${table.name}"`).all(),
        ),
      )
      .join("\n");
    const events = [keyed.id, tokened.id, seconded.id]
      .map((id) => JSON.stringify(storedRows(harness, id)))
      .join("\n");
    expect(events.length).toBeGreaterThan(1_000);
    const files = filesUnder(harness.config.dataDir);
    expect(files.some((path) => path.endsWith("sign-ins.json"))).toBe(true);
    expect(files.some((path) => path.endsWith("harness.sqlite"))).toBe(true);

    const found: string[] = [];
    for (const secret of secrets) {
      const bytes = Buffer.from(secret, "utf8");
      if (database.includes(bytes)) found.push(`database bytes: ${secret}`);
      if (rows.includes(secret)) found.push(`database rows: ${secret}`);
      if (events.includes(secret)) found.push(`stored events: ${secret}`);
      if (answers.some((answer) => answer.includes(secret))) {
        found.push(`an API answer: ${secret}`);
      }
      if (logLines.some((line) => line.includes(secret))) {
        found.push(`the server log: ${secret}`);
      }
      if (pluginLog.some((line) => line.includes(secret))) {
        found.push(`the plugin log: ${secret}`);
      }
      for (const path of files) {
        if (readFileSync(path).includes(bytes)) {
          found.push(`${path.slice(harness.config.dataDir.length)}: ${secret}`);
        }
      }
    }
    expect(found).toEqual([]);

    const directory = join(
      harness.config.dataDir,
      "plugins",
      PLUGIN_ID,
      "files",
    );
    if (process.platform !== "win32") {
      for (const name of ["sign-ins.json", "sign-ins.key"]) {
        expect(statSync(join(directory, name)).mode & 0o777).toBe(0o600);
      }
    }
    const book = JSON.parse(
      readFileSync(join(directory, "sign-ins.json"), "utf8"),
    ) as { items: Record<string, { sealed: string; type: string }> };
    expect(book.items["stand-in"]?.type).toBe("oauth");
    expect(book.items["stand-in"]?.sealed).toMatch(/^v1\.[^.]+\.[^.]+$/u);
    expect(book.items[second]?.type).toBe("api_key");
    expect(book.items[second]?.sealed).toMatch(/^v1\.[^.]+\.[^.]+$/u);
    expect(logLines.length).toBeGreaterThan(0);
  }, 90_000);

  it("D1: the real providers are offered, the featured first, each with its ways to sign in, and Anthropic's sign-in gives a link and asks for the code", async () => {
    const providers = await listed();
    expect(providers.slice(0, 2).map((provider) => provider.id)).toEqual([
      "stand-in",
      "stand-in-device",
    ]);
    const real = providers.slice(2);
    expect(real.slice(0, 8).map((provider) => provider.id)).toEqual([
      "anthropic",
      "openai",
      "openai-codex",
      "github-copilot",
      "openrouter",
      "google",
      "google-ai-ultra",
      "xai",
    ]);
    expect(real.slice(0, 8).every((provider) => provider.featured)).toBe(true);
    expect(real.slice(8).some((provider) => provider.featured)).toBe(false);
    expect(real.length).toBe(40);
    expect(real.every((provider) => provider.methods.length > 0)).toBe(true);
    expect(real.every((provider) => provider.signIn === null)).toBe(true);
    const ways = (id: string) =>
      real
        .find((provider) => provider.id === id)
        ?.methods.map((method) => `${method.kind}: ${method.label}`);
    expect(ways("anthropic")).toEqual([
      "subscription: Anthropic (Claude Pro/Max)",
      "key: Anthropic API key",
    ]);
    expect(ways("openai-codex")).toEqual([
      "subscription: OpenAI (ChatGPT Plus/Pro)",
    ]);
    expect(ways("github-copilot")?.[0]).toBe("subscription: GitHub Copilot");
    expect(ways("google-ai-ultra")).toEqual([
      "subscription: Google AI Ultra plan",
    ]);

    // Google AI Ultra signs in as Pi: a Google link back to a loopback port on the server,
    // and a prompt for the final URL when the browser is on another machine.
    const ultra = await rpc<Step>("signIns.start", {
      provider: "google-ai-ultra",
      kind: "subscription",
    });
    expect(ultra.status).toBe("waiting");
    const ultraLink = new URL(ultra.authUrl?.url ?? "");
    expect(ultraLink.origin).toBe("https://accounts.google.com");
    expect(ultraLink.searchParams.get("client_id")).toMatch(
      /\.apps\.googleusercontent\.com$/u,
    );
    expect(ultraLink.searchParams.get("redirect_uri") ?? "").toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/oauth2callback$/u,
    );
    expect(ultra.prompt?.type).toBe("manual_code");
    expect((await rpc<Step>("signIns.cancel", { id: ultra.id })).status).toBe(
      "cancelled",
    );

    const started = await rpc<Step>("signIns.start", {
      provider: "anthropic",
      kind: "subscription",
    });
    expect(started.status).toBe("waiting");
    const link = new URL(started.authUrl?.url ?? "");
    expect(link.protocol).toBe("https:");
    expect(link.searchParams.get("redirect_uri") ?? "").not.toMatch(
      /localhost|127\.0\.0\.1/u,
    );
    expect(started.prompt?.type).toBe("manual_code");
    expect((await rpc<Step>("signIns.cancel", { id: started.id })).status).toBe(
      "cancelled",
    );
  }, 60_000);

  it("D2: the picker lists the signed-in providers' models with context windows and reasoning levels, with no machine enrolled, and the echo model only with the development switch", async () => {
    expect(harness.db.select().from(hosts).all()).toEqual([]);
    expect(await offeredModels()).toEqual([]);
    await expect(thread("nothing to run on", undefined)).rejects.toThrow(
      /400.*model_required/u,
    );

    await signInByKey("standin-key-for-the-list");
    const models = await offeredModels();
    expect(
      models.map((model) => [
        model.model,
        model.displayName,
        model.description,
        model.isDefault,
        model.defaultReasoningEffort,
        model.supportedReasoningEfforts.map((effort) => effort.reasoningEffort),
      ]),
    ).toEqual([
      [
        LARGE,
        "Stand-in Large",
        "Stand-in, 1M context",
        true,
        "medium",
        ["none", "low", "medium", "high"],
      ],
      [
        SMALL,
        "Stand-in Small",
        "Stand-in, 200K context",
        false,
        "none",
        ["none"],
      ],
    ]);

    process.env.BB_HARNESS_ECHO = "1";
    expect((await offeredModels()).map((model) => model.model)).toEqual([
      LARGE,
      SMALL,
      "echo-1",
    ]);
    delete process.env.BB_HARNESS_ECHO;
    expect((await offeredModels()).map((model) => model.model)).toEqual([
      LARGE,
      SMALL,
    ]);

    const unnamed = await thread("which model is the default", undefined);
    await waitForStatus(harness, unnamed.id, "idle", SLOW);
    expect(await timelineText(harness, unnamed.id)).toContain(
      "stand-in (standin-large): which model is the default",
    );
  }, 60_000);

  it("D2: bb's reasoning level reaches the model as its thinking level, and the reasoning is shown", async () => {
    await signInByKey("standin-key-for-thinking");
    const thinking = await thread("think it over", LARGE, {
      reasoningLevel: "high",
    });
    await waitForStatus(harness, thinking.id, "idle", SLOW);
    expect(standIn.requests.at(-1)?.body.thinking).toMatchObject({
      type: "enabled",
    });
    expect(await timelineText(harness, thinking.id)).toContain(
      "stand-in (standin-large): think it over",
    );
    const reasoning = storedRows(harness, thinking.id).filter(
      (row) =>
        row.type === "item/completed" &&
        (row.data.item as { type?: string }).type === "reasoning",
    );
    expect(reasoning).toHaveLength(1);
    expect(JSON.stringify(reasoning)).toContain(
      "Thinking about: think it over",
    );

    const plain = await thread("no thinking please", LARGE, {
      reasoningLevel: "none",
    });
    await waitForStatus(harness, plain.id, "idle", SLOW);
    const asked = standIn.requests.at(-1)?.body.thinking as
      | { type?: string }
      | undefined;
    expect(asked === undefined || asked.type === "disabled").toBe(true);
    expect(JSON.stringify(storedRows(harness, plain.id))).not.toContain(
      "Thinking about:",
    );
  }, 60_000);

  it("D2: a real model is given the system prompt and tools that each name a machine, and its tool call runs and goes back to it", async () => {
    await signInByKey("standin-key-for-tools");
    const created = await thread('/tool wait {"seconds":1}', SMALL);
    await waitForStatus(harness, created.id, "idle", SLOW);
    expect(completedTurns(harness, created.id)).toEqual(["completed"]);
    expect(standIn.requests).toHaveLength(2);

    const first = standIn.requests[0]?.body;
    const system = JSON.stringify(first?.system);
    expect(system).toContain("You run inside the bb server itself");
    expect(system).toContain("take a required `machine`");
    const tools = new Map(
      (first?.tools ?? []).map((tool) => [tool.name, tool.input_schema]),
    );
    expect([...tools.keys()].sort()).toEqual([
      "bash",
      "edit",
      "jobs_list",
      "jobs_output",
      "jobs_stop",
      "machines",
      "read",
      "save_attachment",
      "script_output",
      "skill",
      "thread_environments",
      "wait",
      "web_search",
      "write",
    ]);
    for (const name of ["bash", "read", "write", "edit"]) {
      expect(tools.get(name)?.required).toContain("machine");
    }

    const second = JSON.stringify(standIn.requests[1]?.body.messages);
    expect(second).toContain("tool_result");
    expect(second).toContain("Waited 1 seconds.");
    expect(await timelineText(harness, created.id)).toContain(
      "The tool returned:",
    );
  }, 60_000);

  it("F2: the system prompt follows the tool mode at each turn start, and names no tool that mode does not offer", async () => {
    await signInByKey("standin-key-for-the-modes");
    await setToolMode(harness, "code-only");
    const created = await thread(
      '/tool codemode {"code":"return await tools.nope({})"}',
      SMALL,
    );
    await waitForStatus(harness, created.id, "idle", SLOW);
    await setToolMode(harness, "both");
    await send(harness, created.id, "now both");
    await waitForTimeline(harness, created.id, "now both", SLOW);
    await waitForStatus(harness, created.id, "idle", SLOW);
    await setToolMode(harness, "direct");
    await send(harness, created.id, "now direct");
    await waitForTimeline(harness, created.id, "now direct", SLOW);
    await waitForStatus(harness, created.id, "idle", SLOW);
    expect(standIn.requests).toHaveLength(4);

    const told = (at: number) => {
      const body = standIn.requests[at]?.body;
      return {
        prompt: (body?.system as { text: string }[])
          .map((block) => block.text)
          .join("\n"),
        tools: (body?.tools ?? []).map((tool) => tool.name).sort(),
      };
    };
    const inScripts = /Available: ([a-z_, ]+)\./u
      .exec(JSON.stringify(standIn.requests[1]?.body.messages))?.[1]
      ?.split(", ")
      .sort();
    expect(inScripts).toEqual([
      "bash",
      "bb",
      "edit",
      "jobs_list",
      "jobs_output",
      "jobs_stop",
      "machines",
      "read",
      "save_attachment",
      "script_output",
      "skill",
      "thread_environments",
      "wait",
      "web_search",
      "write",
    ]);
    const modes = {
      "code-only": told(0),
      both: told(2),
      direct: told(3),
    };
    const direct = [
      "bash",
      "edit",
      "jobs_list",
      "jobs_output",
      "jobs_stop",
      "machines",
      "read",
      "save_attachment",
      "script_output",
      "skill",
      "thread_environments",
      "wait",
      "web_search",
      "write",
    ];
    expect(modes["code-only"].tools).toEqual(["codemode"]);
    expect(modes.both.tools).toEqual([...direct, "codemode"].sort());
    expect(modes.direct.tools).toEqual(direct);
    expect(told(1).prompt).toBe(modes["code-only"].prompt);

    const everyTool = new Set([
      ...(inScripts ?? []),
      ...Object.values(modes).flatMap((mode) => mode.tools),
    ]);
    const notOffered = (prompt: string, tools: string[]): string[] => {
      const offered = new Set([
        ...tools,
        ...(tools.includes("codemode") ? (inScripts ?? []) : []),
      ]);
      const named = [
        ...prompt.matchAll(/`(?:await )?(?:tools\.)?([a-zA-Z_]+)(?=[`(])/gu),
      ].map((match) => match[1] ?? "");
      return [...new Set(named)].filter(
        (name) => everyTool.has(name) && !offered.has(name),
      );
    };
    for (const [mode, { prompt, tools }] of Object.entries(modes)) {
      expect(notOffered(prompt, tools), mode).toEqual([]);
      expect(prompt, mode).toContain("You run inside the bb server itself");
    }
    expect(modes["code-only"].prompt).toContain("`codemode`");
    expect(modes.both.prompt).toContain("`tools.bb`");
    expect(modes.direct.prompt).not.toContain("codemode");
    expect(modes.direct.prompt).not.toMatch(/tools\.\w/u);
    expect(notOffered(modes.both.prompt, modes.direct.tools).sort()).toEqual([
      "bb",
      "codemode",
    ]);
  }, 90_000);

  it("D2: an answer the provider carries on with a fallback model after output has started is kept whole (the pi-ai patch carried from Do Code)", async () => {
    await signInByKey("standin-key-for-the-fallback");
    const created = await thread("/fallback carry on", LARGE);
    await settled(created.id);
    expect(completedTurns(harness, created.id)).toEqual(["completed"]);
    const timeline = await timelineText(harness, created.id);
    expect(timeline).toContain("This part came before the fallback.");
    expect(timeline).toContain("stand-in after the fallback: carry on");
    expect(timeline).not.toContain("unsupported mid-output model fallback");
  }, 60_000);

  describe("where a thread is compacted while it works", () => {
    const words = (tokens: number, word: string): string =>
      `${word} `.repeat(Math.round((tokens * 4) / (word.length + 1)));
    const whole = (word: string): string => `${word} `.repeat(1_000);
    const SAID = [
      "one",
      "two",
      "three",
      "four",
      "five",
      "six",
      "seven",
      "eight",
      "nine",
    ];

    async function longMessages(model: string, count: number): Promise<string> {
      const created = await thread(words(47_000, "one"), model);
      for (let turn = 1; turn <= count; turn += 1) {
        if (turn > 1) {
          await send(harness, created.id, words(47_000, SAID[turn - 1] ?? ""));
        }
        await waitFor(
          `turn ${turn} to end`,
          () => completedTurns(harness, created.id).length === turn,
          60_000,
        );
      }
      expect(completedTurns(harness, created.id)).toEqual(
        Array.from({ length: count }, () => "completed"),
      );
      return created.id;
    }

    function turnRequests(): string[] {
      return standIn.requests
        .filter((request) =>
          JSON.stringify(request.body.system).includes(
            "You run inside the bb server itself",
          ),
        )
        .map((request) => JSON.stringify(request.body.messages));
    }

    it("F3: on a 1M window it is compacted once it passes 400,000 tokens, not near the end of the window", async () => {
      await signInByKey("standin-key-for-a-large-window");
      const threadId = await longMessages(LARGE, 7);
      expect(turnRequests()).toHaveLength(7);
      expect(turnRequests()[6]).toContain(whole("one"));
      expect(turnRequests()[6]).toContain(whole("seven"));

      for (const word of ["eight", "nine"]) {
        await send(harness, threadId, words(47_000, word));
        await waitFor(
          `the turn of ${word} to end`,
          () =>
            completedTurns(harness, threadId).length === SAID.indexOf(word) + 1,
          60_000,
        );
      }
      const last = turnRequests().at(-1) ?? "";
      expect(last).toContain(whole("nine"));
      expect(last).not.toContain(whole("one"));
      expect(standIn.requests.length).toBeGreaterThan(turnRequests().length);
    }, 240_000);

    it("F3: on a 200K window it is compacted near the end of the window, as pi-durable does by itself", async () => {
      await signInByKey("standin-key-for-a-small-window");
      const threadId = await longMessages(SMALL, 3);
      expect(turnRequests()[2]).toContain(whole("one"));
      expect(standIn.requests).toHaveLength(3);

      for (const word of ["four", "five"]) {
        await send(harness, threadId, words(47_000, word));
        await waitFor(
          `the turn of ${word} to end`,
          () =>
            completedTurns(harness, threadId).length === SAID.indexOf(word) + 1,
          60_000,
        );
      }
      const last = turnRequests().at(-1) ?? "";
      expect(last).toContain(whole("five"));
      expect(last).not.toContain(whole("one"));
    }, 240_000);
  });

  it("D3: signing in and signing out tell every open model picker to ask again", async () => {
    const told: string[] = [];
    const stop = harness.deps.hub.onChangedMessage((message) => {
      if (message.entity === "system") {
        told.push(...message.changes);
      }
    });
    try {
      expect(await offeredModels()).toEqual([]);
      await signInByKey("standin-key-for-the-pickers");
      expect(told).toEqual(["provider-registrations-changed"]);
      expect((await offeredModels()).map((model) => model.model)).toEqual([
        LARGE,
        SMALL,
      ]);
      await rpc("signIns.signOut", { provider: "stand-in" });
      expect(told).toEqual([
        "provider-registrations-changed",
        "provider-registrations-changed",
      ]);
      expect(await offeredModels()).toEqual([]);
    } finally {
      stop();
    }
  }, 60_000);
});
