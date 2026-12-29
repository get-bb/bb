// @vitest-environment jsdom
import { readTag } from "../../internal/read-tags.js";
import { memo, useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { invalidateTags, pluginTagScope } from "@bb/query-tags";
import {
  createRpcQueryHooks,
  RPC_READ_TIMEOUT_MS,
  watchRpcStream,
  type RpcQueryHost,
} from "../../internal/rpc-query-host.js";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  useRpc,
  experimental_useRpcKeyedQuery,
  experimental_useRpcQuery,
  experimental_useRpcMutation,
} from "../../app.js";
import {
  defineRpcContract,
  experimental_PluginRpcRefusal,
  experimental_PluginRpcCallError,
} from "../../rpc-contract.js";
import { renderSlot } from "../app.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("tracks RPC refresh scopes without scanning the cache on unrelated updates", () => {
  vi.useFakeTimers();
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: (key) => "custom:" + JSON.stringify(key) },
    },
  });
  const cache = queryClient.getQueryCache();
  const hooks = createRpcQueryHooks(() => ({
    pluginId: "demo",
    queryClient,
    call: vi.fn(),
    subscribe: vi.fn(),
  }));
  const read = { pluginId: "demo", method: "items", input: { keys: ["a"] } };
  const view = renderHook(() => [
    hooks.experimental_useRpcRefresh(read).isRefreshing,
    hooks.experimental_useRpcRefresh({ ...read, keyed: true }).isRefreshing,
    hooks.experimental_useRpcRefresh().isRefreshing,
  ]);
  const scans = vi.spyOn(cache, "findAll");
  function update(
    pluginId: string,
    input: object,
    fetchStatus: "fetching" | "idle",
  ) {
    act(() => {
      const queryKey = ["plugin-rpc", pluginId, read.method, input];
      cache
        .build(queryClient, queryClient.defaultQueryOptions({ queryKey }))
        .setState({ fetchStatus });
      vi.advanceTimersByTime(1);
    });
  }
  update("other", read.input, "fetching");
  expect(view.result.current).toEqual([false, false, false]);
  expect(scans).not.toHaveBeenCalled();

  update("demo", { keys: ["b"] }, "fetching");
  expect(view.result.current).toEqual([false, false, true]);
  scans.mockClear();
  update("demo", { keyed: true }, "fetching");
  expect(view.result.current).toEqual([false, true, true]);
  update("demo", read.input, "fetching");
  expect(view.result.current).toEqual([true, true, true]);
  update("demo", { keyed: true }, "idle");
  expect(view.result.current).toEqual([true, true, true]);
  update("demo", read.input, "idle");
  expect(view.result.current).toEqual([false, false, true]);
  expect(scans.mock.calls.some(([filter]) => filter?.exact)).toBe(false);
  update("demo", { keys: ["b"] }, "idle");
  expect(view.result.current).toEqual([false, false, false]);
});

it("updates selected load state without rendering unchanged rows again", async () => {
  const rendered = vi.fn();
  const Rows = memo(({ values }: { values: Record<string, number> }) => {
    rendered();
    return (
      <p>
        {Object.entries(values)
          .map(([key, value]) => `${key}:${value}`)
          .join(",")}
      </p>
    );
  });
  const select = (rows: Record<string, number>) => ({
    values: Object.fromEntries(
      Object.entries(rows).filter(([, value]) => value > 0),
    ),
    loaded: Object.keys(rows).length,
  });
  function Probe({ keys }: { keys: string[] }) {
    const query = experimental_useRpcKeyedQuery({
      contract,
      method: "rows",
      keys,
      select,
    });
    return (
      <>
        <Rows values={query.data?.values ?? {}} />
        <output>{query.data?.loaded ?? 0} loaded</output>
      </>
    );
  }
  const contract = defineRpcContract({
    rows: {
      input: z.object({ keys: z.array(z.string()) }),
      output: z.record(z.string(), z.number()),
      keyTags: (key) => [key],
    },
  });
  let release!: (rows: Record<string, number>) => void;
  const next = new Promise<Record<string, number>>((resolve) => {
    release = resolve;
  });
  const slot = renderSlot<{ keys: string[] }, typeof contract>(
    { component: Probe },
    { keys: ["a"] },
    {
      experimental_rpcContract: contract,
      rpc: { rows: ({ keys }) => (keys.includes("b") ? next : { a: 1 }) },
    },
  );
  await slot.findByText("a:1");
  const count = rendered.mock.calls.length;
  slot.rerender(<Probe keys={["a", "b"]} />);
  expect(rendered).toHaveBeenCalledTimes(count);
  await act(async () => {
    release({ b: 0 });
  });
  await slot.findByText("2 loaded");
  expect(rendered).toHaveBeenCalledTimes(count);
});

