import Database from "better-sqlite3";
import type { TerminalRecord } from "@get-bb/plugin/experimental";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createTerminalStore,
  migrations,
  type TerminalStore,
} from "./store.js";

const size = { cols: 80, rows: 24 };

describe("terminal store", () => {
  let store: TerminalStore;
  let now = 0;

  function add(
    terminalId: string,
    place: { threadId?: string; environmentId?: string; cwd?: string } = {},
  ) {
    now += 1;
    return store.create(
      {
        terminalId,
        threadId: place.threadId ?? null,
        environmentId: place.environmentId ?? null,
        hostId: "host",
        connectionId: "connection",
        cwd: place.cwd ?? "/tmp",
      },
      terminalId,
      size,
    );
  }
  const end = { reason: "user", exitCode: 0 } as const;
  const ids = (terminals: readonly TerminalRecord[]) =>
    terminals.map(({ id }) => id);

  beforeEach(() => {
    now = 100;
    const db = new Database(":memory:");
    for (const statement of migrations) db.exec(statement);
    store = createTerminalStore(db, () => now);
  });

  it("lists the open terminals of one place and counts what it had", () => {
    add("thread", { threadId: "t", environmentId: "e" });
    add("environment", { environmentId: "e" });
    add("home", { cwd: "~" });
    add("folder", { cwd: "/src" });
    store.exit("thread", end);
    store.exit("folder", end);

    const thread = { kind: "thread", threadId: "t" } as const;
    const environment = { kind: "environment", environmentId: "e" } as const;
    const host = { kind: "host_path", hostId: "host" } as const;
    expect(ids(store.list(thread))).toEqual([]);
    expect(store.count(thread)).toBe(1);
    expect(ids(store.list(environment))).toEqual(["environment"]);
    expect(store.count(environment)).toBe(1);
    expect(ids(store.list(host))).toEqual(["home"]);
    expect(store.count({ ...host, cwd: "/src" })).toBe(0);
    expect(store.count({ ...host, cwd: null })).toBe(1);
    expect(ids(store.open())).toEqual(["environment", "home"]);
  });

  it("starts, resumes and types only in the state that allows it", () => {
    const started = { ...size, cwd: "/tmp", title: "zsh" };
    add("a");
    expect(store.started("a", "other", started)).toBeNull();
    expect(store.started("a", "connection", started)).toMatchObject({
      status: "running",
      title: "zsh",
    });
    expect(store.type("a")).toMatchObject({ lastUserInputAt: now });
    expect(store.type("a")).toBeNull();
    expect(store.resize("a", size)).toBeNull();
    expect(store.lose("a")).toMatchObject({
      status: "disconnected",
      connectionId: "connection",
    });
    expect(store.resume("a", "next")).toMatchObject({
      status: "running",
      connectionId: "next",
    });
    expect(store.exit("a", end)).toMatchObject({ connectionId: null });
    expect(
      store.exit("a", { reason: "thread-deleted", exitCode: 1 }),
    ).toBeNull();
    expect(store.resume("a", "next")).toBeNull();

    add("b");
    expect(store.lose("b")).toMatchObject({ connectionId: null });
    expect(store.started("b", "connection", started)).toBeNull();
  });

  it("imports only what changed after the last import, and never an older copy", () => {
    const old = (id: string, updatedAt: number, title = id) => ({
      ...add(id),
      title,
      updatedAt,
    });
    const asked: number[] = [];
    const from = (...terminals: TerminalRecord[]) =>
      store.import((since) => {
        asked.push(since);
        return terminals;
      });
    expect(from(old("a", 500), old("b", 700))).toBe(2);
    now = 900;
    store.rename("a", "mine");
    expect(from({ ...old("c", 800), id: "a", title: "stale" })).toBe(1);
    expect(store.find("a")).toMatchObject({ title: "mine" });
    expect(from()).toBe(0);
    from();
    expect(asked).toEqual([0, 700, 800, 800]);
  });

  it("remembers the newest update in a large import regardless of order", () => {
    const seed = add("seed");
    const history = Array.from({ length: 160_000 }, (_, index) => ({
      ...seed,
      id: String(index),
      updatedAt: index === 1 ? 500_000 : now + index,
    }));

    expect(store.import(() => history)).toBe(history.length);
    expect(store.count({ kind: "host_path", hostId: "host" })).toBe(
      history.length + 1,
    );
    store.import((since) => {
      expect(since).toBe(500_000);
      return [];
    });
  });

  it("forgets ended terminals, by what was deleted or by age", () => {
    add("a", { threadId: "t" });
    add("b", { threadId: "t" });
    add("c");
    store.exit("a", end);
    store.exit("c", end);
    store.forget({ threadId: "t" });
    expect(ids(store.all())).toEqual(["b", "c"]);
    expect(store.prune(now)).toBe(0);
    expect(store.prune(now + 1)).toBe(1);
    expect(ids(store.all())).toEqual(["b"]);
  });
});
