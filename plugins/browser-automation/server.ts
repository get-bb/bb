import {
  Agents,
  Background,
  Cli,
  Files,
  Hosts,
  People,
  Storage,
  Threads,
  type Implementation,
  DesktopBrowsers,
} from "@get-bb/plugin";
import {
  definePlugin,
  resolveHostPath,
  type CliContext,
  type ServerContext,
} from "@get-bb/plugin/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  BrowserAutomation,
  BrowserHost,
  idSchema,
  listSchema,
  openSchema,
  outputSchema,
  ownedSchema,
  previewOutputSchema,
  previewSchema,
  runSchema,
  screenshotSchema,
  sessionSchema,
  type PreviewOutput,
  type RunOutput,
  type Session,
} from "./contracts.js";
import {
  browserCliFailure,
  createBrowserAutomationCli,
  type BrowserCliMethod,
  type BrowserCliRequest,
} from "./cli.js";
import { previewDirective } from "./preview-directive.js";

const desktopSchema = z
  .object({
    hostId: z.string(),
    instanceId: z.string(),
    generation: z.string(),
    threadId: z.string(),
    leaseId: z.string(),
    tabId: z.string(),
    owned: z.boolean(),
    leasedTabIds: z.array(z.string()),
    released: z.boolean().default(false),
  })
  .strict();
const recordSchema = z
  .object({
    session: sessionSchema,
    desktop: desktopSchema.nullable(),
    lastUsed: z.number(),
    cleanupPending: z.boolean(),
  })
  .strict();
type RecordEntry = z.infer<typeof recordSchema>;
type DesktopTarget = z.infer<typeof desktopSchema>;
const idleTimeoutMs = 30 * 60_000;
const maxLifetimeMs = 8 * 60 * 60_000;
const hardDeadline = (session: Session) =>
  session.backend !== "local"
    ? Math.min(session.expiresAt, session.createdAt + maxLifetimeMs)
    : session.createdAt + maxLifetimeMs;
const previewWaitMs = 5_000;
const runCallGraceMs = 10_000;
const threadSchema = z.object({ threadId: idSchema });
const keyFor = (threadId: string, sessionId: string) =>
  `sessions/${encodeURIComponent(threadId)}/${sessionId}`;

const inject = [
  Agents,
  Background,
  BrowserHost,
  Cli,
  DesktopBrowsers,
  Files,
  Hosts,
  People,
  Storage,
  Threads,
] as const;
const provides = [BrowserAutomation] as const;

export default definePlugin({ inject, provides, apply: browserAutomation });