it.each(["success", "write-failure", "read-failure", "refusal"] as const)(
  "shares plain and keyed optimistic updates through the public hook (%s)",
  { timeout: 20_000 },
  async (outcome) => {
    const contract = defineRpcContract({
      detail: {
        input: z.object({ id: z.string() }),
        output: z.number(),
        tags: () => ["row:a"],
      },
      rows: {
        input: z.object({ keys: z.array(z.string()) }),
        output: z.record(z.string(), z.number()),
        keyTags: (key) => [`row:${key}`],
      },
      save: {
        input: z.number(),
        output: z.number(),
      },
    });
    let release!: () => void;
    const write = new Promise<void>((resolve) => {
      release = resolve;
    });
    let server = 1;
    let offline = false;
    const seen: number[] = [];
    function Reader({ name }: { name: string }) {
      const detail = experimental_useRpcQuery({
        contract,
        method: "detail",
        input: { id: "a" },
      });
      const rows = experimental_useRpcKeyedQuery({
        contract,
        method: "rows",
        keys: ["a"],
      });
      if (name === "one" && detail.data !== undefined) seen.push(detail.data);
      return (
        <>
          <output>
            {name}:{detail.data}/{rows.data?.a}
          </output>
          {name === "one" && detail.error && <p>{detail.error.message}</p>}
        </>
      );
    }
    function Probe() {
      const [acknowledged, setAcknowledged] = useState(false);
      const mutation = experimental_useRpcMutation({
        contract,
        method: "save",
        optimistic: (value, cache) => {
          cache.update("detail", { id: "a" }, () => value);
          cache.updateKey("rows", "a", () => value);
        },
      });
      return (
        <>
          <Reader name="one" />
          <Reader name="two" />
          <button
            onClick={() => {
              void mutation
                .mutate(2)
                .then(() => setAcknowledged(true))
                .catch((error: unknown) => {
                  expect(error).toBeInstanceOf(experimental_PluginRpcCallError);
                });
            }}
          >
            Save
          </button>
          <output>
            {acknowledged ? "acknowledged" : "waiting"}:
            {mutation.isPending ? "pending" : "idle"}:
            {mutation.pendingInputs.length}
          </output>
          {mutation.error && (
            <p data-code={mutation.error.code}>{mutation.error.message}</p>
          )}
        </>
      );
    }
    const slot = renderSlot<Record<string, never>, typeof contract>(
      { component: Probe },
      {},
      {
        experimental_rpcContract: contract,
        rpc: {
          detail: async () => {
            if (offline) throw new Error("read offline");
            return server;
          },
          rows: async ({ keys }) => {
            if (offline) throw new Error("read offline");
            return Object.fromEntries(keys.map((key) => [key, server]));
          },
          save: async () => {
            await write;
            if (outcome === "write-failure") throw new Error("write offline");
            if (outcome === "refusal")
              throw new experimental_PluginRpcRefusal({
                code: "conflict",
                message: "Changed elsewhere",
              });
            server = 3;
            offline = outcome === "read-failure";
            return server;
          },
        },
      },
    );
    await slot.findByText("one:1/1");
    seen.length = 0;
    fireEvent.click(slot.getByText("Save"));
    expect(slot.getByText("one:2/2")).toBeTruthy();
    expect(slot.getByText("two:2/2")).toBeTruthy();
    await slot.experimental_invalidateRpc(["row:a"]);
    expect(slot.getByText("one:2/2")).toBeTruthy();
    await act(async () => {
      release();
    });
    if (outcome === "success") {
      await slot.findByText("acknowledged:idle:0");
      expect(slot.getByText("one:2/2")).toBeTruthy();
      expect(slot.getByText("two:2/2")).toBeTruthy();
      await slot.experimental_invalidateRpc(["row:a"]);
      await slot.findByText("one:3/3");
      expect(seen.every((value) => value === 2 || value === 3)).toBe(true);
      expect(slot.getByText("two:3/3")).toBeTruthy();
    } else if (outcome === "write-failure" || outcome === "refusal") {
      await slot.findByText(
        outcome === "refusal" ? "Changed elsewhere" : "write offline",
      );
      if (outcome === "refusal")
        expect(
          slot.getByText("Changed elsewhere").getAttribute("data-code"),
        ).toBe("conflict");
      expect(slot.getByText("one:1/1")).toBeTruthy();
      expect(slot.getByText("two:1/1")).toBeTruthy();
    } else {
      await slot.findByText("acknowledged:idle:0");
      await slot.experimental_invalidateRpc(["row:a"]);
      await slot.findByText("read offline", {}, { timeout: 10_000 });
      expect(slot.getByText("one:2/2")).toBeTruthy();
      expect(slot.getByText("two:2/2")).toBeTruthy();
      offline = false;
      await slot.experimental_invalidateRpc(["row:a"]);
      await slot.findByText("one:3/3");
      expect(slot.queryByText("read offline")).toBeNull();
    }
  },
);

