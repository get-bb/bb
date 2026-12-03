import { experimental_resolveHostPath as resolveHostPath } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import type {
  BbPluginApi,
  PluginCliContext,
  PluginRpcHandlers,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  hostContract,
  maxReleasedTabs,
  releasedTabSchema,
  rpcContract,
  sessionSchema,
  type PreviewOutput,
  type ReleasedTab,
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
    handoff: z
      .object({
        tabs: z.array(releasedTabSchema),
        released: z.boolean(),
      })
      .strict()
      .nullable()
      .default(null),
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
type Finished = { session: Session; tabs: ReleasedTab[] };
const idleTimeoutMs = 30 * 60_000;
const maxLifetimeMs = 8 * 60 * 60_000;
const hardDeadline = (session: Session) =>
  session.backend === "desktop"
    ? Math.min(session.expiresAt, session.createdAt + maxLifetimeMs)
    : session.createdAt + maxLifetimeMs;
const controlLost = (session: Session) =>
  Date.now() >= hardDeadline(session) ? "closed" : "stopped";
function siteOrigin(raw: string) {
  try {
    const { origin } = new URL(raw);
    return origin === "null" ? "" : origin;
  } catch {
    return "";
  }
}
const errorText = (reason: unknown) =>
  reason instanceof Error ? reason.message : String(reason);
const handoffRetryDelaysMs = [1_000, 2_000, 4_000, 8_000, 16_000];
const previewWaitMs = 5_000;
const runCallGraceMs = 10_000;
const keyFor = (threadId: string, sessionId: string) =>
  `sessions/${encodeURIComponent(threadId)}/${sessionId}`;

export default async function browserAutomationPlugin(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract: hostContract });
  const desktop = bb.sdk.experimental_desktopBrowsers;
  const active = new Map<string, RecordEntry>();
  const busy = new Map<string, number>();
  const pending = new Set<Promise<void>>();
  const cleanup = new Map<
    string,
    { state: "stopped" | "closed"; work: Promise<Finished> }
  >();
  const opening = new Map<string, AbortController>();
  const subscriptions = new Map<string, { dispose(): void }>();
  const lifecycle = new AbortController();
  const threadLifecycles = new Map<string, AbortController>();
  const save = (record: RecordEntry) =>
    bb.storage.kv.set(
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
  async function owned(threadId: string, sessionId: string) {
    const record = recordSchema.parse(
      await bb.storage.kv.get(keyFor(threadId, sessionId)),
    );
    if (record.session.threadId !== threadId || record.session.id !== sessionId)
      throw new Error("Session does not belong to this thread");
    return active.get(sessionId) ?? record;
  }
  function desktopScope(target: DesktopTarget) {
    return {
      hostId: target.hostId,
      instanceId: target.instanceId,
      generation: target.generation,
      threadId: target.threadId,
    };
  }
  async function handOff(
    record: RecordEntry,
    target: DesktopTarget,
    releaseUnlisted: boolean,
  ): Promise<{ tabs: ReleasedTab[]; failure: string | null }> {
    const scope = desktopScope(target);
    if (!target.handoff) {
      const listed = await desktop.listTabs(scope).then(
        ({ tabs }) => tabs,
        (reason: unknown) => errorText(reason),
      );
      if (typeof listed === "string" && !releaseUnlisted)
        return {
          tabs: [],
          failure: `its tabs could not be listed (${listed}). Control is still held; run stop again`,
        };
      let kept: Array<{ tabId: string; url: string }>;
      if (typeof listed === "string") {
        kept = [...new Set([...target.leasedTabIds, target.tabId])].map(
          (tabId) => ({ tabId, url: "" }),
        );
      } else {
        trackLeasedTabs(target, listed);
        const sessionTabIds = new Set(target.leasedTabIds);
        sessionTabIds.add(target.tabId);
        const scratch = target.owned
          ? listed.find(
              (tab) => tab.tabId === target.tabId && tab.url === "about:blank",
            )
          : undefined;
        const stillHeld = listed.some(
          (tab) => tab.control?.leaseId === target.leaseId,
        );
        if (scratch && stillHeld)
          await desktop
            .closeTab({ ...scope, tabId: scratch.tabId })
            .catch(() => {});
        kept = listed.filter(
          (tab) => sessionTabIds.has(tab.tabId) && tab.tabId !== scratch?.tabId,
        );
      }
      target.handoff = {
        tabs: kept.slice(0, maxReleasedTabs).map((tab, index) => ({
          tabId: tab.tabId,
          label: `Tab ${index + 1}`,
          origin: siteOrigin(tab.url),
        })),
        released: false,
      };
      target.owned = false;
      target.leasedTabIds = [];
      await save(record);
    }
    if (!target.handoff.released) {
      try {
        await desktop.releaseControl({ ...scope, leaseId: target.leaseId });
      } catch (reason) {
        return {
          tabs: target.handoff.tabs,
          failure: `control is not released yet (${errorText(reason)}). Run stop again before telling the user the tab is free`,
        };
      }
      target.handoff.released = true;
      await save(record);
    }
    return { tabs: target.handoff.tabs, failure: null };
  }
  async function releaseAndClose(
    target: DesktopTarget,
  ): Promise<PromiseSettledResult<unknown>[]> {
    const scope = desktopScope(target);
    await desktop.listTabs(scope).then(
      ({ tabs }) => trackLeasedTabs(target, tabs),
      () => {},
    );
    const results: PromiseSettledResult<unknown>[] = await Promise.allSettled([
      desktop.releaseControl({ ...scope, leaseId: target.leaseId }),
    ]);
    const createdTabIds = new Set(target.leasedTabIds);
    if (target.owned) createdTabIds.add(target.tabId);
    else createdTabIds.delete(target.tabId);
    if (createdTabIds.size > 0)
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
    releaseUnlisted = false,
  ): Promise<Finished> {
    const existing = cleanup.get(record.session.id);
    if (existing) {
      if (existing.state === "closed" || existing.state === requested)
        return existing.work;
      await existing.work.catch(() => {});
      return finish(record, requested, releaseUnlisted);
    }
    const previous = recordSchema.safeParse(
      await bb.storage.kv.get(
        keyFor(record.session.threadId, record.session.id),
      ),
    );
    if (cleanup.has(record.session.id))
      return finish(record, requested, releaseUnlisted);
    const storedHandoff = previous.success
      ? previous.data.desktop?.handoff
      : null;
    if (requested === "stopped" && previous.success && storedHandoff?.released)
      return { session: previous.data.session, tabs: storedHandoff.tabs };
    const closed =
      record.session.state === "closed" ||
      (previous.success && previous.data.session.state === "closed");
    if (
      previous.success &&
      previous.data.session.state === "closed" &&
      !previous.data.cleanupPending
    )
      return {
        session: previous.data.session,
        tabs: previous.data.desktop?.handoff?.tabs ?? [],
      };
    const state = closed ? "closed" : requested;
    const work = (async () => {
      const { session } = record;
      const handingOff =
        record.desktop !== null &&
        (record.desktop.handoff !== null ||
          state === "stopped" ||
          session.state === "stopped");
      opening.get(session.id)?.abort();
      if (state === "closed") active.delete(session.id);
      else active.set(session.id, record);
      subscriptions.get(session.id)?.dispose();
      subscriptions.delete(session.id);
      session.state = state;
      record.cleanupPending = true;
      await save(record);
      const [hostResults, handoff, desktopResults] = await Promise.all([
        Promise.allSettled([
          host.call(
            "close",
            { sessionId: session.id },
            { hostId: session.hostId, signal: AbortSignal.timeout(10_000) },
          ),
        ]),
        record.desktop && handingOff
          ? handOff(record, record.desktop, releaseUnlisted)
          : null,
        record.desktop && !handingOff ? releaseAndClose(record.desktop) : [],
      ]);
      const failures = [...hostResults, ...desktopResults].flatMap((result) =>
        result.status === "rejected" ? [errorText(result.reason)] : [],
      );
      record.cleanupPending = failures.length > 0 || Boolean(handoff?.failure);
      await save(record);
      if (failures.length > 0)
        bb.log.warn(
          `Browser Automation cleanup on host ${session.hostId} failed: ${failures.join("; ")}`,
        );
      if (handoff?.failure)
        throw new Error(`Browser session ${state}, but ${handoff.failure}.`);
      if (failures.length > 0 && !(state === "stopped" && handoff))
        throw new Error(
          `Browser session ${state}, but cleanup on host ${session.hostId} failed: ${failures.join("; ")}. Run ${state === "stopped" ? "stop" : "close"} again to retry.`,
        );
      return { session, tabs: handoff?.tabs ?? [] };
    })();
    cleanup.set(record.session.id, { state, work });
    try {
      return await work;
    } finally {
      cleanup.delete(record.session.id);
    }
  }
  const handoffRetries = new Map<string, ReturnType<typeof setTimeout>>();
  function stopOrCloseInBackground(record: RecordEntry) {
    if (controlLost(record.session) === "closed")
      void finish(record, "closed").catch(() => {});
    else void stopInBackground(record);
  }
  async function stopInBackground(
    record: RecordEntry,
    attempt = 0,
  ): Promise<void> {
    const finalAttempt = attempt >= handoffRetryDelaysMs.length;
    await finish(record, "stopped", finalAttempt).then(
      () => {},
      () => {
        const handoff = record.desktop?.handoff;
        if (
          finalAttempt ||
          !record.desktop ||
          handoff?.released ||
          record.session.state === "closed" ||
          lifecycle.signal.aborted
        )
          return;
        const retry = setTimeout(() => {
          handoffRetries.delete(record.session.id);
          void stopInBackground(record, attempt + 1);
        }, handoffRetryDelaysMs[attempt]);
        retry.unref?.();
        handoffRetries.set(record.session.id, retry);
      },
    );
  }
  const unfinished: RecordEntry[] = [];
  for (const key of await bb.storage.kv.list("sessions/")) {
    const parsed = recordSchema.safeParse(await bb.storage.kv.get(key));
    if (!parsed.success) continue;
    if (parsed.data.session.state === "closed" && !parsed.data.cleanupPending)
      continue;
    unfinished.push(parsed.data);
  }
  bb.background.service("restart-cleanup", {
    async start() {
      for (const record of unfinished.splice(0))
        await finish(record, "closed").catch(() =>
          bb.log.warn(
            "Browser Automation restart cleanup will need the owning desktop to reconnect",
          ),
        );
    },
  });
  async function open(
    input: z.output<typeof rpcContract.open.input>,
    signal: AbortSignal,
  ): Promise<Session> {
    let threadLifecycle = threadLifecycles.get(input.threadId);
    if (!threadLifecycle) {
      threadLifecycle = new AbortController();
      threadLifecycles.set(input.threadId, threadLifecycle);
    }
    signal = AbortSignal.any([signal, threadLifecycle.signal]);
    signal.throwIfAborted();
    await bb.sdk.threads.get({ threadId: input.threadId });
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
          handoff: null,
        };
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
        const runtime = await host.call(
          "prepare",
          {},
          { hostId: session.hostId, signal },
        );
        if (runtime.status === "ready") break;
        bb.log.info(
          `DevBrowser runtime on host ${session.hostId}: ${runtime.detail}`,
        );
      }
      await host.call(
        "open",
        {
          sessionId: session.id,
          ...(connectionUrl === undefined ? {} : { connectionUrl }),
          expiresAt: hardDeadline(session),
          idleTimeoutMs,
        },
        { hostId: session.hostId, signal },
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
              if (session.state !== "ready") return;
              if (trackLeasedTabs(target, result.tabs))
                void save(record).catch(() => {});
              if (
                !result.tabs.some(
                  (tab) => tab.control?.leaseId === target.leaseId,
                )
              )
                stopOrCloseInBackground(record);
            },
            onError() {
              stopOrCloseInBackground(record);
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
      bb.log.warn(
        `Browser Automation could not persist session activity: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  async function run(
    input: z.output<typeof rpcContract.run.input>,
    signal: AbortSignal,
  ): Promise<RunOutput> {
    const record = await owned(input.threadId, input.sessionId);
    if (
      record.session.state !== "ready" ||
      Date.now() >= hardDeadline(record.session) ||
      (!busy.get(input.sessionId) && Date.now() >= record.session.expiresAt)
    )
      throw new Error("Session stopped or expired; open a new session");
    busy.set(input.sessionId, (busy.get(input.sessionId) ?? 0) + 1);
    try {
      await touch(record);
      const result = await host.call(
        "run",
        {
          sessionId: input.sessionId,
          script: input.script,
          timeoutMs: input.timeoutMs,
        },
        {
          hostId: record.session.hostId,
          signal,
          timeoutMs: input.timeoutMs + runCallGraceMs,
        },
      );
      if (result.exitCode === 124) await stopInBackground(record);
      return result;
    } catch (error) {
      await stopInBackground(record);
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
    input: z.output<typeof rpcContract.preview.input>,
    signal: AbortSignal,
  ): Promise<PreviewOutput> {
    const { session } = await owned(input.threadId, input.sessionId);
    if (
      session.backend !== "local" ||
      session.state !== "ready" ||
      Date.now() >= session.expiresAt
    )
      return { session, frame: null };
    const { frame } = await host.call(
      "preview",
      {
        sessionId: session.id,
        afterSequence: input.afterSequence,
        waitMs: previewWaitMs,
        size: input.size,
      },
      { hostId: session.hostId, signal },
    );
    return { session, frame };
  }
  function handlers(
    signal: AbortSignal,
  ): PluginRpcHandlers<typeof rpcContract> {
    return {
      open: (input) => open(input, signal),
      async list({ threadId }) {
        const records = await Promise.all(
          (
            await bb.storage.kv.list(
              `sessions/${encodeURIComponent(threadId)}/`,
            )
          )
            .slice(-64)
            .map(
              async (key) =>
                recordSchema.parse(await bb.storage.kv.get(key)).session,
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
      async stop(input) {
        const { session, tabs } = await finish(
          await owned(input.threadId, input.sessionId),
          "stopped",
        );
        return { ...session, tabs };
      },
      close: async (input) =>
        (await finish(await owned(input.threadId, input.sessionId), "closed"))
          .session,
    };
  }
  bb.rpc.register(rpcContract, handlers(lifecycle.signal));
  function dispatch(
    method: BrowserCliMethod,
    input: unknown,
    signal: AbortSignal,
  ) {
    const h = handlers(signal);
    switch (method) {
      case "open":
        return h.open(rpcContract.open.input.parse(input));
      case "list":
        return h.list(rpcContract.list.input.parse(input));
      case "run":
        return h.run(rpcContract.run.input.parse(input));
      case "pages":
        return h.pages(rpcContract.pages.input.parse(input));
      case "screenshot":
        return h.screenshot(rpcContract.screenshot.input.parse(input));
      case "preview":
        return h.preview(rpcContract.preview.input.parse(input));
      case "stop":
        return h.stop(rpcContract.stop.input.parse(input));
      case "close":
        return h.close(rpcContract.close.input.parse(input));
    }
  }
  bb.agents.configure(() => ({
    tools: [],
    skills: ["browser-automation"],
    instructions:
      'When `bb browser-automation open` returns a previewDirective, copy it into your next response exactly once as a standalone line before you continue working. Do not wrap it in backticks or a code fence, and do not invent or edit the session ID. The directive shows the user a live view of that headless browser in BB chat. Desktop sessions return no directive. Before asking the user to act in a desktop browser tab (sign in, 2FA, approve), run `bb browser-automation stop <session-id> --json` so they can use the tab without Take over, and only after it succeeds tell them the tab is free, naming it by the site (and label) it prints, never its URL or title. If stop fails, the tab is not handed over yet; run stop again. After they reply, resume with `open --tab <tabId>`, run `pages`, and pass the `id` of the entry with `name: null` to `browser.getPage`; do not match by URL or use `getPage("main")`.',
  }));
  async function executeCli(
    request: BrowserCliRequest,
    context: PluginCliContext,
  ) {
    try {
      const input = { ...request.input };
      if (request.method === "open" && input.selection) {
        const target = input.selection.hostId.trim();
        const hosts = await bb.sdk.hosts.list({ signal: context.signal });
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
        const file = await bb.sdk.files.read({
          hostId: request.scriptHost,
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
          lifecycle.signal,
        ]),
      );
      const output = rpcContract.run.output.safeParse(result);
      const previewed = rpcContract.preview.output.safeParse(result);
      const opened =
        request.method === "open"
          ? rpcContract.open.output.safeParse(result)
          : null;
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
  bb.cli.register(createBrowserAutomationCli({ execute: executeCli }));
  for (const event of [
    "thread.archived",
    "thread.deleted",
    "thread.failed",
  ] as const) {
    bb.events.on(event, async ({ thread }) => {
      threadLifecycles.get(thread.id)?.abort();
      threadLifecycles.delete(thread.id);
      const results = await Promise.allSettled(
        [...active.values()]
          .filter((record) => record.session.threadId === thread.id)
          .map((record) => finish(record, "closed")),
      );
      if (results.some((result) => result.status === "rejected")) {
        bb.log.warn(
          `Browser Automation cleanup for thread ${thread.id} needs its host to reconnect`,
        );
      }
    });
  }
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
  host.experimental_onWorkerExit(async ({ hostId }) => {
    await Promise.allSettled(
      [...active.values()]
        .filter((record) => record.session.hostId === hostId)
        .map((record) => finish(record, "closed")),
    );
  });
  bb.onDispose(async () => {
    lifecycle.abort();
    clearInterval(timer);
    for (const retry of handoffRetries.values()) clearTimeout(retry);
    handoffRetries.clear();
    await Promise.allSettled(
      [...active.values()].map((record) => finish(record, "closed")),
    );
    await Promise.allSettled(pending);
  });
}
