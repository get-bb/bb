import {
  Background,
  Cli,
  Http,
  People,
  Plugins,
  Providers,
  Storage,
  Threads,
  type Client,
  type ServerBridgeTurnStartParams,
} from "@get-bb/plugin";
import { cliCommand, defineCli, definePlugin } from "@get-bb/plugin/server";
import { Connect } from "@get-bb/plugins/connect";
import { Mcp } from "@get-bb/plugins/mcp";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  bootstrap,
  fileId,
  GrokBot,
  id,
  type Bot,
  type Link,
} from "./contract";
import { client, type Binding } from "./src/api";
import { createAuth, type Session } from "./src/auth";
import { createBbAccess } from "./src/bb-access";
import { createBridge, defaultModel } from "./src/bridge";
import { GrokBotError, reason } from "./src/errors";
import { createLive } from "./src/live";
import { store } from "./src/store";

const signIn = "Sign in under Settings → Plugins → Grok Bot.";

export default definePlugin({
  experiment: "grokBot",
  inject: [Http, People, Threads, Providers, Background, Cli, Storage, Plugins],
  optional: [Connect, Mcp],
  provides: [GrokBot],
  apply(ctx) {
    const rooms = store(ctx.storage.sqlite());
    let runner: ReturnType<typeof createBridge> | undefined;
    let owner: string | undefined;
    const issues = new Map<string, string>();
    const paused = new Set<string>();
    const pending = new Map<
      string,
      { owner: string; binding: Binding; signal: AbortSignal }
    >();
    const adding = new Set<string>();

    async function ownerId() {
      const who = (await ctx.people.list()).find((person) => person.isOwner);
      if (!who) throw new GrokBotError("The bb owner is unavailable.");
      owner = who.id;
      return who.id;
    }
    async function target(thread: string) {
      await ctx.people.require("viewer", { thread });
      const t = await ctx.threads.get(thread);
      if (t.providerId !== ctx.pluginId || t.archivedAt !== null)
        throw new GrokBotError("Not an active Grok Bot thread.");
      return t;
    }
    async function access(thread: string) {
      return ctx.people.actAs({ thread }, async () => {
        const who = await ownerId();
        const { status } = await target(thread);
        return {
          owner: who,
          idle:
            status === "idle" ||
            (status === "error" && rooms.get(thread, who)?.syncing === true),
        };
      });
    }
    let connect: Client<typeof Connect> | undefined;
    let mcp: Client<typeof Mcp> | undefined;
    ctx.inject([Connect], (child) => {
      connect = child.connect;
      return () => {
        connect = undefined;
      };
    });
    ctx.inject([Mcp], (child) => {
      mcp = child.bbMcp;
      return () => {
        mcp = undefined;
      };
    });
    const bbAccess = createBbAccess({
      connect: () => connect,
      mcp: () => mcp,
      async enable(id) {
        const source = id === "connect" ? "builtin:connect" : "builtin:mcp";
        const { plugins } = await ctx.plugins.list();
        const plugin = plugins.find((p) => p.id === id && p.source === source);
        if (!plugin)
          throw new GrokBotError(
            "Check your installed bb plugins in Settings.",
          );
        if (!plugin.enabled) await ctx.plugins.enable(id);
      },
    });
    async function withBbAccess<T>(
      run: (remote: Awaited<ReturnType<typeof api>>) => Promise<T>,
    ) {
      await ctx.people.requireOwner();
      try {
        return await run(await api(ctx.signal));
      } catch (e) {
        throw new Error(reason(e));
      }
    }
    async function readBbAccess() {
      await ctx.people.requireOwner();
      return auth.status().connected ? withBbAccess(bbAccess.status) : "off";
    }
    async function setupBb() {
      const approvalUrl = await withBbAccess(bbAccess.start);
      provided.refresh("bbAccess");
      return { approvalUrl };
    }
    async function removeBb() {
      await withBbAccess(bbAccess.remove);
      provided.refresh("bbAccess");
      return true;
    }
    const live = createLive({
      api: () => api(ctx.signal),
      targets: () => {
        const who = owner;
        if (!who || !auth.status().connected) return [];
        return rooms.threads().flatMap((thread) => {
          const saved = paused.has(thread) ? undefined : rooms.get(thread, who);
          return saved?.cursor
            ? [{ thread, binding: saved.binding, cursor: saved.cursor }]
            : [];
        });
      },
      changed: (thread) => provided.refresh("activity", thread),
      wake: (thread) => {
        runner?.wake(thread);
        void runner?.poll(thread);
      },
    });
    ctx.effect(() => () => live.stop());
    const auth = createAuth(ctx.storage.directory(), () => {
      live.stop();
      provided.refresh("status");
      provided.refresh("bbAccess");
      provided.refresh("list");
      provided.refresh("links");
      for (const thread of rooms.threads()) {
        runner?.wake(thread);
        refresh(thread);
      }
    });
    ctx.effect(() => () => auth.dispose());

    function refreshMetadata(thread: string) {
      provided.refresh("attachments", thread);
      provided.refresh("reactions", thread);
      provided.refresh("recent", thread);
    }
    function refresh(thread: string) {
      provided.refresh("links");
      provided.refresh("profile", thread);
      provided.refresh("activity", thread);
      refreshMetadata(thread);
    }
    async function api(signal: AbortSignal) {
      if (!auth.status().connected) throw new GrokBotError(signIn);
      const session = await auth.read().catch(() => {
        throw new GrokBotError(auth.status().error ?? signIn);
      });
      return client(session, AbortSignal.any([ctx.signal, signal]));
    }
    async function readBots() {
      const bots = await (await api(ctx.signal)).list();
      const who = await ownerId();
      const session = await auth.read();
      for (const thread of rooms.threads()) {
        const b = rooms.get(thread, who)?.binding;
        const bot = b && bots.find((found) => found.id === b.bot.id);
        if (!bot || !matches(b, session) || isDeepStrictEqual(bot, b.bot))
          continue;
        rooms.describe(thread, { ...b, bot });
        provided.refresh("profile", thread);
        const old = b.bot.name.slice(0, 120);
        const title = bot.name.slice(0, 120);
        if (title !== old && (await ctx.threads.get(thread)).title === old)
          await ctx.threads.update(thread, { title });
      }
      return bots;
    }
    async function list(): Promise<Bot[]> {
      await ctx.people.requireOwner();
      if (!auth.status().connected) return [];
      try {
        return await readBots();
      } catch (e) {
        throw new Error(reason(e));
      }
    }
    const matches = (b: Binding, session: Session) =>
      b.user === session.user && b.team === session.team;
    async function linked(thread: string) {
      await target(thread);
      const b = rooms.get(thread, await ownerId())?.binding;
      if (!b || !auth.status().connected) return null;
      const session = await auth.read();
      return matches(b, session) ? { b, session } : null;
    }
    async function recent(thread: string) {
      const link = await linked(thread);
      if (!link) return [];
      try {
        const items = await client(link.session, ctx.signal).recent(link.b);
        return items.map(({ id, text, mine, at, reactions }) => ({
          id,
          text,
          mine,
          at,
          reactions,
        }));
      } catch (e) {
        throw new Error(reason(e));
      }
    }
    async function links() {
      await ctx.people.requireOwner();
      const who = await ownerId();
      const result: Record<string, Link> = Object.create(null);
      if (!auth.status().connected) return result;
      const session = await auth.read();
      for (const threadId of rooms.threads()) {
        const saved = rooms.get(threadId, who);
        if (!saved || !matches(saved.binding, session)) continue;
        const t = await ctx.threads.get(threadId);
        result[saved.binding.bot.id] = {
          threadId,
          archived: t.archivedAt !== null,
          syncing: saved.syncing,
          error: issues.get(threadId) ?? null,
        };
      }
      return result;
    }
    function report(thread: string, error: string | null) {
      if ((issues.get(thread) ?? null) === error) return;
      if (error) issues.set(thread, error);
      else issues.delete(thread);
      provided.refresh("links");
    }
    function bind(thread: string, who: string, ticket: string) {
      const intent = pending.get(ticket);
      if (!intent || intent.owner !== who) return;
      intent.signal.throwIfAborted();
      rooms.add(thread, who, intent.binding);
      pending.delete(ticket);
      refresh(thread);
    }
    async function claim(thread: string, who: string) {
      const metadata = await ctx.threads.metadata.get(thread);
      if (typeof metadata.grokBotLink === "string")
        bind(thread, who, metadata.grokBotLink);
    }
    async function add(botId: string) {
      await ctx.people.requireOwner();
      const who = await ownerId();
      if (adding.has(botId))
        throw new GrokBotError("This bot is being linked.");
      adding.add(botId);
      const ticket = randomUUID();
      try {
        const remote = await api(ctx.signal);
        const session = await auth.read();
        const existing = rooms.find(who, session.user, session.team, botId);
        if (existing) {
          const t = await ctx.threads.get(existing);
          if (t.archivedAt !== null) await ctx.threads.unarchive(existing);
          await access(existing);
          report(existing, null);
          runner?.wake(existing);
          refresh(existing);
          return { threadId: existing };
        }
        const binding = await remote.open(botId);
        pending.set(ticket, { owner: who, binding, signal: remote.active });
        const thread = await ctx.threads.spawn({
          projectId: "proj_personal",
          environment: { type: "project-default" },
          providerId: ctx.pluginId,
          model: defaultModel.id,
          reasoningLevel: "medium",
          title: binding.bot.name.slice(0, 120),
          visibility: "visible",
          pluginMetadata: { grokBotLink: ticket },
          input: [
            {
              type: "text",
              text: bootstrap,
              visibility: "agent-only",
              mentions: [],
            },
          ],
        });
        await access(thread.id);
        bind(thread.id, who, ticket);
        return { threadId: thread.id };
      } catch (e) {
        throw new Error(reason(e));
      } finally {
        pending.delete(ticket);
        adding.delete(botId);
      }
    }
    ctx.http.route(
      "GET",
      "/attachment",
      async ({ req }) => {
        const thread = id.safeParse(req.query("thread")).data;
        const message = id.safeParse(req.query("message")).data;
        const file = fileId.safeParse(req.query("file")).data;
        if (!thread || !message || !file)
          return new Response(null, { status: 400 });
        const link = await linked(thread).catch(() => null);
        const path = link && rooms.path(thread, message, file);
        if (!link || !path) return new Response(null, { status: 404 });
        try {
          const response = await client(
            link.session,
            AbortSignal.any([ctx.signal, req.raw.signal]),
          ).file(link.b, path);
          await target(thread);
          return response;
        } catch {
          return new Response(null, { status: 502 });
        }
      },
      { auth: "local", access: "everyone" },
    );
    async function indexMessages(thread: string) {
      const ids = rooms.unindexed(thread);
      if (!ids.length) return;
      const seqs: number[] = [];
      const requests = new Map<string, number>();
      let afterSeq = rooms.lastSeq(thread);
      for (;;) {
        const events = await ctx.threads.events.list(thread, {
          types: [
            "item/completed",
            "client/turn/requested",
            "client/turn/rejected",
            "turn/input/accepted",
          ],
          order: "asc",
          afterSeq,
          limit: 100,
        });
        for (const e of events) {
          afterSeq = e.seq;
          if (e.type === "client/turn/requested") {
            if (e.data.retryOfRequestId) {
              const first = requests.get(e.data.retryOfRequestId);
              if (first) requests.set(e.data.requestId, first);
            } else if (
              e.data.input.some(
                (part) =>
                  part.type === "text" && part.visibility !== "agent-only",
              )
            )
              requests.set(e.data.requestId, e.seq);
          } else if (
            e.type === "client/turn/rejected" &&
            requests.has(e.data.requestId)
          ) {
            requests.set(e.data.requestId, e.seq);
          } else if (e.type === "turn/input/accepted") {
            const seq = requests.get(e.data.clientRequestId);
            if (seq) seqs.push(seq);
          } else if (
            e.type === "item/completed" &&
            ["agentMessage", "userMessage"].includes(e.data.item.type)
          )
            seqs.push(e.seq);
        }
        if (events.length < 100) break;
      }
      rooms.index(thread, ids, seqs);
    }
    async function indexed<T>(
      thread: string,
      read: (thread: string) => Record<string, T>,
    ) {
      const link = await linked(thread);
      if (!link) return {};
      await indexMessages(thread);
      link.session.signal.throwIfAborted();
      return read(thread);
    }
    const provided = ctx.provide(GrokBot, {
      links,
      list,
      recent,
      bbAccess: readBbAccess,
      setupBb: async (call) => {
        if (call.plugin !== "bb")
          throw new Error("Connect bb from Grok Bot settings.");
        return setupBb();
      },
      removeBb: async (call) => {
        if (call.plugin !== "bb")
          throw new Error("Remove bb from Grok Bot settings.");
        return removeBb();
      },
      status: async () => {
        await ctx.people.requireOwner();
        return auth.status();
      },
      connect: async (call) => {
        await ctx.people.requireOwner();
        if (call.plugin !== "bb")
          throw new Error("Connect from Grok Bot settings.");
        return auth.connect();
      },
      disconnect: async (call) => {
        await ctx.people.requireOwner();
        if (call.plugin !== "bb")
          throw new Error("Disconnect from Grok Bot settings.");
        return auth.disconnect();
      },
      add: async (botId, call) => {
        if (call.plugin !== "bb") throw new Error("Choose a bot in Settings.");
        return add(botId);
      },
      profile: async (thread) => (await linked(thread))?.b.bot ?? null,
      activity: async (thread) =>
        (await linked(thread)) ? live.status(thread) : null,
      attachments: (thread) => indexed(thread, rooms.attachments),
      reactions: (thread) => indexed(thread, rooms.reactions),
      async choose(thread, input) {
        await ctx.people.require("editor", { thread });
        const link = await linked(thread);
        if (!link) throw new Error("No bot is linked.");
        try {
          const value = rooms.option(thread, input.messageId, input.selection);
          await client(link.session, ctx.signal).respond(
            link.b,
            input.messageId,
            value,
          );
        } catch (e) {
          throw new Error(reason(e));
        }
        live.delivered(thread);
        runner?.wake(thread);
        void runner?.poll(thread);
        return true;
      },
      async answerApproval(thread, input, call) {
        await ctx.people.requireOwner();
        if (call.plugin !== "bb")
          throw new Error("Answer approvals in the thread or in Grok Bot.");
        const link = await linked(thread);
        if (!link) throw new Error("No bot is linked.");
        try {
          await client(link.session, ctx.signal).answerApproval(
            link.b,
            rooms.approval(thread, input.messageId),
            input.allow,
          );
        } catch (e) {
          throw new Error(reason(e));
        }
        live.delivered(thread);
        runner?.wake(thread);
        void runner?.poll(thread);
        return true;
      },
    });
    async function original(p: ServerBridgeTurnStartParams) {
      const events = await ctx.threads.events.list(p.threadId, {
        types: ["client/turn/requested"],
        order: "desc",
        limit: 100,
      });
      const find = (requestId: string) => {
        const event = events.find(
          (e) =>
            e.type === "client/turn/requested" &&
            e.data.requestId === requestId,
        );
        return event?.type === "client/turn/requested" ? event.data : undefined;
      };
      const latest = find(p.clientRequestId);
      const input = latest?.retryOfRequestId
        ? find(latest.retryOfRequestId)
        : latest;
      if (!input || input.retryOfRequestId)
        throw new GrokBotError(
          "Could not verify the original message. Send a new message.",
        );
      const [first] = input.input;
      if (
        input.originPluginId === ctx.pluginId &&
        input.input.length === 1 &&
        first.type === "text" &&
        first.text === bootstrap &&
        first.visibility === "agent-only"
      )
        return null;
      const text = input.input
        .map((part) => {
          if (part.type !== "text")
            throw new GrokBotError("Grok Bot threads accept text only.");
          return part.visibility === "agent-only" ? "" : part.text;
        })
        .filter(Boolean)
        .join("\n")
        .trim();
      if (!text) throw new GrokBotError("Enter a text message.");
      return { text, request: input.requestId };
    }
    ctx.providers.register({
      id: ctx.pluginId,
      displayName: "Grok Bot",
      icon: "Bot",
      placement: "server",
      visibility: "linked",
      strings: {
        signInHint: "Sign in under Settings → Plugins → Grok Bot.",
        expiredHint: "Sign in again in Grok Bot settings.",
        installUrl: "https://cursor.com",
      },
      maintenance: { health: false, usage: false, installation: false },
      capabilities: {
        supportsServiceTier: false,
        supportsNativeUserQuestion: false,
        fork: "none",
        supportsManualCompaction: false,
        supportsThreadArchive: false,
        supportsThreadRename: false,
        permissionModes: ["full"],
        reasoningLevels: ["medium"],
      },
      reasoningLevels: [{ id: "medium", label: "Default" }],
      composerActions: [],
      completedTurnDisplay: "flat",
      models: { fallback: [defaultModel] },
      serverBridge(host) {
        const current = createBridge(host, {
          rooms,
          access,
          api,
          claim,
          report,
          original,
          refresh,
          delivered: (thread) => live.delivered(thread),
          replied: (thread) => live.replied(thread),
        });
        runner = current;
        return {
          ...current.bridge,
          async dispose() {
            await current.bridge.dispose?.();
            if (runner === current) runner = undefined;
          },
        };
      },
    });
    ctx.on("threads/appended", ({ thread }) => {
      if (thread.providerId === ctx.pluginId) refreshMetadata(thread.id);
    });
    ctx.on("threads/archived", ({ thread }) => {
      if (thread.providerId !== ctx.pluginId) return;
      paused.add(thread.id);
      runner?.forget(thread.id);
      live.forget(thread.id);
      report(thread.id, null);
      provided.refresh("links");
    });
    ctx.on("threads/unarchived", ({ thread }) => {
      if (thread.providerId !== ctx.pluginId) return;
      paused.delete(thread.id);
      runner?.wake(thread.id);
      refresh(thread.id);
    });
    ctx.on("threads/deleted", ({ thread }) => {
      if (thread.providerId !== ctx.pluginId) return;
      paused.delete(thread.id);
      runner?.forget(thread.id);
      live.forget(thread.id);
      issues.delete(thread.id);
      rooms.remove(thread.id);
      refresh(thread.id);
    });
    ctx.background.service("sync", async (run) => {
      let nextProfiles = 0;
      while (!run.signal.aborted) {
        const current = runner;
        if (current && auth.status().connected) {
          live.tick();
          if (rooms.threads().length && nextProfiles <= Date.now()) {
            nextProfiles = Date.now() + 30 * 60_000;
            void readBots().catch(() => {});
          }
          const ids = rooms.threads().filter((t) => !paused.has(t));
          for (let i = 0; i < ids.length && !run.signal.aborted; i += 4)
            await Promise.all(ids.slice(i, i + 4).map((t) => current.poll(t)));
        }
        await run.sleep(3000);
      }
    });
    const output = (value: unknown) => ({
      exitCode: 0,
      stdout: JSON.stringify(value),
    });
    const threadArgument = [
      { name: "thread", required: true, description: "Linked bb thread" },
    ] as const;
    ctx.cli.register(
      defineCli({
        name: "grok-bot",
        summary: "Your Grok Bot conversations",
        commands: {
          status: cliCommand({
            summary: "Show connection status",
            async run() {
              await ctx.people.requireOwner();
              return output(auth.status());
            },
          }),
          list: cliCommand({
            summary: "List your bots",
            async run() {
              return output((await list()).slice(0, 200));
            },
          }),
          links: cliCommand({
            summary: "Show linked bots and sync status",
            async run() {
              return output(await links());
            },
          }),
          add: cliCommand({
            summary: "Add or resume a bot thread",
            positionals: [
              {
                name: "bot",
                required: true,
                description: "ID from bb grok-bot list",
              },
            ],
            async run({ positionals }) {
              return output(await add(positionals.bot));
            },
          }),
          "bb-access": cliCommand({
            summary:
              "Check whether your bots can use this bb: off, waiting, on",
            async run() {
              return output(await readBbAccess());
            },
          }),
          "setup-bb": cliCommand({
            summary:
              "Enable bb connect and MCP, then add bb to Grok Bot for all your bots. Open the private approval URL yourself. Approval gives all your bots full control of bb and its machines without asking each time.",
            async run() {
              return output(await setupBb());
            },
          }),
          "remove-bb": cliCommand({
            summary: "Remove bb from Grok Bot so your bots can't use it",
            async run() {
              return output(await removeBb());
            },
          }),
          activity: cliCommand({
            summary: "Check whether the bot is working or its reply failed",
            positionals: threadArgument,
            async run({ positionals }) {
              return output(
                (await linked(positionals.thread))
                  ? live.status(positionals.thread)
                  : null,
              );
            },
          }),
          recent: cliCommand({
            summary: "Show the latest messages in Grok Bot",
            positionals: threadArgument,
            async run({ positionals }) {
              return output(
                (await recent(positionals.thread)).map((m) => ({
                  ...m,
                  text: m.text.slice(0, 2500),
                })),
              );
            },
          }),
          choose: cliCommand({
            summary: "Answer a question the bot asked with one of its options",
            positionals: [
              ...threadArgument,
              {
                name: "message",
                required: true,
                description: "Message ID from bb grok-bot recent",
              },
              {
                name: "option",
                required: true,
                description: "Option number, starting at 1",
              },
            ],
            async run({ positionals }) {
              const link = await linked(positionals.thread);
              if (!link) throw new Error("No bot is linked.");
              await ctx.people.require("editor", {
                thread: positionals.thread,
              });
              const value = rooms.option(
                positionals.thread,
                positionals.message,
                Number(positionals.option) - 1,
              );
              await client(link.session, ctx.signal).respond(
                link.b,
                positionals.message,
                value,
              );
              runner?.wake(positionals.thread);
              return output({ answered: true });
            },
          }),
        },
      }),
    );
  },
});
