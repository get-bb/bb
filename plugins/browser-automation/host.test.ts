import { randomUUID } from "node:crypto";
import { startHost } from "@get-bb/plugin/testing/host";
import { describe, expect, it, vi } from "vitest";
import { BrowserHost } from "./contracts.js";
import { createHostEntry } from "./host.js";
import type { ResolvedRuntime } from "./runtime-pin.js";
import type { RuntimeSession } from "./runtime.js";

const runtime: ResolvedRuntime = {
  binary: process.execPath,
  version: "1.0.0-test",
  source: "release",
};
const resolver = async () => runtime;

const open = (sessionId: string) => ({
  sessionId,
  expiresAt: Date.now() + 60_000,
  idleTimeoutMs: 30_000,
});
describe("host runtime preparation", () => {
  it("keeps Chrome attachment distinct from launch and desktop connections", async () => {
    const factory = vi
      .fn()
      .mockResolvedValue({ close: async () => {}, preview: null });
    const harness = startHost(createHostEntry(factory, resolver));
    try {
      const service = harness.service(BrowserHost);
      await expect(
        service.open({
          ...open(randomUUID()),
          chromePort: 9222,
          connectionUrl: "ws://127.0.0.1:9999",
        }),
      ).rejects.toThrow();
      await expect(
        service.open({ ...open(randomUUID()), chromePort: 0 }),
      ).rejects.toThrow();
      expect(factory).not.toHaveBeenCalled();
      await service.open({ ...open(randomUUID()), chromePort: 9222 });
      expect(factory).toHaveBeenCalledWith(
        expect.objectContaining({ chromePort: 9222, connectionUrl: undefined }),
      );
    } finally {
      await harness.stop();
    }
  });

  it("long-polls one shared install, then opens with it", async () => {
    let resolveInstall!: (runtime: ResolvedRuntime) => void;
    let detail = "";
    const resolver = vi.fn(
      (args: { onProgress: (detail: string) => void }) =>
        new Promise<ResolvedRuntime>((resolve) => {
          resolveInstall = resolve;
          args.onProgress("downloading");
          detail = "downloading";
        }),
    );
    const factory = vi.fn(async (): Promise<RuntimeSession> => ({
      close: async () => {},
      preview: null,
      run: async () => {
        throw new Error("unused");
      },
    }));
    const harness = startHost(
      createHostEntry(factory, resolver, {
        preparePollMs: 50,
        abandonedInstallGraceMs: 50,
      }),
    );
    const first = await harness.service(BrowserHost).prepare({});
    expect(first).toEqual({ status: "installing", detail });
    const second = harness.service(BrowserHost).prepare({});
    const opening = harness.service(BrowserHost).open(open(randomUUID()));
    expect(harness.retained).toBeGreaterThan(0);
    resolveInstall(runtime);
    expect(await second).toEqual({
      status: "ready",
      version: runtime.version,
      source: runtime.source,
    });
    await opening;
    expect(resolver).toHaveBeenCalledOnce();
    expect(factory).toHaveBeenCalledWith(expect.objectContaining({ runtime }));
    await harness.stop();
  });
  it("aborts an install nobody is waiting for and retries after failure", async () => {
    const signals: AbortSignal[] = [];
    const resolver = vi
      .fn()
      .mockImplementationOnce(
        (args: { signal: AbortSignal }) =>
          new Promise<ResolvedRuntime>((_resolve, reject) => {
            signals.push(args.signal);
            args.signal.addEventListener("abort", () =>
              reject(new Error("cancelled")),
            );
          }),
      )
      .mockRejectedValueOnce(new Error("npm is not available"))
      .mockResolvedValueOnce(runtime);
    const harness = startHost(
      createHostEntry(vi.fn(), resolver, {
        preparePollMs: 5_000,
        abandonedInstallGraceMs: 30,
      }),
    );
    const controller = new AbortController();
    const poll = harness.service(BrowserHost).prepare(
      {},
      {
        signal: controller.signal,
      },
    );
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    controller.abort();
    await expect(poll).rejects.toThrow();
    await vi.waitFor(() => expect(signals[0]!.aborted).toBe(true));
    await vi.waitFor(() => expect(harness.retained).toBe(0));
    await expect(harness.service(BrowserHost).prepare({})).rejects.toThrow(
      "npm is not available",
    );
    expect(await harness.service(BrowserHost).prepare({})).toMatchObject({
      status: "ready",
    });
    expect(resolver).toHaveBeenCalledTimes(3);
    await harness.stop();
  });
});
describe("host long-poll abandonment", () => {
  it("releases the poll waiter when prepare returns installing, so an unpolled install is aborted", async () => {
    const signals: AbortSignal[] = [];
    const resolver = vi.fn(
      (args: { signal: AbortSignal }) =>
        new Promise<ResolvedRuntime>((_resolve, reject) => {
          signals.push(args.signal);
          args.signal.addEventListener("abort", () =>
            reject(new Error("cancelled")),
          );
        }),
    );
    const harness = startHost(
      createHostEntry(vi.fn(), resolver, {
        preparePollMs: 20,
        abandonedInstallGraceMs: 40,
      }),
    );
    expect(await harness.service(BrowserHost).prepare({})).toMatchObject({
      status: "installing",
    });
    expect(signals[0]!.aborted).toBe(false);
    await vi.waitFor(() => expect(signals[0]!.aborted).toBe(true));
    await vi.waitFor(() => expect(harness.retained).toBe(0));
    await harness.stop();
  });
});
describe("host session lifetime", () => {
  it("renews activity at run start and completion while preserving the absolute deadline", async () => {
    vi.useFakeTimers();
    const close = vi.fn(async () => {});
    const output = { text: "done", images: [], exitCode: 0 };
    const harness = startHost(
      createHostEntry(
        async () => ({
          close,
          preview: null,
          run: async () => {
            await vi.advanceTimersByTimeAsync(2 * 60_000);
            return output;
          },
        }),
        resolver,
      ),
    );
    try {
      const id = randomUUID();
      await harness.service(BrowserHost).open({
        sessionId: id,
        expiresAt: Date.now() + 8 * 60 * 60_000,
        idleTimeoutMs: 30 * 60_000,
      });
      await vi.advanceTimersByTimeAsync(29 * 60_000);
      expect(
        await harness.service(BrowserHost).run({
          sessionId: id,
          script: "1",
          timeoutMs: 120_000,
        }),
      ).toEqual(output);
      await vi.advanceTimersByTimeAsync(29 * 60_000);
      expect(close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(close).toHaveBeenCalledOnce();
    } finally {
      await harness.stop();
      vi.useRealTimers();
    }
  });

  it.each(["run", "preview"] as const)(
    "rejects idle %s before the cleanup timer runs",
    async (method) => {
      vi.useFakeTimers();
      const close = vi.fn(async () => {});
      const run = vi.fn();
      const next = vi.fn();
      const harness = startHost(
        createHostEntry(
          async () => ({ close, run, preview: { next, close() {} } }),
          resolver,
        ),
      );
      try {
        const id = randomUUID();
        await harness.service(BrowserHost).open({
          sessionId: id,
          expiresAt: Date.now() + 8 * 60 * 60_000,
          idleTimeoutMs: 30 * 60_000,
        });
        vi.setSystemTime(Date.now() + 30 * 60_000);
        const operation =
          method === "run"
            ? harness.service(BrowserHost).run({
                sessionId: id,
                script: "1",
                timeoutMs: 1000,
              })
            : harness.service(BrowserHost).preview({
                sessionId: id,
                afterSequence: 0,
                waitMs: 0,
                size: "full",
              });
        await expect(operation).rejects.toThrow("expired");
        expect(run).not.toHaveBeenCalled();
        expect(next).not.toHaveBeenCalled();
        expect(close).toHaveBeenCalledOnce();
      } finally {
        await harness.stop();
        vi.useRealTimers();
      }
    },
  );

  it("aborts active work at the hard cap even without the server cleanup timer", async () => {
    vi.useFakeTimers();
    const close = vi.fn(async () => {});
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    const harness = startHost(
      createHostEntry(
        async () => ({
          close,
          preview: null,
          run: async (_script, _timeout, signal) =>
            new Promise((_resolve, reject) => {
              started();
              signal.addEventListener(
                "abort",
                () => reject(new Error("expired")),
                { once: true },
              );
            }),
        }),
        resolver,
      ),
    );
    try {
      const id = randomUUID();
      await harness.service(BrowserHost).open({
        sessionId: id,
        expiresAt: Date.now() + 60_000,
        idleTimeoutMs: 30 * 60_000,
      });
      const result = harness.service(BrowserHost).run({
        sessionId: id,
        script: "1",
        timeoutMs: 120_000,
      });
      const rejected = expect(result).rejects.toThrow("expired");
      await running;
      await vi.advanceTimersByTimeAsync(60_000);
      await rejected;
      expect(close).toHaveBeenCalledOnce();
      expect(harness.retained).toBe(0);
    } finally {
      await harness.stop();
      vi.useRealTimers();
    }
  });

  it("close disposes only the selected runtime and reload disposes the rest", async () => {
    const firstClose = vi.fn(async () => {});
    const secondClose = vi.fn(async () => {});
    const factory = vi
      .fn()
      .mockResolvedValueOnce({ close: firstClose })
      .mockResolvedValueOnce({ close: secondClose });
    const harness = startHost(createHostEntry(factory, resolver));
    const a = randomUUID(),
      b = randomUUID();
    await harness.service(BrowserHost).open(open(a));
    await harness.service(BrowserHost).open(open(b));
    expect(harness.retained).toBe(2);
    await harness.service(BrowserHost).close({ sessionId: a });
    expect(firstClose).toHaveBeenCalledOnce();
    expect(secondClose).not.toHaveBeenCalled();
    expect(harness.retained).toBe(1);
    await harness.stop();
    expect(secondClose).toHaveBeenCalledOnce();
    expect(harness.retained).toBe(0);
  });
  it("cancellation closes a running session and rejects further use", async () => {
    const close = vi.fn(async () => {});
    const harness = startHost(
      createHostEntry(
        async () => ({
          close,
          preview: null,
          run: async (_script, _timeout, signal) =>
            new Promise((_resolve, reject) => {
              signal.addEventListener(
                "abort",
                () => reject(new Error("cancelled")),
                { once: true },
              );
            }),
        }),
        resolver,
      ),
    );
    const id = randomUUID();
    await harness.service(BrowserHost).open(open(id));
    const controller = new AbortController();
    const run = harness
      .service(BrowserHost)
      .run(
        { sessionId: id, script: "1", timeoutMs: 1000 },
        { signal: controller.signal },
      );
    const rejected = expect(run).rejects.toThrow();
    await vi.waitFor(() => expect(harness.retained).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    await rejected;
    expect(close).toHaveBeenCalledOnce();
    await expect(
      harness.service(BrowserHost).run({
        sessionId: id,
        script: "1",
        timeoutMs: 1000,
      }),
    ).rejects.toThrow("stopped");
    await harness.stop();
  });
  it("close shares a cleanup failure between concurrent callers and retries it on the next close", async () => {
    const close = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("profile directory busy"))
      .mockResolvedValueOnce(undefined);
    const harness = startHost(
      createHostEntry(
        async () => ({ close, preview: null, run: vi.fn() }),
        resolver,
      ),
    );
    const id = randomUUID();
    await harness.service(BrowserHost).open(open(id));
    const outcomes = await Promise.allSettled([
      harness.service(BrowserHost).close({ sessionId: id }),
      harness.service(BrowserHost).close({ sessionId: id }),
    ]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      "rejected",
      "rejected",
    ]);
    expect(close).toHaveBeenCalledOnce();
    await harness.service(BrowserHost).close({ sessionId: id });
    await harness.service(BrowserHost).close({ sessionId: id });
    expect(close).toHaveBeenCalledTimes(2);
    await expect(harness.service(BrowserHost).open(open(id))).rejects.toThrow(
      "already closed",
    );
    expect(harness.retained).toBe(0);
    await harness.stop();
  });
  it("close during startup disposes the late runtime and refuses to reopen", async () => {
    let finishStartup!: (session: RuntimeSession) => void;
    const factory = vi.fn(
      (_args: { signal: AbortSignal }) =>
        new Promise<RuntimeSession>((resolve) => (finishStartup = resolve)),
    );
    const harness = startHost(createHostEntry(factory, resolver));
    const id = randomUUID();
    const opening = harness.service(BrowserHost).open(open(id));
    const rejected = expect(opening).rejects.toThrow();
    await vi.waitFor(() => expect(factory).toHaveBeenCalledOnce());
    const closing = harness.service(BrowserHost).close({ sessionId: id });
    await vi.waitFor(() =>
      expect(factory.mock.calls[0]![0].signal.aborted).toBe(true),
    );
    const close = vi.fn(async () => {});
    finishStartup({ close, preview: null, run: vi.fn() });
    await closing;
    await rejected;
    expect(close).toHaveBeenCalledOnce();
    await expect(harness.service(BrowserHost).open(open(id))).rejects.toThrow(
      "already closed",
    );
    const neverOpened = randomUUID();
    await harness.service(BrowserHost).close({ sessionId: neverOpened });
    await expect(
      harness.service(BrowserHost).open(open(neverOpened)),
    ).rejects.toThrow("already closed");
    expect(factory).toHaveBeenCalledOnce();
    expect(harness.retained).toBe(0);
    await harness.stop();
  });
  it("failed startup releases worker retention", async () => {
    const harness = startHost(
      createHostEntry(async () => {
        throw new Error("launch failed");
      }, resolver),
    );
    await expect(
      harness.service(BrowserHost).open(open(randomUUID())),
    ).rejects.toThrow("launch failed");
    expect(harness.retained).toBe(0);
    await harness.stop();
  });
});
describe("host live preview", () => {
  const frame = {
    sequence: 3,
    mimeType: "image/jpeg" as const,
    data: "abc",
    width: 1280,
    height: 720,
    url: "https://example.test/",
    title: "Example",
  };
  it("long-polls the session preview without counting as session activity", async () => {
    const next = vi.fn(async () => frame);
    const close = vi.fn(async () => {});
    const harness = startHost(
      createHostEntry(
        async () => ({
          close,
          preview: { next, close() {} },
          run: async () => ({ text: "", images: [], exitCode: 0 }),
        }),
        resolver,
      ),
    );
    const id = randomUUID();
    await harness.service(BrowserHost).open({
      sessionId: id,
      expiresAt: Date.now() + 60_000,
      idleTimeoutMs: 1_200,
    });
    const started = Date.now();
    while (Date.now() - started < 1_000) {
      expect(
        await harness.service(BrowserHost).preview({
          sessionId: id,
          afterSequence: 2,
          waitMs: 5_000,
          size: "full",
        }),
      ).toEqual({ frame });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(next).toHaveBeenCalledWith(
      2,
      5_000,
      expect.any(AbortSignal),
      "full",
    );
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce(), {
      timeout: 3_000,
    });
    await expect(
      harness.service(BrowserHost).preview({
        sessionId: id,
        afterSequence: 0,
        waitMs: 0,
        size: "thumbnail",
      }),
    ).rejects.toThrow("stopped");
    await harness.stop();
  });
  it("refuses sessions attached to a desktop browser and cancels waits on close", async () => {
    const waiting = vi.fn(
      (_after: number, _wait: number, signal: AbortSignal) =>
        new Promise<null>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("stopped")), {
            once: true,
          });
        }),
    );
    const factory = vi
      .fn()
      .mockResolvedValueOnce({ close: async () => {}, preview: null })
      .mockResolvedValueOnce({
        close: async () => {},
        preview: { next: waiting, close() {} },
      });
    const harness = startHost(createHostEntry(factory, resolver));
    const desktop = randomUUID(),
      local = randomUUID();
    await harness.service(BrowserHost).open({
      ...open(desktop),
      connectionUrl: "ws://127.0.0.1:9/devtools/browser/x",
    });
    await harness.service(BrowserHost).open(open(local));
    await expect(
      harness.service(BrowserHost).preview({
        sessionId: desktop,
        afterSequence: 0,
        waitMs: 0,
        size: "thumbnail",
      }),
    ).rejects.toThrow("local headless");
    const pending = harness.service(BrowserHost).preview({
      sessionId: local,
      afterSequence: 0,
      waitMs: 5_000,
      size: "thumbnail",
    });
    const rejected = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(waiting).toHaveBeenCalledOnce());
    await harness.service(BrowserHost).close({ sessionId: local });
    await rejected;
    await harness.stop();
  });
});
