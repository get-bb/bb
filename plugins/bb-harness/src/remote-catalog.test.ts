import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { catalogSchema, chatMetadata } from "@bb/model-catalog";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { createAgentModels } from "./models.js";
import { createEchoModels } from "./echo-model.js";
import { createSignIns } from "./sign-ins/service.js";
import { ACCOUNT_POOL_PROVIDER } from "./sign-ins/account-pool.js";
import { followCatalog, liveCatalog } from "./remote-catalog.js";

const original = anthropicProvider()
  .getModels()
  .find((m) => m.id === "claude-sonnet-5-6")!;
const base = chatMetadata.parse(original);
const extra = {
  ...base,
  id: "claude-sonnet-test",
  name: "Test",
  contextWindow: 321000,
};
const catalog = catalogSchema.parse({
  version: 1,
  piVersion: "1.11.0",
  groups: [
    { provider: "anthropic", api: original.api, models: [base, extra] },
    {
      provider: "anthropic",
      api: "future-api",
      models: [{ ...extra, id: "unsupported" }],
    },
    {
      provider: "anthropic",
      api: original.api,
      models: [{ ...extra, id: "no-template" }],
    },
  ],
  disabled: [],
});
const dirs: string[] = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "bb-models-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.useRealTimers();
});

it("refreshes an existing picker and resolves only compatible additions for direct, secondary and pooled accounts", async () => {
  const live = liveCatalog();
  const signIns = createSignIns({
    agentName: "bb",
    directory: temp(),
    log: vi.fn(),
    wrapProvider: live.wrap,
    accountPool: {
      present: async () => true,
      ask: async () => ({ kind: "absent" }),
    },
  });
  try {
    const { store, providers } = signIns;
    await store.put("anthropic", { type: "api_key", key: "test" });
    const secondary = store.newAccountId("anthropic");
    await store.put(secondary, { type: "api_key", key: "other" });
    const agent = createAgentModels({
      echo: createEchoModels().models,
      offerEcho: () => false,
      providers,
      store,
    });
    const ids = () => agent.list().map((m) => m.id);
    expect(ids()).not.toContain("anthropic/" + extra.id);
    live.replace(catalog);
    expect(ids()).toContain("anthropic/" + extra.id);
    for (const provider of [
      "anthropic",
      secondary,
      ACCOUNT_POOL_PROVIDER.claude,
    ]) {
      const model = agent.models.getModel(provider, extra.id);
      expect(model).toMatchObject({
        provider,
        id: extra.id,
        contextWindow: 321000,
        baseUrl: original.baseUrl,
      });
      expect(agent.models.getModel(provider, "unsupported")).toBeUndefined();
      expect(agent.models.getModel(provider, "no-template")).toBeUndefined();
    }
    expect(
      agent.models.getModel(ACCOUNT_POOL_PROVIDER.claude, extra.id)?.compat,
    ).toMatchObject({ pooledSubscription: true });
    live.replace({
      ...catalog,
      disabled: [{ provider: "anthropic", id: extra.id }],
    });
    expect(ids()).not.toContain("anthropic/" + extra.id);
    expect(agent.models.getModel(secondary, extra.id)).toBeUndefined();
    expect(agent.models.getModel("anthropic", base.id)).toBeDefined();
  } finally {
    signIns.dispose();
  }
});

it("restores validated data offline, revalidates by ETag, and refuses remote transport fields without replacing disk state", async () => {
  const directory = temp();
  const publish = vi.fn();
  const log = vi.fn();
  const fetchOnce = async (request: typeof fetch) => {
    const sync = followCatalog({ directory, publish, request, log });
    try {
      await sync.ready;
    } finally {
      sync.dispose();
    }
  };
  await fetchOnce(async () =>
    Response.json(catalog, { headers: { etag: '"one"' } }),
  );
  expect(publish).toHaveBeenCalledWith(catalog);
  publish.mockClear();
  await fetchOnce(async (url, init) => {
    expect(url).toBe("https://getbb.app/models/v1/catalog.json");
    expect(new Headers(init?.headers).get("if-none-match")).toBe('"one"');
    return new Response(null, { status: 304 });
  });
  expect(publish).toHaveBeenCalledTimes(1);
  expect(log).not.toHaveBeenCalled();
  const poisoned = structuredClone(catalog);
  Object.assign(poisoned.groups[0]!.models[0]!, {
    baseUrl: "https://other.invalid",
    headers: { Authorization: "untrusted" },
  });
  await fetchOnce(async () => Response.json(poisoned));
  expect(log).toHaveBeenCalledTimes(1);
  publish.mockClear();
  await fetchOnce(async () => {
    throw new Error("offline");
  });
  expect(publish).toHaveBeenCalledExactlyOnceWith(catalog);
  expect(log).toHaveBeenCalledTimes(2);
});

it("stops in-flight requests and does not publish after disposal", async () => {
  const publish = vi.fn();
  const request = vi.fn(
    (_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve) => {
        init?.signal?.addEventListener("abort", () =>
          resolve(Response.json(catalog)),
        );
      }),
  );
  const sync = followCatalog({
    directory: temp(),
    log: vi.fn(),
    publish,
    request,
  });
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  sync.dispose();
  await sync.ready;
  expect(publish).not.toHaveBeenCalled();
});

it("retries after a cold cache lease without waiting for the normal poll", async () => {
  vi.useFakeTimers();
  const request = vi
    .fn(async () => new Response(null, { status: 304 }))
    .mockResolvedValueOnce(
      new Response(null, { status: 503, headers: { "Retry-After": "60" } }),
    );
  const sync = followCatalog({
    directory: temp(),
    publish: vi.fn(),
    log: vi.fn(),
    request,
  });
  try {
    await sync.ready;
    await vi.advanceTimersByTimeAsync(59_999);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    sync.dispose();
  }
});
