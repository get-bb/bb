import { ACCESS_MIGRATIONS } from "./access.js";
import { createFakePluginHost } from "@get-bb/plugin/bb-only/testing";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  ConnectionError,
  MIGRATIONS,
  createConnectionStore,
  suggestSlug,
} from "./connections.js";
import { createSecretBox } from "./secrets.js";

const hosts: ReturnType<typeof createFakePluginHost>[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

function open(key = randomBytes(32)) {
  const host = createFakePluginHost({ pluginId: "bb--mcp-gateway" });
  hosts.push(host);
  const db = host.bb.storage.database();
  host.bb.storage.migrate(db, [...MIGRATIONS, ...ACCESS_MIGRATIONS]);
  return { db, store: createConnectionStore(db, createSecretBox(key)), key };
}

describe("connection store", () => {
  it("keeps header values sealed and never returns them with a connection", () => {
    const { db, store } = open();
    const added = store.add({
      name: "Linear",
      url: "https://mcp.linear.app/mcp",
      headers: { Authorization: "Bearer lin_secret", "X-Team": "eng" },
    });
    expect(added).toMatchObject({ slug: "linear", enabled: true, era: "auto" });
    expect(added.headerNames).toEqual(["Authorization", "X-Team"]);
    expect(JSON.stringify(store.list())).not.toContain("lin_secret");
    expect(
      JSON.stringify(db.prepare("SELECT * FROM connections").all()),
    ).not.toContain("lin_secret");
    expect(store.resolve(added.id)?.headers).toEqual({
      Authorization: "Bearer lin_secret",
      "X-Team": "eng",
    });
  });

  it("gives every connection its own short name", () => {
    const { store } = open();
    const first = store.add({
      name: "Linear",
      url: "https://mcp.linear.app/mcp",
    });
    const second = store.add({
      name: "Linear",
      url: "https://mcp.linear.app/sse",
    });
    expect([first.slug, second.slug]).toEqual(["linear", "linear_2"]);
    expect(() =>
      store.add({ name: "Other", slug: "linear", url: "https://x.test/mcp" }),
    ).toThrow(ConnectionError);
    expect(store.find("linear_2")?.id).toBe(second.id);
    expect(store.find(first.id)?.slug).toBe("linear");
  });

  it("refuses names, addresses and headers that would break the gateway", () => {
    const { store } = open();
    const add = (input: Parameters<typeof store.add>[0]) => () =>
      store.add(input);
    expect(
      add({ name: "x", slug: "has__double", url: "https://x.test/mcp" }),
    ).toThrow();
    expect(
      add({ name: "x", slug: "Upper", url: "https://x.test/mcp" }),
    ).toThrow();
    expect(add({ name: "x", url: "ftp://x.test/mcp" })).toThrow();
    expect(add({ name: "x", url: "https://user:pass@x.test/mcp" })).toThrow();
    expect(
      add({
        name: "x",
        url: "https://x.test/mcp",
        headers: { "Mcp-Session-Id": "1" },
      }),
    ).toThrow();
    expect(
      add({
        name: "x",
        url: "https://x.test/mcp",
        headers: { "Mcp-Param-Region": "1" },
      }),
    ).toThrow();
    expect(
      add({
        name: "x",
        url: "https://x.test/mcp",
        headers: { "bad name": "1" },
      }),
    ).toThrow();
    expect(store.list()).toEqual([]);
  });

  it("updates, disables and removes", () => {
    const { store } = open();
    const added = store.add({
      name: "Docs",
      url: "https://docs.test/mcp",
      headers: { "X-Key": "one" },
    });

    store.update(added.id, { name: "Docs 2", enabled: false });
    expect(store.resolve(added.id)).toMatchObject({
      name: "Docs 2",
      enabled: false,
      headers: { "X-Key": "one" },
    });
    expect(store.listEnabled()).toEqual([]);
    store.update(added.id, { headers: {}, enabled: true });
    expect(store.resolve(added.id)).toMatchObject({
      headers: {},
      headerNames: [],
    });
    expect(store.listEnabled().map((entry) => entry.slug)).toEqual(["docs"]);
    store.remove(added.id);
    expect(store.find(added.id)).toBeNull();
    expect(() => store.remove(added.id)).toThrow(ConnectionError);
    expect(() => store.update(added.id, { name: "x" })).toThrow(
      ConnectionError,
    );
  });

  it("says so when stored headers cannot be opened with the current key", () => {
    const { db, store } = open();
    const added = store.add({
      name: "Docs",
      url: "https://docs.test/mcp",
      headers: { "X-Key": "one" },
    });
    const other = createConnectionStore(db, createSecretBox(randomBytes(32)));
    expect(() => other.resolve(added.id)).toThrow(/cannot be read/u);

    expect(other.list().map((entry) => entry.slug)).toEqual(["docs"]);
  });

  it("suggests a short name from the name or the host", () => {
    expect(suggestSlug("Linear", "https://mcp.linear.app/mcp")).toBe("linear");
    expect(suggestSlug("My  Server!", "https://x.test")).toBe("my_server");
    expect(suggestSlug("123", "https://mcp.sentry.dev/mcp")).toBe("sentry");
    expect(suggestSlug("!!!", "http://127.0.0.1:3845/mcp")).toBe("server");
  });
});
