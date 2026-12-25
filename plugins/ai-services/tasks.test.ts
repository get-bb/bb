import type { AiServiceSelections } from "@bb/domain";
import { describe, expect, it } from "vitest";
import { createAiServices, type AiServicesEnv } from "./services.js";
import type { AiServiceDeclaration } from "./registry.js";

const PROMPT = "Write a title for: fix the flaky login test";

function start(env: Partial<AiServicesEnv> = {}) {
  let saved: AiServiceSelections | undefined;
  const log: string[] = [];
  const stop = new AbortController();
  const as = createAiServices({
    log: { info: (line) => log.push(line), warn: (line) => log.push(line) },
    stored: undefined,
    save: async (selections) => {
      saved = selections;
    },
    changed: () => {},
    ...env,
  });
  const client = (plugin: string) => as({ plugin, signal: stop.signal });
  function offer(
    plugin: string,
    { id = "helper", ...rest }: Partial<AiServiceDeclaration> = {},
  ) {
    const prompts: string[] = [];
    const { complete = async () => "Fake reply" } = rest;
    client(plugin).register({
      id,
      displayName: "Fake AI",
      ...rest,
      complete: (prompt, options) => {
        prompts.push(prompt);
        return complete(prompt, options);
      },
    });
    return prompts;
  }
  const bb = client("bb");
  return {
    ...bb,
    client,
    offer,
    log,
    saved: () => saved,
    stop: () => stop.abort(),
    title: (signal?: AbortSignal) =>
      bb.complete(
        { task: "thread-title", prompt: PROMPT },
        signal ? { signal } : {},
      ),
  };
}

