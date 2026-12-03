// The page's settings (`createAppSettings`): what is in effect before and after the server is
// read, a new thread's model, saving (shown at once, taken back when refused), and what is kept.
import type { AppSettings, ModelOption } from "@do-code/protocol";
import { describe, expect, it } from "vitest";
import {
  catalogOf,
  createAppSettings,
  resolveAppSettings,
  type AppSettingsKept,
  type AppSettingsStorage,
} from "../src/appSettings.ts";

const model = (id: string): ModelOption => ({
  id,
  name: id,
  reasoning: true,
  inputCost: 1,
  outputCost: 2,
});
const MODELS = [model("anthropic/opus"), model("openai/sol")];

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function server(
  saved: unknown = null,
  defaults = { model: null as string | null, thinking: null as string | null },
) {
  const calls: Array<{ op: string; input: Record<string, unknown> }> = [];
  let refuse = false;
  let down = false;
  const answer = (op: string, input: Record<string, unknown>): unknown => {
    if (op === "models.list") return { models: MODELS, default: "openai/sol" };
    if (op === "users.current") return { id: "me", defaults };
    if (op === "users.appSettings") return { settings: saved };
    if (op === "users.saveAppSettings") {
      if (refuse) throw new Error("refused");
      saved = input.settings;
      return { ok: true };
    }
    throw new Error(`no ${op}`);
  };
  return {
    calls,
    saved: () => saved,
    refuse: (value: boolean) => (refuse = value),
    down: (value: boolean) => (down = value),
    async call(op: string, input: Record<string, unknown>) {
      calls.push({ op, input });
      if (down) throw new Error("unreachable");
      return answer(op, input);
    },
  };
}

function memory(initial?: AppSettingsKept): AppSettingsStorage & { kept?: AppSettingsKept } {
  const storage = {
    kept: initial,
    read: () => storage.kept,
    write: (kept: AppSettingsKept) => void (storage.kept = kept),
  };
  return storage;
}

describe("the catalog", () => {
  it("starts new threads on the person's default where it is offered, else the deployment's", () => {
    const listed = { models: MODELS, default: "openai/sol" };
    expect(catalogOf(listed, { defaults: { model: "anthropic/opus", thinking: "high" } })).toEqual({
      models: MODELS,
      defaultModel: "anthropic/opus",
      defaultThinking: "high",
    });
    expect(
      catalogOf(listed, { defaults: { model: "gone/model", thinking: "nonsense" } }).defaultModel,
    ).toBe("openai/sol");
    expect(catalogOf(undefined, undefined)).toEqual({ models: [], defaultModel: "" });
  });
});

describe("the models offered", () => {
  it("are asked for with the page's workspace, whose sign-ins count beside the person's own", async () => {
    const gateway = server();
    const settings = createAppSettings({ call: gateway.call, workspaceId: "ws_1" });
    await settings.refresh();
    expect(
      gateway.calls.filter((call) => call.op === "models.list").map((call) => call.input),
    ).toEqual([{ workspaceId: "ws_1" }]);
    settings.close();
  });
});

describe("the settings in effect", () => {
  const catalog = { models: MODELS, defaultModel: "openai/sol" };
  it("are the defaults with what was saved over them", () => {
    expect(resolveAppSettings({ followUp: "queue" }, catalog)).toEqual({
      newThreadModel: { model: "openai/sol" },
      followUp: "queue",
      responseStreaming: "paragraph",
      compactIdleThreads: false,
      favoriteModels: [],
    });
  });
  it("keep a chosen model, Automatic, and give way to the default for one no longer offered", () => {
    expect(
      resolveAppSettings({ newThreadModel: { model: "anthropic/opus", thinking: "high" } }, catalog)
        .newThreadModel,
    ).toEqual({
      model: "anthropic/opus",
      thinking: "high",
    });
    expect(resolveAppSettings({ newThreadModel: null }, catalog).newThreadModel).toBeNull();
    expect(
      resolveAppSettings({ newThreadModel: { model: "gone/model" } }, catalog).newThreadModel,
    ).toEqual({ model: "openai/sol" });
    // Before the models are known, a choice is taken as it is.
    expect(
      resolveAppSettings({ newThreadModel: { model: "gone/model" } }, null).newThreadModel,
    ).toEqual({ model: "gone/model" });
  });
});

describe("the store", () => {
  it("reads the settings and the models, and keeps them for the next visit", async () => {
    const gateway = server({
      followUp: "queue",
      favoriteModels: ["anthropic/opus", 3],
      junk: true,
    });
    const storage = memory();
    const store = createAppSettings({ call: gateway.call, storage });
    expect(store.state().status).toBe("empty");
    await flush();
    expect(store.state()).toMatchObject({
      status: "live",
      settings: {
        followUp: "queue",
        favoriteModels: ["anthropic/opus"],
        newThreadModel: { model: "openai/sol" },
      },
      catalog: { defaultModel: "openai/sol" },
    });
    expect(storage.kept?.saved).toEqual({ followUp: "queue", favoriteModels: ["anthropic/opus"] });
    const again = createAppSettings({ call: async () => new Promise(() => {}), storage });
    expect(again.state()).toMatchObject({ status: "cached", settings: { followUp: "queue" } });
  });

  it("shows a change at once and saves the settings whole, the new thread's model pinned", async () => {
    const gateway = server(null, { model: "anthropic/opus", thinking: null });
    const store = createAppSettings({ call: gateway.call });
    await flush();
    const seen: string[] = [];
    store.subscribe(() => seen.push(store.state().settings.followUp));
    const saved = store.save({ followUp: "queue" });
    expect(store.state().settings.followUp).toBe("queue");
    await saved;
    expect(gateway.saved()).toEqual({
      newThreadModel: { model: "anthropic/opus" },
      followUp: "queue",
      responseStreaming: "paragraph",
      compactIdleThreads: false,
      favoriteModels: [],
    } satisfies AppSettings);
    expect(seen.at(-1)).toBe("queue");
  });

  it("takes back a change the server refused", async () => {
    const gateway = server({ compactIdleThreads: false });
    const store = createAppSettings({ call: gateway.call });
    await flush();
    gateway.refuse(true);
    const saved = store.save({ compactIdleThreads: true });
    expect(store.state().settings.compactIdleThreads).toBe(true);
    await expect(saved).rejects.toThrow("refused");
    expect(store.state().settings.compactIdleThreads).toBe(false);
  });

  it("saves changes one after another, each with the ones before it", async () => {
    const gateway = server();
    const store = createAppSettings({ call: gateway.call });
    await flush();
    await Promise.all([
      store.save({ followUp: "queue" }),
      store.save({ favoriteModels: ["openai/sol"] }),
    ]);
    const saves = gateway.calls.filter((call) => call.op === "users.saveAppSettings");
    expect(saves).toHaveLength(2);
    expect(saves[1]!.input.settings).toMatchObject({
      followUp: "queue",
      favoriteModels: ["openai/sol"],
    });
  });

  it("tries again when it could not read, and says what it had meanwhile", async () => {
    const gateway = server({ followUp: "queue" });
    gateway.down(true);
    const store = createAppSettings({ call: gateway.call });
    await flush();
    expect(store.state().status).toBe("empty");
    gateway.down(false);
    await store.refresh();
    expect(store.state()).toMatchObject({ status: "live", settings: { followUp: "queue" } });
    store.close();
  });
});
