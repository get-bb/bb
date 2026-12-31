import {
  People,
  Http,
  Threads,
  Providers,
  Plugins,
  type Client,
  Background,
  Cli,
  Storage,
  type ServerBridgeTurnStartParams,
} from "@get-bb/plugin";
import { definePlugin, defineCli, cliCommand } from "@get-bb/plugin/server";
import { Connect } from "@get-bb/plugins/connect";
import { Mcp } from "@get-bb/plugins/mcp";
import { createSetup } from "./src/setup";
import { engineAsset, resources } from "./src/engine-assets";
import { resourcePath } from "./src/orbit";
import { randomUUID } from "node:crypto";
import {
  Dots,
  bootstrap,
  id,
  fileId,
  choice,
  type Dot,
  type Link,
} from "./contract";
import { client, DotsError, reason, type Binding } from "./src/api";
import { createCalls } from "./src/calls";
import { createLive } from "./src/live";
import { createAuth, type Session } from "./src/auth";
import { createBridge, defaultModel } from "./src/bridge";
import { store } from "./src/store";

export default definePlugin({
  experiment: "dots",
  inject: [Http, People, Threads, Providers, Background, Cli, Storage, Plugins],
  optional: [Connect, Mcp],
  provides: [Dots],
  apply(ctx) {
    let catalog:
      | { session: AbortSignal; expires: number; values: Promise<Dot[]> }
      | undefined;
    function directory(session: Session, force = false) {
      if (
        !catalog ||
        catalog.session !== session.signal ||
        force ||
        catalog.expires <= Date.now()
      ) {
        const values = client(session, ctx.signal).list();
        catalog = {
          session: session.signal,
          expires: Date.now() + 300000,
          values,
        };
        void values.catch(() => {
          if (catalog?.values === values) catalog = undefined;
        });
      }
      return catalog.values;
    }
    for (const asset of Object.keys(resources) as (keyof typeof resources)[]) {
      let request: ReturnType<typeof engineAsset> | undefined;
      ctx.http.route(
        "GET",
        resourcePath + asset,
        async () => {
          try {
            request ??= engineAsset(asset, ctx.signal);
            const bytes = await request;
            return new Response(bytes, {
              headers: {
                "Content-Type": "application/octet-stream",
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "private, max-age=31536000, immutable",
              },
            });
          } catch {
            request = undefined;
            return new Response(null, { status: 502 });
          }
        },
        { auth: "local", access: "everyone" },
      );
    }
    const rooms = store(ctx.storage.sqlite());
    let runner: ReturnType<typeof createBridge> | undefined;
    const issues = new Map<string, string>();
    const pending = new Map<
      string,
      { owner: string; binding: Binding; signal: AbortSignal }
    >();
    const adding = new Set<string>();
    async function ownerId() {
      const who = (await ctx.people.list()).find((person) => person.isOwner);
      if (!who) throw new DotsError("The bb owner is unavailable.");
      return who.id;
    }
    async function target(thread: string) {
      await ctx.people.require("viewer", { thread });
      const t = await ctx.threads.get(thread);
      if (t.providerId !== ctx.pluginId || t.archivedAt !== null)
        throw new DotsError("Not an active Dots thread.");
      return t;
    }
    async function access(thread: string) {
      return ctx.people.actAs({ thread }, async () => {
        const id = await ownerId();
        const { status } = await target(thread);
        return {
          owner: id,
          idle:
            status === "idle" ||
            (status === "error" && rooms.get(thread, id)?.syncing === true),
        };
      });
    }
    let remoteAccess: Client<typeof Connect> | undefined;
    let mcp: Client<typeof Mcp> | undefined;
    ctx.inject([Connect], (child) => {
      remoteAccess = child.connect;
      return () => {
        remoteAccess = undefined;
      };
    });
    ctx.inject([Mcp], (child) => {
      mcp = child.bbMcp;
      return () => {
        mcp = undefined;
      };
    });
    const setup = createSetup({
      connect: () => remoteAccess,
      mcp: () => mcp,
      async enable(id) {
        const { plugins } = await ctx.plugins.list();
        const plugin = plugins.find((p) => p.id === id);
        const name = id === "connect" ? "connect" : "mcp";
        if (!plugin || plugin.source !== "builtin:" + name)
          throw new DotsError("Check your installed bb plugins in Settings.");
        if (!plugin.enabled)
          await ctx.plugins.enable(id).catch(() => {
            throw new DotsError(
              "Could not start " + plugin.name + ". Check Settings → Plugins.",
            );
          });
      },
    });
    const calls = createCalls(linked, target, ctx.signal, (thread) =>
      runner?.wake(thread, true),
    );
    ctx.effect(() => () => {
      void calls.end();
    });
    const live = createLive(
      (thread) => provided.refresh("typing", thread),
      (thread) => {
        runner?.wake(thread);
        void runner?.poll(thread);
      },
    );
    ctx.effect(() => () => live.stop());
    const auth = createAuth(ctx.storage.directory(), () => {
      catalog = undefined;
      setup.reset();
      void calls.end();
      live.stop();
      provided.refresh("status");
      provided.refresh("list");
      for (const thread of rooms.threads()) {
        runner?.wake(thread);
        refresh(thread);
      }
      provided.refresh("links");
    });
    ctx.effect(() => () => auth.dispose());
    function refreshMetadata(thread: string) {
      provided.refresh("attachments", thread);
      provided.refresh("callHistory", thread);
      provided.refresh("reactions", thread);
    }
    function refresh(thread: string) {
      provided.refresh("links");
      provided.refresh("profile", thread);
      provided.refresh("bbConnection", thread);
      refreshMetadata(thread);
      provided.refresh("typing", thread);
      provided.refresh("recent", thread);
      provided.refresh("activity", thread);
    }
    async function api(signal: AbortSignal) {
      if (!auth.status().connected)
        throw new DotsError("Sign in under Settings → Plugins → Dots.");
      return client(await auth.read(), AbortSignal.any([ctx.signal, signal]));
    }
    async function list() {
      await ctx.people.requireOwner();
      if (!auth.status().connected) return [];
      try {
        const session = await auth.read();
        const dots = await directory(session, true);
        session.signal.throwIfAborted();
        for (const thread of rooms.threads())
          provided.refresh("profile", thread);
        return dots;
      } catch (e) {
        throw new Error(reason(e));
      }
    }
    async function profile(thread: string) {
      const link = await linked(thread);
      if (!link) return null;
      const { b, session } = link;
      const dots = await directory(session).catch(() => []);
      await target(thread);
      if (session.signal.aborted) return null;
      const current = dots.find(
        (d) => d.id === b.dot.id && d.shared === b.dot.shared,
      );
      return current ?? b.dot;
    }
    async function activity(thread: string) {
      await ctx.people.requireOwner();
      const who = await ownerId();
      await target(thread);
      const b = rooms.get(thread, who)?.binding;
      if (!b || !auth.status().connected) return null;
      try {
        const remote = await api(ctx.signal);
        await remote.verify();
        await remote.check(b);
        return await remote.activity(b);
      } catch (e) {
        throw new Error(reason(e));
      }
    }
    async function recent(thread: string) {
      const link = await linked(thread);
      if (!link) return [];
      const { b, session } = link;
      try {
        const remote = client(session, ctx.signal);
        await remote.verify();
        await remote.check(b);
        const { items } = await remote.history(b);
        return items.map(({ text, id, mine, at, reactions, attachments }) => ({
          attachments,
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
        if (
          !saved ||
          saved.binding.account !== session.account ||
          saved.binding.user !== session.user
        )
          continue;
        const t = await ctx.threads.get(threadId);
        result[saved.binding.dot.id] = {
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
      rooms.add(thread, who, intent.binding, null);
      pending.delete(ticket);
      refresh(thread);
    }
    async function claim(thread: string, who: string) {
      const metadata = await ctx.threads.metadata.get(thread);
      if (typeof metadata.dotsLink === "string")
        bind(thread, who, metadata.dotsLink);
    }
    async function add(id: string) {
      await ctx.people.requireOwner();
      const who = await ownerId();
      if (!auth.status().connected)
        throw new DotsError("Sign in under Settings → Plugins → Dots.");
      if (adding.has(id)) throw new DotsError("This Dot is being linked.");
      adding.add(id);
      const ticket = randomUUID();
      try {
        const session = await auth.read();
        const existing = rooms.find(who, session.account, session.user, id);
        if (existing) {
          session.signal.throwIfAborted();
          const t = await ctx.threads.get(existing);
          if (t.archivedAt !== null) await ctx.threads.unarchive(existing);
          await access(existing);
          report(existing, null);
          runner?.wake(existing);
          refresh(existing);
          return { threadId: existing };
        }
        const remote = client(session, ctx.signal);
        const dot = (await remote.list()).find((d) => d.id === id);
        if (!dot)
          throw new DotsError("Refresh your Dots and select an available Dot.");
        const binding = await remote.open(dot);
        remote.active.throwIfAborted();
        pending.set(ticket, { owner: who, binding, signal: remote.active });
        const thread = await ctx.threads.spawn({
          projectId: "proj_personal",
          environment: { type: "project-default" },
          providerId: ctx.pluginId,
          model: defaultModel.id,
          reasoningLevel: "medium",
          title: dot.name.slice(0, 120),
          visibility: "visible",
          pluginMetadata: { dotsLink: ticket },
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
        adding.delete(id);
      }
    }
    async function linked(thread: string) {
      await target(thread);
      const b = rooms.get(thread, await ownerId())?.binding;
      if (!b || !auth.status().connected) return null;
      const session = await auth.read();
      return b.account === session.account && b.user === session.user
        ? { b, session }
        : null;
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
        try {
          const link = await linked(thread).catch(() => null);
          if (!link || !rooms.hasFile(thread, message, file))
            return new Response(null, { status: 404 });
          const remote = client(
            link.session,
            AbortSignal.any([ctx.signal, req.raw.signal]),
          );
          await remote.verify();
          await remote.check(link.b);
          const response = await remote.file(link.b, file);
          await target(thread);
          remote.active.throwIfAborted();
          return response;
        } catch {
          return new Response(null, { status: 502 });
        }
      },
      { auth: "local", access: "everyone" },
    );
    async function bbConnection(thread: string) {
      await ctx.people.requireOwner();
      const dot = await profile(thread);
      if (!dot || dot.shared || dot.paused) return null;
      const session = await auth.read();
      return setup.status(client(session, ctx.signal).connector.linked);
    }
    async function setupBb(thread: string) {
      await ctx.people.requireOwner();
      try {
        const link = await linked(thread);
        if (!link || link.b.dot.shared)
          throw new DotsError("Choose a personal Dot.");
        const { b, session } = link;
        const remote = client(session, ctx.signal);
        async function verify() {
          await remote.personal(b);
          await remote.check(b);
          await target(thread);
          remote.active.throwIfAborted();
        }
        await remote.verify();
        await verify();
        const result = await setup.start(
          remote.active,
          remote.connector.linked,
          (url) => remote.connector.start(url, verify),
        );
        provided.refresh("bbConnection", thread);
        return result;
      } catch (e) {
        throw new Error(reason(e));
      }
    }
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
              const original = requests.get(e.data.retryOfRequestId);
              if (original) requests.set(e.data.requestId, original);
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
    async function typing(thread: string) {
      return (await linked(thread)) ? live.status(thread) : null;
    }
    const provided = ctx.provide(Dots, {
      typing,
      bbConnection,
      async setupBb(thread, call) {
        if (call.plugin !== "bb")
          throw new Error("Set up bb from your Dot’s Info panel.");
        return setupBb(thread);
      },
      async voice(input, call) {
        if (call.plugin !== "bb")
          throw new Error("Call a Dot from its thread.");
        await ctx.people.requireOwner();
        return calls.run(input).catch((e) => ({ error: reason(e) }));
      },
      async watch(thread, call) {
        if (call.plugin !== "bb") return false;
        const link = await linked(thread);
        if (!link) return false;
        const { session, b } = link;
        const remote = client(session, ctx.signal);
        await remote.verify();
        await remote.check(b);
        await target(thread);
        remote.active.throwIfAborted();
        if (live.watch(thread, b, session.signal, remote)) runner?.wake(thread);
        return true;
      },
      async choose(thread, input) {
        await ctx.people.require("editor", { thread });
        if (!(await linked(thread))) throw new DotsError("No Dot is linked.");
        const text = rooms.option(thread, input.messageId, input.selection);
        await ctx.threads.send(thread, [
          { type: "text", text, mentions: [] },
          {
            type: "text",
            text: JSON.stringify(input),
            visibility: "agent-only",
            mentions: [],
          },
        ]);
        return true;
      },
      async attachments(thread) {
        const link = await linked(thread);
        if (!link) return {};
        await indexMessages(thread);
        link.session.signal.throwIfAborted();
        return rooms.attachments(thread);
      },
      async callHistory(thread) {
        const link = await linked(thread);
        if (!link) return {};
        await indexMessages(thread);
        link.session.signal.throwIfAborted();
        return rooms.callHistory(thread);
      },
      async reactions(thread) {
        const link = await linked(thread);
        if (!link) return {};
        await indexMessages(thread);
        link.session.signal.throwIfAborted();
        return rooms.reactions(thread);
      },
      links,
      add: async (id, call) => {
        if (call.plugin !== "bb") throw new Error("Choose a Dot in Settings.");
        return add(id);
      },
      status: async () => {
        await ctx.people.requireOwner();
        return auth.status();
      },
      connect: async (call) => {
        await ctx.people.requireOwner();
        if (call.plugin !== "bb")
          throw new Error("Connect from Dots settings.");
        return auth.connect();
      },
      disconnect: async (call) => {
        await ctx.people.requireOwner();
        if (call.plugin !== "bb")
          throw new Error("Disconnect from Dots settings.");
        await calls.end();
        return auth.disconnect();
      },
      list,
      profile,
      recent,
      activity,
    });
    async function original(p: ServerBridgeTurnStartParams) {
      const events = await ctx.threads.events.list(p.threadId, {
        types: ["client/turn/requested", "turn/input/accepted"],
        order: "desc",
        limit: 100,
      });
      const event = events.find(
        (e) =>
          e.type === "client/turn/requested" &&
          e.data.requestId === p.clientRequestId,
      );
      if (event?.type !== "client/turn/requested")
        throw new DotsError("Could not verify the original message.");
      let input = event.data;
      if (input.retryOfRequestId) {
        const originalId = input.retryOfRequestId;
        const first = events.find(
          (e) =>
            e.type === "client/turn/requested" &&
            e.data.requestId === originalId,
        );
        if (
          first?.type !== "client/turn/requested" ||
          first.data.retryOfRequestId
        )
          throw new DotsError(
            "Cannot verify the original message. Send a new message.",
          );
        const attemptIds = new Set(
          events.flatMap((e) =>
            e.type === "client/turn/requested" &&
            (e.data.requestId === originalId ||
              e.data.retryOfRequestId === originalId)
              ? [e.data.requestId]
              : [],
          ),
        );
        if (
          events.some(
            (e) =>
              e.type === "turn/input/accepted" &&
              attemptIds.has(e.data.clientRequestId),
          ) ||
          input.input.length !== first.data.input.length ||
          !input.input.every((part, i) => {
            const previous = first.data.input[i];
            return (
              part.type === "text" &&
              part.visibility === "agent-only" &&
              previous?.type === "text" &&
              part.text === previous.text
            );
          })
        )
          throw new DotsError(
            "This retry does not match an undelivered message.",
          );
        input = first.data;
      }
      if (
        input.originPluginId === ctx.pluginId &&
        input.input.length === 1 &&
        input.input[0].type === "text" &&
        input.input[0].text === bootstrap &&
        input.input[0].visibility === "agent-only"
      )
        return null;
      const text = input.input
        .map((part) => {
          if (part.type !== "text")
            throw new DotsError("Dots currently accepts text only.");
          return part.visibility === "agent-only" ? "" : part.text;
        })
        .filter(Boolean)
        .join("\n")
        .trim();
      if (!text) throw new DotsError("Enter a text message.");
      const marker = input.input[1];
      if (
        input.originPluginId === ctx.pluginId &&
        marker?.type === "text" &&
        marker.visibility === "agent-only"
      ) {
        const selected = choice.parse(JSON.parse(marker.text));
        if (
          rooms.option(p.threadId, selected.messageId, selected.selection) !==
          text
        )
          throw new DotsError("The Dot's options changed.");
        return { text, request: input.requestId, choice: selected };
      }
      return { text, request: input.requestId };
    }
    ctx.providers.register({
      id: ctx.pluginId,
      displayName: "Dots",
      icon: "MessageSquare",
      placement: "server",
      visibility: "linked",
      strings: {
        signInHint: "Connect ChatGPT in Settings → Plugins → Dots.",
        expiredHint: "Reconnect ChatGPT in Dots settings.",
        installUrl: "https://chatgpt.com",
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
          feedback: (thread) => {
            refreshMetadata(thread);
            provided.refresh("recent", thread);
          },
          delivered: (thread) => live.delivered(thread),
          replied: (thread) => live.replied(thread),
          refresh,
          original,
        });
        runner = current;
        return {
          ...current.bridge,
          async dispose() {
            await current.bridge.dispose?.();
            if (runner === current) {
              runner = undefined;
            }
          },
        };
      },
    });
    ctx.on("threads/appended", ({ thread }) => {
      if (thread.providerId === ctx.pluginId) refreshMetadata(thread.id);
    });
    ctx.on("threads/archived", ({ thread }) => {
      if (thread.providerId !== ctx.pluginId) return;
      runner?.forget(thread.id);
      live.forget(thread.id);
      void calls.end(thread.id);
      report(thread.id, null);
      provided.refresh("links");
    });
    ctx.on("threads/unarchived", ({ thread }) => {
      if (thread.providerId !== ctx.pluginId) return;
      runner?.wake(thread.id);
      refresh(thread.id);
    });
    ctx.on("threads/deleted", ({ thread }) => {
      if (thread.providerId !== ctx.pluginId) return;
      runner?.forget(thread.id);
      live.forget(thread.id);
      void calls.end(thread.id);
      issues.delete(thread.id);
      rooms.remove(thread.id);
      refresh(thread.id);
    });
    ctx.background.service("sync", async (run) => {
      while (!run.signal.aborted) {
        live.tick();
        const current = runner;
        if (current && auth.status().connected) {
          const ids = rooms.threads();
          for (let i = 0; i < ids.length && !run.signal.aborted; i += 4)
            await Promise.all(ids.slice(i, i + 4).map((t) => current.poll(t)));
        }
        await run.sleep(3000);
      }
    });
    ctx.cli.register(
      defineCli({
        name: "dots",
        summary: "Your ChatGPT Dots",
        commands: {
          status: cliCommand({
            summary: "Show connection status",
            async run() {
              await ctx.people.requireOwner();
              return { exitCode: 0, stdout: JSON.stringify(auth.status()) };
            },
          }),
          list: cliCommand({
            summary: "List Dots",
            async run() {
              await ctx.people.requireOwner();
              return {
                exitCode: 0,
                stdout: JSON.stringify(
                  (await list())
                    .slice(0, 200)
                    .map(({ id, name, paused, shared, primary, portrait }) => ({
                      id,
                      name: name.slice(0, 120),
                      paused,
                      shared,
                      primary,
                      hasCharacter: !!portrait,
                    })),
                ),
              };
            },
          }),
          links: cliCommand({
            summary: "Show linked Dots and sync status",
            async run() {
              return { exitCode: 0, stdout: JSON.stringify(await links()) };
            },
          }),
          add: cliCommand({
            summary: "Add or resume a personal Dot thread",
            positionals: [
              {
                name: "dot",
                required: true,
                description: "ID from bb dots list",
              },
            ],
            async run({ positionals }) {
              return {
                exitCode: 0,
                stdout: JSON.stringify(await add(positionals.dot)),
              };
            },
          }),
          "bb-connection": cliCommand({
            summary: "Check ChatGPT’s access to this bb for a personal Dot",
            positionals: [
              {
                name: "thread",
                required: true,
                description: "Linked bb thread",
              },
            ],
            async run({ positionals }) {
              return {
                exitCode: 0,
                stdout: JSON.stringify(await bbConnection(positionals.thread)),
              };
            },
          }),
          "setup-bb": cliCommand({
            summary:
              "Enable bb connect and MCP, then register bb directly in ChatGPT. Open the private approval URL yourself. Approval gives ChatGPT full control of bb and its machines.",
            positionals: [
              {
                name: "thread",
                required: true,
                description: "Linked bb thread",
              },
            ],
            async run({ positionals }) {
              return {
                exitCode: 0,
                stdout: JSON.stringify(await setupBb(positionals.thread)),
              };
            },
          }),
          activity: cliCommand({
            summary: "List this Dot's active and paused automations",
            positionals: [
              {
                name: "thread",
                required: true,
                description: "Linked bb thread",
              },
            ],
            async run({ positionals }) {
              return {
                exitCode: 0,
                stdout: JSON.stringify(
                  (await activity(positionals.thread))?.map((t) => ({
                    ...t,
                    title: t.title.slice(0, 300),
                    status: t.status.slice(0, 160),
                  })) ?? null,
                ),
              };
            },
          }),
          typing: cliCommand({
            summary: "Check the pending Dot reply indicator",
            positionals: [
              {
                name: "thread",
                required: true,
                description: "Linked bb thread",
              },
            ],
            async run({ positionals }) {
              return {
                exitCode: 0,
                stdout: JSON.stringify(await typing(positionals.thread)),
              };
            },
          }),
          recent: cliCommand({
            summary: "Show the latest 20 room messages",
            positionals: [
              {
                name: "thread",
                required: true,
                description: "Linked bb thread",
              },
            ],
            async run({ positionals }) {
              return {
                exitCode: 0,
                stdout: JSON.stringify(
                  (await recent(positionals.thread)).map((m) => ({
                    ...m,
                    text: m.text.slice(0, 2500),
                    attachments: m.attachments?.files ?? [],
                    picker: m.attachments?.picker,
                    posts: m.attachments?.posts?.map((post) => post.kind),
                  })),
                ),
              };
            },
          }),
        },
      }),
    );
  },
});
