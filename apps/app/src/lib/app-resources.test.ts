import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { hostsQueryKey } from "@/hooks/queries/query-keys";
import { createAppResources } from "./app-resources";
import { sdk } from "./sdk";
import { wsManager } from "./ws";

afterEach(() => vi.restoreAllMocks());
it("uses one host list watch, filters unrelated changes and releases on unload", async () => {
  const client = new QueryClient();
  const scope = new AbortController();
  const watch = vi.spyOn(wsManager, "subscribe").mockImplementation(() => {});
  const off = vi.spyOn(wsManager, "unsubscribe").mockImplementation(() => {});
  const host = makeHost({ id: "h", name: "Desktop" });
  const list = vi.spyOn(sdk.hosts, "list").mockResolvedValue([host]);
  const hosts = createAppResources(client, scope.signal)["@bb/hosts"];
  const store = hosts.byId("h").observe();
  const other = hosts.byId("h").observe();
  expect(store.getSnapshot().status).toBe("loading");
  expect(list).not.toHaveBeenCalled();
  const update = vi.fn();
  const release = store.subscribe(update);
  const releaseOther = other.subscribe(update);
  await vi.waitFor(() =>
    expect(store.getSnapshot().data?.name).toBe("Desktop"),
  );
  expect(store.getSnapshot()).toBe(other.getSnapshot());
  expect(list).toHaveBeenCalledOnce();
  expect(watch).toHaveBeenCalledExactlyOnceWith({ kind: "host-list" });
  release();
  expect(off).not.toHaveBeenCalled();
  update.mockClear();
  client.setQueryData(hostsQueryKey(false), [host, makeHost({ id: "other" })]);
  expect(update).not.toHaveBeenCalled();
  client.setQueryData(hostsQueryKey(false), []);
  expect(update).toHaveBeenCalledOnce();
  expect(other.getSnapshot().status).toBe("notFound");
  scope.abort();
  releaseOther();
  expect(off).toHaveBeenCalledExactlyOnceWith({ kind: "host-list" });
  expect(store.getSnapshot().status).toBe("loading");
  client.clear();
});
