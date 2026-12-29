import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  boundedBytes,
  catalogPath,
  catalogSchema,
  maxCatalogBytes,
  type Catalog,
} from "@bb/model-catalog";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { Provider } from "@earendil-works/pi-ai/models";
import { z } from "zod";
import { ACCOUNT_POOL_PROVIDER } from "./sign-ins/account-pool.js";

const url = "https://getbb.app" + catalogPath;
const cachedSchema = z.object({
  etag: z.string().max(128),
  catalog: catalogSchema,
});

function upstream(id: string) {
  if (id === ACCOUNT_POOL_PROVIDER.claude) return "anthropic";
  if (id === ACCOUNT_POOL_PROVIDER.codex) return "openai-codex";
  return id;
}

function merge(provider: Provider, catalog: Catalog) {
  const source = upstream(provider.id);
  const originals = new Map(
    provider.getModels().map((model) => [model.id, model]),
  );
  const result = new Map(originals);
  for (const group of catalog.groups) {
    if (group.provider !== source) continue;
    const sibling = group.models
      .map((item) => originals.get(item.id))
      .find((m) => m?.api === group.api);
    for (const item of group.models) {
      const base = originals.get(item.id) ?? sibling;
      if (!base || base.api !== group.api) continue;
      result.set(item.id, {
        ...base,
        ...item,
        thinkingLevelMap: item.thinkingLevelMap,
      });
    }
  }
  for (const item of catalog.disabled)
    if (item.provider === source) result.delete(item.id);
  return [...result.values()];
}

export function liveCatalog() {
  const updates: ((value: Catalog) => void)[] = [];
  function wrap(provider: Provider): Provider {
    if (provider.refreshModels) return provider;
    let models: Model<Api>[] | undefined;
    updates.push((value) => {
      models = merge(provider, value);
    });
    return {
      ...provider,
      getModels: () => models ?? provider.getModels(),
      getAllModels: () =>
        models
          ? [
              ...models,
              ...(provider.getAllModels?.() ?? []).filter(
                (m) => m.type && m.type !== "chat",
              ),
            ]
          : (provider.getAllModels?.() ?? provider.getModels()),
    };
  }
  return {
    wrap,
    replace(value: Catalog) {
      for (const update of updates) update(value);
    },
  };
}

export function followCatalog(args: {
  directory: string;
  publish: (value: Catalog) => void;
  log: (message: string, error: unknown) => void;
  request?: typeof fetch;
}) {
  const path = join(args.directory, "model-catalog-v1.json");
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let etag = "";
  const apply = (value: z.infer<typeof cachedSchema>) => {
    if (stop.signal.aborted) return;
    args.publish(value.catalog);
    etag = value.etag;
  };
  async function refresh() {
    if (stop.signal.aborted) return;
    let delayMs = (27 + Math.random() * 6) * 60_000;
    try {
      const response = await (args.request ?? fetch)(url, {
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(20_000)]),
        redirect: "error",
        headers: etag ? { "If-None-Match": etag } : {},
      });
      if (response.status === 304) return;
      if (
        response.status === 503 &&
        response.headers.get("retry-after") === "60"
      ) {
        delayMs = 60_000 + Math.random() * 15_000;
        await response.body?.cancel();
        return;
      }
      const body = await boundedBytes(response, maxCatalogBytes);
      const value = cachedSchema.parse({
        etag: response.headers.get("etag") ?? "",
        catalog: JSON.parse(new TextDecoder().decode(body)),
      });
      if (stop.signal.aborted) return;
      apply(value);
      await mkdir(args.directory, { recursive: true });
      const tmp = path + "." + randomUUID();
      try {
        await writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
        await rename(tmp, path);
      } finally {
        await rm(tmp, { force: true });
      }
    } catch (err) {
      if (!stop.signal.aborted)
        args.log("Could not refresh the bb model catalog", err);
    } finally {
      if (!stop.signal.aborted) {
        timer = setTimeout(() => void refresh(), delayMs);
        timer.unref();
      }
    }
  }
  async function start() {
    try {
      const data = await readFile(path, "utf8");
      apply(cachedSchema.parse(JSON.parse(data)));
    } catch (err) {
      if (!(err instanceof Error && "code" in err && err.code === "ENOENT"))
        args.log("Ignoring unreadable bb model cache", err);
    }
    await refresh();
  }
  const ready = start();
  return {
    ready,
    dispose() {
      stop.abort();
      clearTimeout(timer);
    },
  };
}