async function browserAutomation(
  ctx: ServerContext<typeof inject, typeof provides>,
) {
  const host = ctx.browserAutomationHost;
  const desktop = ctx.desktopBrowsers;
  const active = new Map<string, RecordEntry>();
  const busy = new Map<string, number>();
  const pending = new Set<Promise<void>>();
  const cleanup = new Map<
    string,
    { state: "stopped" | "closed"; work: Promise<Session> }
  >();
  const opening = new Map<string, AbortController>();
  const subscriptions = new Map<string, { dispose(): void }>();
  const threadLifecycles = new Map<string, AbortController>();
  const save = (record: RecordEntry) =>
    ctx.storage.kv.set(
      keyFor(record.session.threadId, record.session.id),
      record,
    );
  function trackLeasedTabs(
    target: DesktopTarget,
    tabs: Array<{ tabId: string; control: { leaseId: string } | null }>,
  ) {
    const added = tabs.filter(
      (tab) =>
        tab.control?.leaseId === target.leaseId &&
        !target.leasedTabIds.includes(tab.tabId),
    );
    target.leasedTabIds.push(...added.map((tab) => tab.tabId));
    return added.length > 0;
  }
  function leaveTabsOpen(target: DesktopTarget) {
    target.owned = false;
    target.leasedTabIds = [];
  }
  async function owned(threadId: string, sessionId: string) {
    const record = recordSchema.parse(
      await ctx.storage.kv.get(keyFor(threadId, sessionId)),
    );
    if (record.session.threadId !== threadId || record.session.id !== sessionId)
      throw new Error("Session does not belong to this thread");
    return active.get(sessionId) ?? record;
  }
  async function releaseDesktop(
    { session }: RecordEntry,
    target: DesktopTarget,
    state: "stopped" | "closed",
  ): Promise<PromiseSettledResult<unknown>[]> {
    const scope = {
      hostId: target.hostId,
      instanceId: target.instanceId,
      generation: target.generation,
      threadId: target.threadId,
    };
    await desktop.listTabs(scope).then(
      ({ tabs }) => {
        trackLeasedTabs(target, tabs);
        const takenOver =
          !target.released &&
          Date.now() < hardDeadline(session) &&
          !tabs.some((tab) => tab.control?.leaseId === target.leaseId);
        if (takenOver) leaveTabsOpen(target);
      },
      () => {},
    );
    const [release] = await Promise.allSettled([
      desktop.releaseControl({ ...scope, leaseId: target.leaseId }),
    ]);
    target.released ||= release.status === "fulfilled";
    const results: PromiseSettledResult<unknown>[] = [release];
    const createdTabIds = new Set(target.leasedTabIds);
    if (target.owned) createdTabIds.add(target.tabId);
    else createdTabIds.delete(target.tabId);
    if (state === "closed" && createdTabIds.size > 0)
      results.push(
        ...(await desktop.listTabs(scope).then(
          ({ tabs }) =>
            Promise.allSettled(
              tabs
                .filter((tab) => createdTabIds.has(tab.tabId))
                .map((tab) => desktop.closeTab({ ...scope, tabId: tab.tabId })),
            ),
          (reason: unknown) => [{ status: "rejected" as const, reason }],
        )),
      );
    return results;
  }
  async function finish(
    record: RecordEntry,
    requested: "stopped" | "closed",
  ): Promise<Session> {
    const existing = cleanup.get(record.session.id);
    if (existing) {
      if (existing.state === "closed" || existing.state === requested)
        return existing.work;
      await existing.work.catch(() => {});
      return finish(record, requested);
    }
    const previous = recordSchema.safeParse(
      await ctx.storage.kv.get(
        keyFor(record.session.threadId, record.session.id),
      ),
    );
    if (cleanup.has(record.session.id)) return finish(record, requested);
    const closed =
      record.session.state === "closed" ||
      (previous.success && previous.data.session.state === "closed");
    if (
      previous.success &&
      previous.data.session.state === "closed" &&
      !previous.data.cleanupPending
    )
      return previous.data.session;
    const state = closed ? "closed" : requested;
    const work = (async () => {
      const { session } = record;
      opening.get(session.id)?.abort();
      if (state === "closed") active.delete(session.id);
      else active.set(session.id, record);
      subscriptions.get(session.id)?.dispose();
      subscriptions.delete(session.id);
      session.state = state;
      record.cleanupPending = true;
      await save(record);
      const results = (
        await Promise.all([
          Promise.allSettled([
            host.close(
              session.hostId,
              { sessionId: session.id },
              { signal: AbortSignal.timeout(10_000) },
            ),
          ]),
          record.desktop ? releaseDesktop(record, record.desktop, state) : [],
        ])
      ).flat();
      const failures = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      record.cleanupPending = failures.length > 0;
      await save(record);
      if (failures.length > 0) {
        const reasons = failures
          .map((reason) =>
            reason instanceof Error ? reason.message : String(reason),
          )
          .join("; ");
        ctx.log.warn(
          `Browser Automation cleanup on host ${session.hostId} failed: ${reasons}`,
        );
        throw new Error(
          `Browser session ${state}, but cleanup on host ${session.hostId} failed: ${reasons}. Run close to retry.`,
        );
      }
      return session;
    })();
    cleanup.set(record.session.id, { state, work });
    try {
      return await work;
    } finally {
      cleanup.delete(record.session.id);
    }
  }
  async function stop(record: RecordEntry): Promise<Session> {
    try {
      return await finish(record, "stopped");
    } finally {
      if (record.desktop) {
        leaveTabsOpen(record.desktop);
        await save(record);
      }
    }
  }
  const unfinished: RecordEntry[] = [];
  for (const key of await ctx.storage.kv.list("sessions/")) {
    const parsed = recordSchema.safeParse(await ctx.storage.kv.get(key));
    if (!parsed.success) continue;
    if (parsed.data.session.state === "closed" && !parsed.data.cleanupPending)
      continue;
    unfinished.push(parsed.data);
  }
  ctx.background.service("restart-cleanup", async () => {
    for (const record of unfinished.splice(0))
      await finish(record, "closed").catch(() =>
        ctx.log.warn(
          "Browser Automation restart cleanup will need the owning desktop to reconnect",
        ),
      );
  });
  async function open(
    input: z.output<typeof openSchema>,
    signal: AbortSignal,
  ): Promise<Session> {
    let threadLifecycle = threadLifecycles.get(input.threadId);
    if (!threadLifecycle) {
      threadLifecycle = new AbortController();
      threadLifecycles.set(input.threadId, threadLifecycle);
    }
    signal = AbortSignal.any([signal, threadLifecycle.signal]);
    signal.throwIfAborted();
    await ctx.threads.get(input.threadId);
    await ctx.people.require(
      input.selection.backend === "local" ? "editor" : "admin",
      { machine: input.selection.hostId },
    );
    if (active.size >= 64)
      throw new Error(
        "Browser session limit reached; close an existing session",
      );
    const now = Date.now();
    const session: Session = {
      id: randomUUID(),
      threadId: input.threadId,
      hostId: input.selection.hostId,
      backend: input.selection.backend,
      state: "ready",
      createdAt: now,
      expiresAt: now + idleTimeoutMs,
    };
    const record: RecordEntry = {
      session,
      desktop: null,
      lastUsed: now,
      cleanupPending: false,
    };
    const retirement = new AbortController();
    opening.set(session.id, retirement);
    signal = AbortSignal.any([signal, retirement.signal]);
    let connectionUrl: string | undefined;
    let created: {
      hostId: string;
      instanceId: string;
      generation: string;
      threadId: string;
      tabId: string;
    } | null = null;
    try {
      if (input.selection.backend === "desktop") {
        const selection = input.selection;
        const { instances } = await desktop.listInstances({
          hostId: selection.hostId,
        });
        const instance = instances.find(
          (candidate) => candidate.instanceId === selection.instanceId,
        );
        if (!instance)
          throw new Error(
            "Selected desktop is unavailable; choose a connected instance explicitly",
          );
        const scope = {
          hostId: selection.hostId,
          instanceId: instance.instanceId,
          generation: instance.generation,
          threadId: input.threadId,
        };
        let tabId = selection.tabId;
        if (!tabId) {
          const result = await desktop.createTab({
            ...scope,
            url: "about:blank",
            presentation: "hidden",
          });
          tabId = result.tab.tabId;
          created = { ...scope, tabId };
        }
        const lease = await desktop.acquireControl({
          ...scope,
          tabIds: [tabId],
          controllerLabel: "Browser Automation",
          ttlMs: idleTimeoutMs,
        });
        record.desktop = {
          ...scope,
          leaseId: lease.leaseId,
          tabId,
          owned: selection.tabId === undefined,
          leasedTabIds: [],
          released: false,
        };
        session.tabId = tabId;
        const connection = await desktop.openConnection({
          ...scope,
          leaseId: lease.leaseId,
        });
        if (connection.hostId !== scope.hostId)
          throw new Error(
            "Desktop connection returned a different execution host",
          );
        connectionUrl = connection.wsEndpoint;
        session.expiresAt = Math.min(
          session.expiresAt,
          lease.expiresAt,
          connection.expiresAt,
        );
      }
      await save(record);
      active.set(session.id, record);
      while (true) {
        const runtime = await host.prepare(session.hostId, {}, { signal });
        if (runtime.status === "ready") break;
        ctx.log.info(
          `DevBrowser runtime on host ${session.hostId}: ${runtime.detail}`,
        );
      }
      await host.open(
        session.hostId,
        {
          sessionId: session.id,
          ...(input.selection.backend === "chrome"
            ? { chromePort: input.selection.port }
            : {}),
          ...(connectionUrl === undefined ? {} : { connectionUrl }),
          expiresAt: hardDeadline(session),
          idleTimeoutMs,
        },
        session.backend === "chrome"
          ? { signal, timeoutMs: 100_000 }
          : { signal },
      );
      signal.throwIfAborted();
      if (record.desktop) {
        const target = record.desktop;
        subscriptions.set(
          session.id,
          desktop.subscribe({
            hostId: target.hostId,
            instanceId: target.instanceId,
            generation: target.generation,
            threadId: target.threadId,
            onChange(result) {
              if (trackLeasedTabs(target, result.tabs))
                void save(record).catch(() => {});
              if (
                !result.tabs.some(
                  (tab) => tab.control?.leaseId === target.leaseId,
                )
              )
                void finish(record, "stopped").catch(() => {});
            },
            onError() {
              void finish(record, "stopped").catch(() => {});
            },
          }),
        );
      }
      return session;
    } catch (error) {
      await finish(record, "closed").catch(() => {});
      if (created && !record.desktop)
        await desktop.closeTab(created).catch(() => {});
      throw error;
    } finally {
      opening.delete(session.id);
    }
  }
  async function touch(record: RecordEntry) {
    record.lastUsed = Date.now();
    record.session.expiresAt = Math.min(
      record.lastUsed + idleTimeoutMs,
      hardDeadline(record.session),
    );
    try {
      await save(record);
    } catch (error) {
      ctx.log.warn(
        `Browser Automation could not persist session activity: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  async function run(
    input: z.output<typeof runSchema>,
    signal: AbortSignal,
  ): Promise<RunOutput> {
    const record = await owned(input.threadId, input.sessionId);
    if (
      record.session.state !== "ready" ||
      Date.now() >= hardDeadline(record.session) ||
      (!busy.get(input.sessionId) && Date.now() >= record.session.expiresAt)
    )
      throw new Error("Session stopped or expired; open a new session");
    if (record.session.backend === "chrome")
      await ctx.people.require("admin", { machine: record.session.hostId });
    busy.set(input.sessionId, (busy.get(input.sessionId) ?? 0) + 1);
    try {
      await touch(record);
      const result = await host.run(
        record.session.hostId,
        {
          sessionId: input.sessionId,
          script: input.script,
          timeoutMs: input.timeoutMs,
        },
        {
          signal,
          timeoutMs: input.timeoutMs + runCallGraceMs,
        },
      );
      if (result.exitCode === 124)
        await finish(record, "stopped").catch(() => {});
      return result;
    } catch (error) {
      await finish(record, "stopped").catch(() => {});
      throw error;
    } finally {
      const remaining = (busy.get(input.sessionId) ?? 1) - 1;
      if (remaining > 0) busy.set(input.sessionId, remaining);
      else busy.delete(input.sessionId);
      const current = active.get(input.sessionId);
      if (current?.session.state === "ready") await touch(current);
    }
  }
  async function preview(
    input: z.output<typeof previewSchema>,
    signal: AbortSignal,
  ): Promise<PreviewOutput> {
    const { session } = await owned(input.threadId, input.sessionId);
    if (
      session.backend !== "local" ||
      session.state !== "ready" ||
      Date.now() >= session.expiresAt
    )
      return { session, frame: null };
    const { frame } = await host.preview(
      session.hostId,
      {
        sessionId: session.id,
        afterSequence: input.afterSequence,
        waitMs: previewWaitMs,
        size: input.size,
      },
      { signal },
    );
    return { session, frame };
  }
  function handlers(signal: AbortSignal) {
    return {
      open: (input) => open(input, signal),
      async list({ threadId }) {
        const records = await Promise.all(
          (
            await ctx.storage.kv.list(
              `sessions/${encodeURIComponent(threadId)}/`,
            )
          )
            .slice(-64)
            .map(
              async (key) =>
                recordSchema.parse(await ctx.storage.kv.get(key)).session,
            ),
        );
        return records;
      },
      run: (input) => run(input, signal),
      pages: (input) =>
        run(
          { ...input, script: "await browser.listPages()", timeoutMs: 30_000 },
          signal,
        ),
      screenshot: (input) =>
        run(
          {
            ...input,
            script: `const page = await browser.getPage(${JSON.stringify(input.page)}); await page.shot({ type: "jpeg", maxEdge: 960, quality: 70 }); undefined`,
            timeoutMs: 30_000,
          },
          signal,
        ),
      preview: (input) => preview(input, signal),
      stop: async (input) => stop(await owned(input.threadId, input.sessionId)),
      close: async (input) =>
        finish(await owned(input.threadId, input.sessionId), "closed"),
    } satisfies Implementation<typeof BrowserAutomation>;
  }
  ctx.provide(BrowserAutomation, handlers(ctx.signal));
  async function dispatch(
    method: BrowserCliMethod,
    input: unknown,
    signal: AbortSignal,
  ) {
    const h = handlers(signal);
    const { threadId } = threadSchema.parse(input);
    await ctx.people.require(
      method === "list" || method === "preview" ? "viewer" : "editor",
      { thread: threadId },
    );
    switch (method) {
      case "open":
        return h.open(openSchema.parse(input));
      case "list":
        return h.list(listSchema.parse(input));
      case "run":
        return h.run(runSchema.parse(input));
      case "pages":
        return h.pages(ownedSchema.parse(input));
      case "screenshot":
        return h.screenshot(screenshotSchema.parse(input));
      case "preview":
        return h.preview(previewSchema.parse(input));
      case "stop":
        return h.stop(ownedSchema.parse(input));
      case "close":
        return h.close(ownedSchema.parse(input));
    }
  }
  ctx.on("agents/configure", () => ({
    tools: [],
    skills: ["browser-automation"],
    instructions:
      "When the user asks to use their running, signed-in Chrome, use `bb browser-automation open --backend chrome --machine <host> --port <number> --json` for a new page without copying cookies. Confirm the machine and port from `chrome://inspect/#remote-debugging` with them first, then ask them to click Allow. Never scan ports or retry without permission.\n" +
      "When `bb browser-automation open` returns a previewDirective, copy it into your next response exactly once as a standalone line before you continue working. Do not wrap it in backticks or a code fence, and do not invent or edit the session ID. The directive shows the user a live view of that headless browser in BB chat. Desktop and user-approved Chrome sessions return no directive.",
  }));
  async function executeCli(request: BrowserCliRequest, context: CliContext) {
    try {
      const input = { ...request.input };
      if (request.method === "open" && input.selection) {
        const target = input.selection.hostId.trim();
        const hosts = await ctx.hosts.list({ signal: context.signal });
        const idMatch = hosts.find((candidate) => candidate.id === target);
        const matches = idMatch
          ? [idMatch]
          : hosts.filter((candidate) => candidate.name === target);
        if (matches.length === 0)
          throw new Error(`Machine '${target}' was not found`);
        if (matches.length > 1)
          throw new Error(
            `Machine name '${target}' is ambiguous; use an exact host ID`,
          );
        input.selection = { ...input.selection, hostId: matches[0].id };
      }
      if (request.scriptFile) {
        if (!request.scriptHost)
          throw new Error("Script file requires an explicit source host");
        const path = resolveHostPath({
          rootPath: context.cwd ?? "",
          path: request.scriptFile,
        });
        if (path === null)
          throw new Error(
            "Invalid script file path; relative paths require the invoking CLI working directory",
          );
        const file = await ctx.files.onHost(request.scriptHost).read({
          path,
          signal: context.signal,
        });
        if (file.contentEncoding !== "utf8")
          throw new Error("Script file must be UTF-8 text");
        input.script = file.content;
      }
      const result = await dispatch(
        request.method,
        input,
        AbortSignal.any([
          context.signal ?? new AbortController().signal,
          ctx.signal,
        ]),
      );
      const output = outputSchema.safeParse(result);
      const previewed = previewOutputSchema.safeParse(result);
      const opened =
        request.method === "open" ? sessionSchema.safeParse(result) : null;
      const printable = opened?.success
        ? {
            ...opened.data,
            ...(opened.data.backend === "local"
              ? { previewDirective: previewDirective(opened.data.id) }
              : {}),
          }
        : output.success
          ? {
              ...output.data,
              hostId: (await owned(input.threadId, input.sessionId ?? ""))
                .session.hostId,
            }
          : previewed.success
            ? {
                session: previewed.data.session,
                frame: previewed.data.frame && {
                  sequence: previewed.data.frame.sequence,
                  mimeType: previewed.data.frame.mimeType,
                  width: previewed.data.frame.width,
                  height: previewed.data.frame.height,
                  url: previewed.data.frame.url,
                  title: previewed.data.frame.title,
                  bytes: Buffer.byteLength(previewed.data.frame.data, "base64"),
                },
              }
            : result;
      return {
        exitCode: output.success ? output.data.exitCode : 0,
        stdout: JSON.stringify(printable),
      };
    } catch (error) {
      throw browserCliFailure(error);
    }
  }
  ctx.cli.register(createBrowserAutomationCli({ execute: executeCli }));
  for (const event of [
    "threads/archived",
    "threads/deleted",
    "threads/failed",
  ] as const) {
    ctx.on(event, async ({ thread }: { thread: { id: string } }) => {
      threadLifecycles.get(thread.id)?.abort();
      threadLifecycles.delete(thread.id);
      const results = await Promise.allSettled(
        [...active.values()]
          .filter((record) => record.session.threadId === thread.id)
          .map((record) => finish(record, "closed")),
      );
      if (results.some((result) => result.status === "rejected")) {
        ctx.log.warn(
          `Browser Automation cleanup for thread ${thread.id} needs its host to reconnect`,
        );
      }
    });
  }
  ctx.on("browser-automation/host/exited", async ({ hostId }) => {
    await Promise.allSettled(
      [...active.values()]
        .filter((record) => record.session.hostId === hostId)
        .map((record) => finish(record, "closed")),
    );
  });
  ctx.effect(() => {
    const timer = setInterval(() => {
      for (const record of active.values()) {
        if (
          Date.now() < hardDeadline(record.session) &&
          (busy.get(record.session.id) ||
            Date.now() - record.lastUsed < idleTimeoutMs)
        )
          continue;
        const work = finish(record, "closed").then(
          () => {},
          () => {},
        );
        pending.add(work);
        void work.finally(() => pending.delete(work));
      }
    }, 1000);
    timer.unref();
    return async () => {
      clearInterval(timer);
      await Promise.allSettled(
        [...active.values()].map((record) => finish(record, "closed")),
      );
      await Promise.allSettled(pending);
    };
  });
}
