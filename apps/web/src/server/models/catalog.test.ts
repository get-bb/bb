import { afterEach, describe, expect, it, vi } from "vitest";
import { serveCatalog } from "./serve";
import { generateCatalog, latestCatalog } from "./upstream";
import { edits } from "./extra-models";

const original = {
  provider: "anthropic",
  api: "anthropic-messages",
  type: "chat",
  id: "base",
  name: "Base",
  reasoning: true,
  input: ["text"],
  cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  maxTokens: 8192,
  contextWindow: 200000,
  baseUrl: "https://example.com",
  headers: { "X-Test": "local" },
  compat: { forceAdaptiveThinking: true },
};

describe("Pi catalog projection", () => {
  it("only groups compatible chat models and keeps transport settings out of the manifest", () => {
    const catalog = generateCatalog(
      "1.2.3",
      [
        {
          api: {
            original,
            twin: { ...original, id: "twin" },
            other: { ...original, id: "other", compat: {} },
            image: { type: "image" },
          },
        },
      ],
      {
        extraModels: [
          {
            provider: "anthropic",
            extends: "base",
            id: "early",
            name: "Early",
          },
          {
            provider: "anthropic",
            extends: "gone",
            id: "base",
            name: "Ignore stale extra",
          },
        ],
        overrides: [
          {
            provider: "anthropic",
            id: "early",
            changes: { contextWindow: 300000 },
          },
        ],
        disabledModels: [{ provider: "anthropic", id: "other" }],
      },
    );
    expect(catalog.groups.map((g) => g.models.map((m) => m.id))).toEqual([
      ["base", "twin", "early"],
      ["other"],
    ]);
    expect(catalog.groups[0]?.models[0]?.name).toBe("Base");
    expect(catalog.groups[0]?.models[2]).toMatchObject({
      name: "Early",
      contextWindow: 300000,
      maxTokens: 8192,
    });
    expect(JSON.stringify(catalog)).not.toMatch(
      /baseUrl|headers|compat|example.com/u,
    );
    expect(catalog.disabled).toEqual([{ provider: "anthropic", id: "other" }]);
  });
  it("rejects broken or duplicate model data rather than publishing a partial update", () => {
    for (const bad of [
      { ...original, maxTokens: -1 },
      { ...original, id: "../bad" },
      original,
    ]) {
      expect(() =>
        generateCatalog("1.2.3", [{ api: { original, bad } }], edits),
      ).toThrow();
    }
  });
  it("checks the npm version first and verifies integrity before reading any archive", async () => {
    const request = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith("latest")
        ? Response.json({
            version: "1.2.3",
            name: "@earendil-works/pi-ai",
            dist: {
              integrity: "sha512-" + "A".repeat(86) + "==",
              tarball: "https://not-npm.invalid",
            },
          })
        : new Response("wrong archive"),
    );
    expect(await latestCatalog("1.2.3", edits, request)).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
    await expect(latestCatalog(undefined, edits, request)).rejects.toThrow(
      "integrity",
    );
    expect(request.mock.calls.at(-1)?.[0]).toBe(
      "https://registry.npmjs.org/@earendil-works/pi-ai/-/pi-ai-1.2.3.tgz",
    );
  });
});

function storage() {
  const objects = new Map<string, { body: string; etag: string }>();
  return {
    async get(key: string) {
      const value = objects.get(key);
      return value
        ? { ...value, json: async () => JSON.parse(value.body) }
        : null;
    },
    async put(key: string, body: string, options?: R2PutOptions) {
      const old = objects.get(key);
      const condition = options?.onlyIf;
      if (condition && !(condition instanceof Headers)) {
        if (condition.etagMatches && condition.etagMatches !== old?.etag)
          return null;
        if (condition.etagDoesNotMatch === "*" && old) return null;
      }
      const value = { body, etag: crypto.randomUUID() };
      objects.set(key, value);
      return value;
    },
  } as unknown as R2Bucket;
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("serves stale while only one request refreshes and preserves the snapshot on failure", async () => {
  vi.useFakeTimers();
  const bucket = storage();
  const tasks: Promise<unknown>[] = [];
  const load = vi.fn(async () => ({ body: "one", version: "1.0.0" }));
  const get = (headers?: Record<string, string>) =>
    serveCatalog(
      new Request("https://getbb.app/models/v1/catalog.json", { headers }),
      bucket,
      {
        waitUntil(task) {
          tasks.push(task);
        },
      },
      load,
    );
  const initial = await get();
  expect(await initial.text()).toBe("one");
  const conditional = { "If-None-Match": initial.headers.get("etag")! };
  expect((await get(conditional)).status).toBe(304);
  expect(load).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(16 * 60_000);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  load.mockRejectedValueOnce(new Error("offline"));
  const stale = await Promise.all([get(), get(), get()]);
  expect(await Promise.all(stale.map((response) => response.text()))).toEqual([
    "one",
    "one",
    "one",
  ]);
  await Promise.all(tasks);
  expect(load).toHaveBeenCalledTimes(2);
  expect((await get(conditional)).status).toBe(304);
  expect(load).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(61_000);
  load.mockResolvedValueOnce({ body: "two", version: "1.1.0" });
  expect((await get(conditional)).status).toBe(304);
  await Promise.all(tasks);
  expect(await (await get(conditional)).text()).toBe("two");
  expect(load).toHaveBeenLastCalledWith("1.0.0", edits);
});
