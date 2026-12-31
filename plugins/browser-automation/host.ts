import {
  definePlugin,
  type HostCall,
  type HostContext,
  type HostWorkerLease,
} from "@get-bb/plugin/host";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { BrowserHost, type RuntimeState } from "./contracts.js";
import { resolveRuntime, type ResolvedRuntime } from "./runtime-pin.js";
import { createRuntime, type RuntimeSession } from "./runtime.js";

export function createHostEntry(
  factory = createRuntime,
  resolver: (args: {
    dataDir: string;
    signal: AbortSignal;
    onProgress: (detail: string) => void;
  }) => Promise<ResolvedRuntime> = resolveRuntime,
  timing = { preparePollMs: 20_000, abandonedInstallGraceMs: 15_000 },
) {
  const { preparePollMs, abandonedInstallGraceMs } = timing;
  interface Session {
    runtime: Promise<RuntimeSession>;
    abort: AbortController;
    lease: HostWorkerLease;
    expiresAt: number;
    idleTimeoutMs: number;
    lastUsed: number;
    active: number;
  }
  const sessions = new Map<string, Session>();
  let resolved: ResolvedRuntime | null = null;
  interface RuntimePreparation {
    promise: Promise<ResolvedRuntime>;
    abort: AbortController;
    waiters: number;
    detail: string;
    abandonTimer: NodeJS.Timeout | null;
  }
  let job: RuntimePreparation | null = null;
  async function attachRuntime(
    ctx: HostContext,
    call: HostCall,
  ): Promise<{ promise: Promise<ResolvedRuntime>; detach: () => void }> {
    if (resolved) {
      const usable = await access(resolved.binary, constants.X_OK).then(
        () => true,
        () => false,
      );
      if (usable) return { promise: Promise.resolve(resolved), detach() {} };
      resolved = null;
    }
    if (!job) {
      const abort = new AbortController();
      const lease = call.retainWorker();
      const state = {
        abort,
        waiters: 0,
        detail: "preparing the DevBrowser runtime",
      };
      const current: RuntimePreparation = Object.assign(state, {
        abandonTimer: null,
        promise: resolver({
          dataDir: ctx.paths.dataDir,
          signal: AbortSignal.any([
            abort.signal,
            ctx.signal,
            AbortSignal.timeout(15 * 60_000),
          ]),
          onProgress(detail) {
            state.detail = detail;
          },
        }).then((runtime) => {
          resolved = runtime;
          return runtime;
        }),
      });
      current.promise
        .catch(() => {})
        .finally(() => {
          if (job === current) job = null;
          if (current.abandonTimer) clearTimeout(current.abandonTimer);
          void lease.dispose();
        });
      job = current;
    }
    const current = job;
    current.waiters++;
    if (current.abandonTimer) {
      clearTimeout(current.abandonTimer);
      current.abandonTimer = null;
    }
    let attached = true;
    const detach = () => {
      if (!attached) return;
      attached = false;
      call.signal.removeEventListener("abort", detach);
      current.waiters--;
      if (current.waiters > 0 || job !== current || current.abandonTimer)
        return;
      current.abandonTimer = setTimeout(() => {
        if (current.waiters === 0 && job === current) current.abort.abort();
      }, abandonedInstallGraceMs);
      current.abandonTimer.unref();
    };
    call.signal.addEventListener("abort", detach, { once: true });
    return { promise: current.promise, detach };
  }
  const closes = new Map<
    string,
    { outcome: Promise<void>; session: Session | null; failed: boolean }
  >();
  async function release(session: Session) {
    session.abort.abort();
    try {
      const runtime = await session.runtime.catch(() => null);
      await runtime?.close();
    } finally {
      await session.lease.dispose();
    }
  }
  function close(sessionId: string): Promise<void> {
    const existing = closes.get(sessionId);
    if (existing && !existing.failed) return existing.outcome;
    const session = existing
      ? existing.session
      : (sessions.get(sessionId) ?? null);
    sessions.delete(sessionId);
    const entry = {
      outcome: session ? release(session) : Promise.resolve(),
      session,
      failed: false,
    };
    entry.outcome.catch(() => {
      entry.failed = true;
    });
    closes.delete(sessionId);
    closes.set(sessionId, entry);
    if (closes.size > 1024) closes.delete(closes.keys().next().value!);
    return entry.outcome;
  }
  async function available(sessionId: string) {
    const session = sessions.get(sessionId);
    if (
      !session ||
      Date.now() >= session.expiresAt ||
      (session.active === 0 &&
        Date.now() - session.lastUsed >= session.idleTimeoutMs)
    ) {
      if (session) await close(sessionId);
      throw new Error(
        "Session stopped, expired, or worker restarted; open a new session",
      );
    }
    return session;
  }
  async function start(
    ctx: HostContext,
    call: HostCall,
    signal: AbortSignal,
    connectionUrl: string | undefined,
    chromePort: number | undefined,
  ) {
    const attached = await attachRuntime(ctx, call);
    let runtime: ResolvedRuntime;
    try {
      runtime = await attached.promise;
    } finally {
      attached.detach();
    }
    signal.throwIfAborted();
    return factory({
      ...ctx.paths,
      runtime,
      connectionUrl,
      chromePort,
      signal,
    });
  }
  return definePlugin({
    provides: [BrowserHost],
    apply(ctx) {
      ctx.effect(() => {
        const timer = setInterval(() => {
          for (const [id, session] of sessions) {
            if (
              Date.now() >= session.expiresAt ||
              (session.active === 0 &&
                Date.now() - session.lastUsed >= session.idleTimeoutMs)
            )
              void close(id);
          }
        }, 1000);
        timer.unref();
        return async () => {
          clearInterval(timer);
          job?.abort.abort();
          await Promise.allSettled([...sessions.keys()].map(close));
        };
      });
      ctx.provide(BrowserHost, {
        async prepare(_input, call): Promise<RuntimeState> {
          call.signal.throwIfAborted();
          const { promise, detach } = await attachRuntime(ctx, call);
          try {
            const outcome = await Promise.race([
              promise,
              new Promise<null>((resolve) => {
                const timeout = setTimeout(() => resolve(null), preparePollMs);
                timeout.unref();
                promise.finally(() => clearTimeout(timeout)).catch(() => {});
              }),
            ]);
            if (outcome)
              return {
                status: "ready",
                version: outcome.version,
                source: outcome.source,
              };
            return {
              status: "installing",
              detail: job?.detail ?? "preparing the DevBrowser runtime",
            };
          } finally {
            detach();
          }
        },
        async open(input, call) {
          call.signal.throwIfAborted();
          if (Date.now() >= input.expiresAt)
            throw new Error("Session expired; open a new session");
          if (sessions.has(input.sessionId))
            throw new Error("Session already exists");
          if (closes.has(input.sessionId))
            throw new Error("Session already closed");
          if (sessions.size >= 32)
            throw new Error("Host browser session limit reached");
          const abort = new AbortController();
          const signal = AbortSignal.any([
            call.signal,
            ctx.signal,
            abort.signal,
          ]);
          const session: Session = {
            runtime: start(
              ctx,
              call,
              signal,
              input.connectionUrl,
              input.chromePort,
            ),
            abort,
            lease: call.retainWorker(),
            expiresAt: input.expiresAt,
            idleTimeoutMs: input.idleTimeoutMs,
            lastUsed: Date.now(),
            active: 1,
          };
          sessions.set(input.sessionId, session);
          try {
            await session.runtime;
            signal.throwIfAborted();
            session.active = 0;
          } catch (error) {
            await close(input.sessionId).catch(() => {});
            throw error;
          }
          return null;
        },
        async run(input, call) {
          const session = await available(input.sessionId);
          session.active++;
          session.lastUsed = Date.now();
          try {
            const runtime = await session.runtime;
            const result = await runtime.run(
              input.script,
              input.timeoutMs,
              AbortSignal.any([call.signal, ctx.signal, session.abort.signal]),
            );
            if (result.exitCode === 124)
              await close(input.sessionId).catch(() => {});
            return result;
          } catch (error) {
            await close(input.sessionId).catch(() => {});
            throw error;
          } finally {
            session.active--;
            session.lastUsed = Date.now();
          }
        },
        async preview(input, call) {
          const session = await available(input.sessionId);
          const runtime = await session.runtime;
          if (!runtime.preview)
            throw new Error(
              "Live preview is available only for local headless sessions",
            );
          return {
            frame: await runtime.preview.next(
              input.afterSequence,
              input.waitMs,
              AbortSignal.any([call.signal, ctx.signal, session.abort.signal]),
              input.size,
            ),
          };
        },
        async close({ sessionId }) {
          await close(sessionId);
          return null;
        },
      });
    },
  });
}

export default createHostEntry();
