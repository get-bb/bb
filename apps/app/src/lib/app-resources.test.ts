import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { makeHost, makeEnvironment } from "@bb/test-helpers/domain-fixtures";
import { makeProjectResponse } from "@/test/fixtures/projects";
import {
  hostsQueryKey,
  projectsQueryKey,
  environmentQueryKey,
} from "@/hooks/queries/query-keys";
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

it("observes the existing environment detail and cancels an outstanding request on final release", async () => {
  const client = new QueryClient();
  const scope = new AbortController();
  const watch = vi.spyOn(wsManager, "subscribe").mockImplementation(() => {});
  const off = vi.spyOn(wsManager, "unsubscribe").mockImplementation(() => {});
  const get = vi
    .spyOn(sdk.environments, "get")
    .mockImplementation(() => new Promise(() => {}));
  const environments = createAppResources(client, scope.signal)[
    "@bb/environments"
  ];
  const id = "env";
  const key = environmentQueryKey(id);
  const store = environments.byId(id).observe();
  const release = store.subscribe(vi.fn());
  expect(watch).toHaveBeenCalledExactlyOnceWith({
    kind: "environment-detail",
    environmentId: id,
  });
  const signal = get.mock.calls[0]?.[0].signal;
  expect(signal?.aborted).toBe(false);
  release();
  expect(signal?.aborted).toBe(true);
  client.setQueryData(key, makeEnvironment({ id, path: "/first" }));
  const update = vi.fn();
  const releaseAgain = store.subscribe(update);
  expect(store.getSnapshot().data?.path).toBe("/first");
  client.setQueryData(key, makeEnvironment({ id, path: "/next" }));
  expect(store.getSnapshot().data?.path).toBe("/next");
  expect(update).toHaveBeenCalledOnce();
  releaseAgain();
  expect(off).toHaveBeenCalledTimes(2);
  client.clear();
});

it("observes project-list changes including the personal project without a private cache", async () => {
  const client = new QueryClient();
  const scope = new AbortController();
  const watch = vi.spyOn(wsManager, "subscribe").mockImplementation(() => {});
  const off = vi.spyOn(wsManager, "unsubscribe").mockImplementation(() => {});
  const project = makeProjectResponse({
    id: "personal",
    kind: "personal",
    name: "Personal",
  });
  const list = vi.spyOn(sdk.projects, "list").mockResolvedValue([project]);
  const ref = createAppResources(client, scope.signal)["@bb/projects"].byId(
    project.id,
  );
  const store = ref.observe();
  expect(list).not.toHaveBeenCalled();
  const release = store.subscribe(vi.fn());
  await vi.waitFor(() =>
    expect(store.getSnapshot().data?.name).toBe("Personal"),
  );
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({ includePersonal: true }),
  );
  expect(watch).toHaveBeenCalledExactlyOnceWith({ kind: "project-list" });
  client.setQueryData(projectsQueryKey(), [{ ...project, name: "Edited" }]);
  expect(store.getSnapshot().data?.name).toBe("Edited");
  client.setQueryData(projectsQueryKey(), []);
  expect(store.getSnapshot().status).toBe("notFound");
  release();
  expect(off).toHaveBeenCalledOnce();
  client.clear();
});
