import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { Provider } from "@earendil-works/pi-ai/models";
import type { ModelRef } from "@earendil-works/pi-durable";
import type { ThreadDelta } from "@get-bb/plugin/provider-bridge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPiBridge, reportProblem, type PiBridge } from "./bridge.js";
import {
  createEchoModels,
  ECHO_MODEL_ID,
  ECHO_PROVIDER,
} from "./echo-model.js";
import { createServerHarness } from "./harness.js";
import { createAgentModels } from "./models.js";
import { accountEmail, accountProvider } from "./sign-ins/accounts.js";
import { createSignIns } from "./sign-ins/service.js";

const THREAD = "thr_accounts";

function jwt(claims: object): string {
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return [part({ alg: "none" }), part(claims), "signature"].join(".");
}

describe("an account of a provider other than its first", () => {
  it("is the provider under the account's id, and asks the provider with the provider's own models", () => {
    const asked: string[] = [];
    const model = { id: "m1", provider: "base" } as Model<Api>;
    const base = {
      id: "base",
      name: "Base",
      auth: { apiKey: { name: "key" } },
      getModels: () => [model],
      stream: (asking: Model<Api>) => {
        asked.push(asking.provider);
        return "streamed";
      },
      streamSimple: (asking: Model<Api>) => {
        asked.push(asking.provider);
        return "streamed simply";
      },
    } as unknown as Provider;
    const account = accountProvider(base, "base#a1", "Base (Work)");
    expect(account.id).toBe("base#a1");
    expect(account.name).toBe("Base (Work)");
    expect(account.auth).toBe(base.auth);
    const listed = account.getModels();
    expect(listed.map((one) => [one.id, one.provider])).toEqual([
      ["m1", "base#a1"],
    ]);
    expect(account.stream(listed[0]!, {} as never)).toBe("streamed");
    expect(account.streamSimple(listed[0]!, {} as never)).toBe(
      "streamed simply",
    );
    expect(asked).toEqual(["base", "base"]);
  });

  it("is named after the email address its sign-in is for, when the sign-in says", () => {
    const oauth = (access: string, more: object = {}) => ({
      type: "oauth" as const,
      access,
      refresh: "r",
      expires: 1,
      ...more,
    });
    expect(accountEmail(oauth("opaque", { email: "me@example.com" }))).toBe(
      "me@example.com",
    );
    expect(accountEmail(oauth(jwt({ email: "jwt@example.com" })))).toBe(
      "jwt@example.com",
    );
    expect(
      accountEmail(
        oauth(
          jwt({
            "https://api.openai.com/profile": { email: "chatgpt@example.com" },
          }),
        ),
      ),
    ).toBe("chatgpt@example.com");
    expect(accountEmail(oauth("not-a-jwt"))).toBeUndefined();
    expect(accountEmail({ type: "api_key", key: "sk" })).toBeUndefined();
  });
});

describe("the credential of one account", () => {
  it("is that account's own, also for the first account when another one is the default", async () => {
    const directory = mkdtempSync(join(tmpdir(), "bb-pi-credentials-"));
    try {
      const signIns = createSignIns({
        directory,
        agentName: "bb",
        log: () => {},
      });
      const agentModels = createAgentModels({
        echo: createEchoModels().models,
        offerEcho: () => false,
        providers: signIns.providers,
        store: signIns.store,
      });
      await signIns.store.put("openrouter", { type: "api_key", key: "first" });
      const second = signIns.store.newAccountId("openrouter");
      await signIns.store.put(second, { type: "api_key", key: "second" });
      await signIns.store.setDefault(second);

      expect(await agentModels.credentialFor("openrouter")).toMatchObject({
        key: "second",
      });
      expect(await agentModels.credentialOfAccount("openrouter")).toMatchObject(
        {
          key: "first",
        },
      );
      expect(await agentModels.credentialOfAccount(second)).toMatchObject({
        key: "second",
      });
      signIns.dispose();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("a thread's account choice", () => {
  let directory: string;
  let bridge: PiBridge;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "bb-pi-accounts-"));
  });

  afterEach(async () => {
    await bridge?.dispose?.();
    rmSync(directory, { recursive: true, force: true });
  });

  it("is told to bb as the thread's session options when they change, and the thread keeps the model it ran on", async () => {
    const deltas: ThreadDelta[] = [];
    const currents: (ModelRef | undefined)[] = [];
    let account = "work";
    const echo = createEchoModels();
    const harness = createServerHarness({
      directory,
      extensions: [],
      resolveModels: () => echo.models,
      onReport: reportProblem(() => {}),
      onReopenedLate: () => {},
      log: () => {},
    });
    bridge = createPiBridge({
      harness,
      host: {
        emit: (_threadId, batch) => {
          deltas.push(...batch);
        },
        requestInteraction: () => Promise.reject(new Error("not asked here")),
        callTool: () => Promise.reject(new Error("not called here")),
        modelsChanged: () => {},
        readAttachment: () => Promise.reject(new Error("no attachments")),
        writeAttachment: () => Promise.reject(new Error("no attachments")),
      },
      log: () => {},
      presenters: new Map(),
      agent: {
        settingsFor: (_options, current) => {
          currents.push(current);
          return { model: { provider: ECHO_PROVIDER, modelId: ECHO_MODEL_ID } };
        },
        contextWindowOf: () => 128_000,
        sessionOptionsFor: () => [
          {
            id: "account:echo",
            label: "Echo account",
            type: "select",
            value: account,
            values: [
              { id: "work", label: "Work" },
              { id: "home", label: "Home" },
            ],
          },
        ],
      },
    });
    const options = { model: null, permissionMode: "full" };
    await bridge.threadStart({
      threadId: THREAD,
      options,
      dynamicTools: [],
      instructionMode: "append",
    } as never);
    const turn = async (id: string): Promise<void> => {
      await bridge.turnStart({
        threadId: THREAD,
        providerThreadId: "",
        input: [{ type: "text", text: "hello", mentions: [] }],
        clientRequestId: id,
        options,
      } as never);
      const deadline = Date.now() + 20_000;
      while (
        deltas.filter((delta) => delta.kind === "turn.boundary").length <
        Number(id.slice(-1))
      ) {
        if (Date.now() > deadline) throw new Error("the turn did not end");
        await new Promise((done) => setTimeout(done, 10));
      }
    };
    const published = () =>
      deltas
        .filter((delta) => delta.kind === "extension.state")
        .map((delta) =>
          delta.kind === "extension.state"
            ? [delta.extensionKind, delta.payload]
            : null,
        );
    const state = (value: string) => [
      "bb/session-options",
      {
        options: [
          {
            id: "account:echo",
            label: "Echo account",
            type: "select",
            value,
            values: [
              { id: "work", label: "Work" },
              { id: "home", label: "Home" },
            ],
          },
        ],
      },
    ];

    await turn("creq_1");
    await turn("creq_2");
    expect(published()).toEqual([state("work")]);
    account = "home";
    await turn("creq_3");
    expect(published()).toEqual([state("work"), state("home")]);
    expect(currents.at(-1)).toEqual({
      provider: ECHO_PROVIDER,
      modelId: ECHO_MODEL_ID,
    });
  });
});