it(
  "exposes refusal codes and issues through plain, keyed and imperative reads",
  { timeout: 20_000 },
  async () => {
    const contract = defineRpcContract({
      detail: { input: z.null(), output: z.number() },
      rows: {
        input: z.object({ keys: z.array(z.string()) }),
        output: z.record(z.string(), z.number()),
      },
    });
    function Probe() {
      const plain = experimental_useRpcQuery({
        contract,
        method: "detail",
        input: null,
      });
      const keyed = experimental_useRpcKeyedQuery({
        contract,
        method: "rows",
        keys: ["a"],
      });
      const rpc = useRpc();
      const [error, setError] =
        useState<experimental_PluginRpcCallError | null>(null);
      return (
        <>
          {[plain.error, keyed.error, error].map(
            (failure, index) =>
              failure && (
                <output key={index}>
                  {index}:{failure.code}:{failure.message}:
                  {failure.issues?.[0]?.message}:
                  {failure.issues?.[0]?.path?.join(".")}
                </output>
              ),
          )}
          <button
            onClick={() => {
              void rpc.call("detail").catch((failure: unknown) => {
                expect(failure).toBeInstanceOf(experimental_PluginRpcCallError);
                if (failure instanceof experimental_PluginRpcCallError)
                  setError(failure);
              });
            }}
          >
            Read
          </button>
        </>
      );
    }
    const refuse = () => {
      throw new experimental_PluginRpcRefusal({
        code: "not_found",
        message: "Gone",
        issues: [{ path: ["id"], message: "Missing" }],
      });
    };
    vi.useFakeTimers();
    const slot = renderSlot(
      { component: Probe },
      {},
      { rpc: { detail: refuse, rows: refuse } },
    );
    fireEvent.click(slot.getByText("Read"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    vi.useRealTimers();
    for (const index of [0, 1, 2]) {
      await slot.findByText(
        `${index}:not_found:Gone:Missing:id`,
        {},
        { timeout: 10_000 },
      );
    }
  },
);
it("targets ordinary and keyed V1 hooks by the same exact identity as a state watch", async () => {
  const queryClient = new QueryClient();
  const contract = defineRpcContract({
    rows: {
      input: z.object({ keys: z.array(z.string()) }),
      output: z.record(z.string(), z.number()),
      keyTags: () => ["shared"],
    },
    value: { input: z.string(), output: z.string(), tags: () => ["shared"] },
  });
  const call = vi.fn(async (_id: string, method: string, input: unknown) => {
    if (method === "value") return input;
    return Object.fromEntries(
      (input as { keys: string[] }).keys.map((k) => [k, 1]),
    );
  });
  const host = {
    queryClient,
    pluginId: "owner",
    subscribe: () => () => {},
    call,
  };
  const hooks = createRpcQueryHooks(() => host);
  const observer = renderHook(() => [
    hooks.experimental_useRpcQuery({ contract, method: "value", input: "x" })
      .data,
    hooks.experimental_useRpcQuery({ contract, method: "value", input: "y" })
      .data,
    hooks.experimental_useRpcKeyedQuery({
      contract,
      method: "rows",
      keys: ["a", "b"],
    }).data,
  ]);
  try {
    await waitFor(() =>
      expect(observer.result.current).toEqual(["x", "y", { a: 1, b: 1 }]),
    );
    call.mockClear();
    await act(() =>
      invalidateTags(queryClient, pluginTagScope("owner"), [
        readTag("value", "x"),
        readTag("rows", "b"),
      ]),
    );
    expect(call.mock.calls.map(([, method, input]) => [method, input])).toEqual(
      [
        ["value", "x"],
        ["rows", { keys: ["b"] }],
      ],
    );
  } finally {
    observer.unmount();
    queryClient.clear();
  }
});

it("retains plain and keyed watched reads until their consumers disable them", async () => {
  const client = new QueryClient();
  const releases: ReturnType<typeof vi.fn>[] = [];
  const watch = vi.fn(() => {
    const release = vi.fn();
    releases.push(release);
    return release;
  });
  const host = {
    pluginId: "demo",
    queryClient: client,
    subscribe: () => () => {},
    watch,
    call: async (_plugin: string, method: string) =>
      method === "rows" ? { a: 1, b: 2 } : { ready: true },
  };
  const contract = defineRpcContract({
    read: {
      input: z.object({ v: z.number() }),
      output: z.object({ ready: z.boolean() }),
    },
    rows: {
      input: z.object({ keys: z.array(z.string()) }),
      output: z.record(z.string(), z.number()),
    },
  });
  const hooks = createRpcQueryHooks(() => host);
  const probe = renderHook(
    ({ enabled }) => {
      const plain = hooks.experimental_useRpcQuery({
        contract,
        method: "read",
        input: { v: 1 },
        enabled,
      });
      hooks.experimental_useRpcKeyedQuery({
        contract,
        method: "rows",
        keys: ["a", "b"],
        enabled,
      });
      return plain;
    },
    { initialProps: { enabled: true } },
  );
  try {
    await waitFor(() => expect(watch).toHaveBeenCalledTimes(3));
    expect(watch.mock.calls).toEqual(
      expect.arrayContaining([
        ["demo", "read", { input: { v: 1 } }],
        ["demo", "rows", { key: "a" }],
        ["demo", "rows", { key: "b" }],
      ]),
    );
    expect(probe.result.current.data).toEqual({ ready: true });
    probe.rerender({ enabled: false });
    for (const release of releases) expect(release).toHaveBeenCalledOnce();
  } finally {
    probe.unmount();
    client.clear();
  }
});

it("watches each keyed row once while held, releasing only keys that leave", async () => {
  const client = new QueryClient();
  const active = new Map<string, number>();
  const watch = vi.fn(
    (_plugin: string, _method: string, read: { key: string } | object) => {
      const key = "key" in read ? read.key : "";
      active.set(key, (active.get(key) ?? 0) + 1);
      return () => {
        active.set(key, (active.get(key) ?? 0) - 1);
      };
    },
  );
  const host = {
    pluginId: "demo",
    queryClient: client,
    subscribe: () => () => {},
    watch,
    call: async (_plugin: string, _method: string, input: unknown) =>
      Object.fromEntries(
        (input as { keys: string[] }).keys.map((key) => [key, 1]),
      ),
  };
  const contract = defineRpcContract({
    rows: {
      input: z.object({ keys: z.array(z.string()) }),
      output: z.record(z.string(), z.number()),
    },
  });
  const hooks = createRpcQueryHooks(() => host);
  const probe = renderHook(
    ({ keys }) =>
      hooks.experimental_useRpcKeyedQuery({ contract, method: "rows", keys }),
    { initialProps: { keys: ["a", "b", "c"] } },
  );
  try {
    await waitFor(() => expect(watch).toHaveBeenCalledTimes(3));
    probe.rerender({ keys: ["b", "c", "d"] });
    probe.rerender({ keys: ["c", "d", "e"] });
    expect(
      watch.mock.calls.map(([, , read]) => ("key" in read ? read.key : null)),
    ).toEqual(["a", "b", "c", "d", "e"]);
    expect(Object.fromEntries(active)).toEqual({
      a: 0,
      b: 0,
      c: 1,
      d: 1,
      e: 1,
    });
    probe.unmount();
    expect(Object.fromEntries(active)).toEqual({
      a: 0,
      b: 0,
      c: 0,
      d: 0,
      e: 0,
    });
  } finally {
    client.clear();
  }
});

it("refetches only the calling hook's keys, batching hooks that refetch together", async () => {
  const client = new QueryClient();
  const reads: string[][] = [];
  const host = {
    pluginId: "demo",
    queryClient: client,
    subscribe: () => () => {},
    call: async (_plugin: string, _method: string, input: unknown) => {
      const { keys } = input as { keys: string[] };
      reads.push([...keys].sort());
      return Object.fromEntries(keys.map((key) => [key, 1]));
    },
  };
  const contract = defineRpcContract({
    rows: {
      input: z.object({ keys: z.array(z.string()) }),
      output: z.record(z.string(), z.number()),
    },
  });
  const hooks = createRpcQueryHooks(() => host);
  const probe = renderHook(() => ({
    rows: hooks.experimental_useRpcKeyedQuery({
      contract,
      method: "rows",
      keys: ["a", "b", "c", "d"],
    }),
    first: hooks.experimental_useRpcKeyedQuery({
      contract,
      method: "rows",
      keys: ["a"],
    }),
    second: hooks.experimental_useRpcKeyedQuery({
      contract,
      method: "rows",
      keys: ["c"],
    }),
  }));
  try {
    await waitFor(() => expect(reads).toEqual([["a", "b", "c", "d"]]));
    await act(async () => {
      await Promise.all([
        probe.result.current.first.refetch(),
        probe.result.current.second.refetch(),
      ]);
    });
    expect(reads).toEqual([
      ["a", "b", "c", "d"],
      ["a", "c"],
    ]);
  } finally {
    probe.unmount();
    client.clear();
  }
});

it("keeps a keyed hook's refetch stable while its keys change", async () => {
  const client = new QueryClient();
  const host = {
    pluginId: "demo",
    queryClient: client,
    subscribe: () => () => {},
    call: async (_plugin: string, _method: string, input: unknown) =>
      Object.fromEntries(
        (input as { keys: string[] }).keys.map((key) => [key, 1]),
      ),
  };
  const contract = defineRpcContract({
    rows: {
      input: z.object({ keys: z.array(z.string()) }),
      output: z.record(z.string(), z.number()),
    },
  });
  const hooks = createRpcQueryHooks(() => host);
  const probe = renderHook(
    ({ keys }) =>
      hooks.experimental_useRpcKeyedQuery({ contract, method: "rows", keys }),
    { initialProps: { keys: ["a"] } },
  );
  try {
    const first = probe.result.current.refetch;
    probe.rerender({ keys: ["a", "b"] });
    expect(probe.result.current.refetch).toBe(first);
  } finally {
    probe.unmount();
    client.clear();
  }
});

it("keeps plain and keyed results identical across renders that change nothing", async () => {
  const client = new QueryClient();
  const call = vi.fn(async (_plugin: string, method: string) =>
    method === "rows" ? { a: 1 } : { ready: true },
  );
  const host = {
    pluginId: "demo",
    queryClient: client,
    subscribe: () => () => {},
    call,
  };
  const contract = defineRpcContract({
    read: {
      input: z.object({ v: z.number() }),
      output: z.object({ ready: z.boolean() }),
    },
    rows: {
      input: z.object({ keys: z.array(z.string()) }),
      output: z.record(z.string(), z.number()),
    },
  });
  const hooks = createRpcQueryHooks(() => host);
  const probe = renderHook(
    ({ tick }: { tick: number }) => ({
      tick,
      plain: hooks.experimental_useRpcQuery({
        contract,
        method: "read",
        input: { v: 1 },
      }),
      keyed: hooks.experimental_useRpcKeyedQuery({
        contract,
        method: "rows",
        keys: ["a"],
      }),
    }),
    { initialProps: { tick: 0 } },
  );
  try {
    await waitFor(() => {
      expect(probe.result.current.plain.data).toEqual({ ready: true });
      expect(probe.result.current.keyed.data).toEqual({ a: 1 });
    });
    const { plain, keyed } = probe.result.current;
    const reads = call.mock.calls.length;

    probe.rerender({ tick: 1 });

    expect(probe.result.current.plain).toBe(plain);
    expect(probe.result.current.keyed).toBe(keyed);
    expect(call.mock.calls.length).toBe(reads);
  } finally {
    probe.unmount();
    client.clear();
  }
});

it("keeps cached rows on screen while a keyed hook is disabled and re-enables without a re-read", async () => {
  const client = new QueryClient();
  const reads: string[][] = [];
  const host = {
    pluginId: "demo",
    queryClient: client,
    subscribe: () => () => {},
    call: async (_plugin: string, _method: string, input: unknown) => {
      const { keys } = input as { keys: string[] };
      reads.push(keys);
      return Object.fromEntries(keys.map((key) => [key, 1]));
    },
  };
  const contract = defineRpcContract({
    rows: {
      input: z.object({ keys: z.array(z.string()) }),
      output: z.record(z.string(), z.number()),
    },
  });
  const hooks = createRpcQueryHooks(() => host);
  const probe = renderHook(
    ({ enabled }) =>
      hooks.experimental_useRpcKeyedQuery({
        contract,
        method: "rows",
        keys: ["a"],
        enabled,
      }),
    { initialProps: { enabled: true } },
  );
  try {
    await waitFor(() => expect(probe.result.current.data).toEqual({ a: 1 }));
    probe.rerender({ enabled: false });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(probe.result.current.data).toEqual({ a: 1 });
    probe.rerender({ enabled: true });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(reads).toEqual([["a"]]);
  } finally {
    probe.unmount();
    client.clear();
  }
});

it("abandons a keyed read whose response never arrives and rereads for changes it absorbed", async () => {
  vi.useFakeTimers();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  let value = 1;
  const signals: (AbortSignal | undefined)[] = [];
  let lose = false;
  const host = {
    pluginId: "demo",
    queryClient: client,
    subscribe: () => () => {},
    call: (
      _plugin: string,
      _method: string,
      input: unknown,
      signal?: AbortSignal,
    ) => {
      signals.push(signal);
      if (lose) {
        lose = false;
        return new Promise<never>(() => {});
      }
      const { keys } = input as { keys: string[] };
      return Promise.resolve(
        Object.fromEntries(keys.map((key) => [key, value])),
      );
    },
  };
  const contract = defineRpcContract({
    rows: {
      input: z.object({ keys: z.array(z.string()) }),
      output: z.record(z.string(), z.number()),
      keyTags: (key) => [`row:${key}`],
    },
  });
  const hooks = createRpcQueryHooks(() => host);
  const probe = renderHook(() =>
    hooks.experimental_useRpcKeyedQuery({
      contract,
      method: "rows",
      keys: ["a"],
    }),
  );
  try {
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(probe.result.current.data).toEqual({ a: 1 });
    lose = true;
    void invalidateTags(client, pluginTagScope("demo"), ["row:a"]);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(signals).toHaveLength(2);
    value = 2;
    void invalidateTags(client, pluginTagScope("demo"), ["row:a"]);
    await act(() => vi.advanceTimersByTimeAsync(RPC_READ_TIMEOUT_MS - 1));
    expect(signals).toHaveLength(2);
    expect(probe.result.current.data).toEqual({ a: 1 });
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(signals[1]?.aborted).toBe(true);
    expect(signals).toHaveLength(3);
    expect(probe.result.current.data).toEqual({ a: 2 });
  } finally {
    probe.unmount();
    client.clear();
  }
});

function streamHost({
  unwatched = vi.fn(),
  call = vi.fn<RpcQueryHost["call"]>(async () => 1),
  watch = vi.fn<NonNullable<RpcQueryHost["watch"]>>(() => unwatched),
} = {}) {
  const released = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const host = {
    pluginId: null,
    queryClient,
    call,
    subscribe: () => released,
    watch,
  } satisfies RpcQueryHost;
  return { host, released, unwatched };
}
const total = {
  pluginId: "tasks",
  method: "total",
  input: { list: "all" },
  schema: { input: z.object({ list: z.string() }), output: z.number() },
};
const batch = {
  pluginId: "tasks",
  method: "batch",
  input: { keys: ["one", "one", "two"] },
  keyed: true,
  schema: {
    input: z.object({ keys: z.array(z.string()) }),
    output: z.unknown(),
  },
};

it("shares one read between followers in different plugins, and watches it for each", async () => {
  const { host, released, unwatched } = streamHost();
  const [first, second] = [new AbortController(), new AbortController()];
  const publish = vi.fn();
  await watchRpcStream(host, total, first.signal, publish);
  await watchRpcStream(host, total, second.signal, publish);
  await waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
  expect(publish).toHaveBeenCalledWith({ status: "ready", data: 1 });
  expect(host.call).toHaveBeenCalledOnce();
  expect(host.watch.mock.calls).toEqual([
    ["tasks", "total", { input: total.input }],
    ["tasks", "total", { input: total.input }],
  ]);
  first.abort();
  expect(unwatched).toHaveBeenCalledOnce();
  await invalidateTags(host.queryClient, pluginTagScope("tasks"), [
    readTag("total", total.input),
  ]);
  expect(host.call).toHaveBeenCalledTimes(2);
  second.abort();
  expect(unwatched).toHaveBeenCalledTimes(2);
  expect(released).toHaveBeenCalledTimes(2);
  await invalidateTags(host.queryClient, pluginTagScope("tasks"), null);
  expect(host.call).toHaveBeenCalledTimes(2);
});

it("watches each key of a followed batch once, and refreshes the batches that have a key", async () => {
  const call = vi.fn(async () => ({}));
  const { host, unwatched } = streamHost({ call });
  const owner = new AbortController();
  await watchRpcStream(host, batch, owner.signal, vi.fn());
  await watchRpcStream(
    host,
    { ...batch, input: { keys: ["two", "three"] } },
    owner.signal,
    vi.fn(),
  );
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  expect(host.watch.mock.calls).toEqual([
    ["tasks", "batch", { key: "one" }],
    ["tasks", "batch", { key: "two" }],
    ["tasks", "batch", { key: "two" }],
    ["tasks", "batch", { key: "three" }],
  ]);
  const refresh = (key: string) =>
    invalidateTags(host.queryClient, pluginTagScope("tasks"), [
      readTag("batch", key),
    ]);
  await refresh("three");
  expect(call).toHaveBeenCalledTimes(3);
  await refresh("two");
  expect(call).toHaveBeenCalledTimes(5);
  owner.abort();
  expect(unwatched).toHaveBeenCalledTimes(4);
});

it("lets go of the keys it already watches when watching another one fails", async () => {
  const unwatched = vi.fn();
  const watch = vi.fn<NonNullable<RpcQueryHost["watch"]>>(
    (_plugin, _method, read) => {
      if ("key" in read && read.key === "two") throw new Error("Cannot watch");
      return unwatched;
    },
  );
  const { host, released } = streamHost({ watch });
  const { signal } = new AbortController();
  await expect(watchRpcStream(host, batch, signal, vi.fn())).rejects.toThrow(
    "Cannot watch",
  );
  expect(unwatched).toHaveBeenCalledOnce();
  expect(released).toHaveBeenCalledOnce();
  expect(host.call).not.toHaveBeenCalled();
});