describe("AI task routing", () => {
  it("skips a service that is not ready, and says why when none is left", async () => {
    const { offer, title } = start();
    const codex = offer("provider-codex", {
      status: async () => ({ ready: false, message: "Sign in to Codex" }),
    });
    offer("bb-ai", {
      complete: async () => {
        throw new Error("upstream down");
      },
    });
    expect(await title()).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Fake AI: Sign in to Codex",
    });
    expect(codex).toEqual([]);
  });

  it("asks again after ten seconds whether a service is ready", async () => {
    let clock = 0;
    let signedIn = false;
    const { offer, title } = start({ now: () => clock });
    offer("provider-codex", {
      status: async () =>
        signedIn ? { ready: true } : { ready: false, message: "Sign in" },
    });
    expect(await title()).toMatchObject({ ok: false });
    signedIn = true;
    expect(await title()).toMatchObject({ ok: false });
    clock += 10_001;
    expect(await title()).toMatchObject({ ok: true, text: "Fake reply" });
  });

  it("does not call a service for a request that was cancelled", async () => {
    const { offer, title } = start();
    const codex = offer("provider-codex");
    expect(await title(AbortSignal.abort())).toMatchObject({
      ok: false,
      reason: "cancelled",
    });
    expect(codex).toEqual([]);
  });

  it("tries bb cloud first, then the others by plugin and service id", async () => {
    const { offer, title } = start();
    const calls: string[] = [];
    const add = (plugin: string, id: string, reply?: string, ready = true) =>
      offer(plugin, {
        id,
        complete: async () => {
          calls.push(`${plugin}/${id}`);
          if (reply === undefined) throw new Error("upstream down");
          return reply;
        },
        status: async () => (ready ? { ready } : { ready, message: "Sign in" }),
      });
    add("z-plugin", "helper", "Unused");
    add("a-plugin", "z-service", "Third-party reply");
    add("a-plugin", "a-service");
    add("0-plugin", "helper", "Unused", false);
    add("bb-ai", "bb");
    expect(await title()).toMatchObject({
      ok: true,
      text: "Third-party reply",
    });
    expect(calls).toEqual([
      "bb-ai/bb",
      "a-plugin/a-service",
      "a-plugin/z-service",
    ]);
  });

  it("uses only the chosen service, saves the choice, and never falls through", async () => {
    const { offer, title, select, complete, saved } = start();
    const first = offer("first-plugin");
    const second = offer("second-plugin", {
      complete: async () => {
        throw new Error("bad key");
      },
    });
    const selection = {
      mode: "service",
      pluginId: "second-plugin",
      serviceId: "helper",
    } as const;
    await select({ task: "thread-title", selection });
    expect(saved()?.["thread-title"]).toEqual(selection);
    expect(await title()).toMatchObject({
      ok: false,
      reason: "failed",
      message: "Fake AI: bad key",
    });
    expect(second).toHaveLength(1);
    expect(first).toEqual([]);
    expect(
      await complete({ task: "commit-message", prompt: PROMPT }),
    ).toMatchObject({ ok: true, service: { pluginId: "first-plugin" } });
  });

  it("reads the stored choice, and ignores a part that is not valid", async () => {
    const { list, title } = start({
      stored: {
        "thread-title": {
          mode: "service",
          pluginId: "gone",
          serviceId: "helper",
        },
        voice: "loud",
      },
    });
    expect((await list()).selections).toEqual({
      "thread-title": {
        mode: "service",
        pluginId: "gone",
        serviceId: "helper",
      },
      "commit-message": { mode: "automatic" },
      voice: { mode: "automatic" },
    });
    expect(await title()).toMatchObject({ ok: false, reason: "unavailable" });
  });

  it("does nothing for a task that is off", async () => {
    const { offer, title, select } = start();
    const codex = offer("provider-codex");
    await select({ task: "thread-title", selection: { mode: "off" } });
    expect(await title()).toMatchObject({ ok: false, reason: "off" });
    expect(codex).toEqual([]);
  });

  it("aborts a service that takes too long and logs which one", async () => {
    const { offer, complete, log } = start({ timeoutMs: 20 });
    let aborted = false;
    offer("provider-codex", {
      complete: (_prompt, { signal }) =>
        new Promise<string>(() => {
          signal.addEventListener("abort", () => {
            aborted = true;
          });
        }),
    });
    expect(
      await complete({
        task: "thread-title",
        prompt: PROMPT,
        label: "Thread title generation",
        log: { threadId: "thr_1" },
      }),
    ).toMatchObject({ ok: false, reason: "timeout" });
    expect(aborted).toBe(true);
    expect(log).toEqual([
      "Thread title generation timed out after 20ms (task=thread-title service=provider-codex/helper threadId=thr_1)",
    ]);
  });

  it("cleans replies and treats an empty reply as a failure", async () => {
    const { offer, title } = start();
    const replies = ["<think>hmm</think>", 'Title: "Fix flaky login test"'];
    offer("provider-codex", { complete: async () => replies.shift()! });
    expect(await title()).toMatchObject({ ok: false, reason: "failed" });
    expect(await title()).toMatchObject({
      ok: true,
      text: "Fix flaky login test",
    });
  });

  it("offers voice only once a service that hears is known to be ready", async () => {
    const { client, available, list, select } = start();
    const register = (plugin: string, ready: boolean) =>
      client(plugin).register({
        id: "voice",
        displayName: "Voice",
        transcribe: async () => "hello",
        status: async () =>
          ready ? { ready } : { ready, message: "Signed out" },
      });
    register("provider-codex", true);
    register("bb-ai", false);
    expect(available("voice")).toBe(false);
    await list();
    expect(available("voice")).toBe(true);
    expect(available("thread-title")).toBe(false);
    await select({
      task: "voice",
      selection: { mode: "service", pluginId: "bb-ai", serviceId: "voice" },
    });
    expect(available("voice")).toBe(false);
  });

  it("removes what a plugin offered when that plugin stops", async () => {
    const { offer, list, stop } = start();
    offer("provider-codex");
    expect((await list()).services).toHaveLength(1);
    stop();
    expect((await list()).services).toEqual([]);
  });
});
