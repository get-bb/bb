import { AsyncLocalStorage } from "node:async_hooks";
import {
  accept,
  audit,
  type AuditRecord,
  type Caller,
  errorResponse,
  fail,
  models,
  type Op,
  OpError,
  pages as pagesContract,
  push,
  SYSTEM_CALLER,
  threadNeed,
  threads,
  timeline,
  server,
  uploads as uploadsContract,
  users,
} from "@do-code/plugin";
import { BodyTooLarge, CONNECT_PATH, declaredTooLarge, readLimited } from "@do-code/protocol";
import type { Actor, ActorHost } from "@do-code/runtime";
import { migrateAppDatabase } from "./app/schema.ts";
import {
  admitMember,
  agentRefusal,
  listOwners,
  listPeople,
  type Member,
  readersOfThread,
  removeMember as forgetMember,
  threadAccess,
  onlyTheCreator,
  threadRefusal,
} from "./app/access.ts";
import { accessEnded, endStreams } from "./gateway/streams.ts";
import { implementCore } from "./gateway/core.ts";
import { ReaderHolds } from "./gateway/holds.ts";
import { announceReaders, threadDirectory } from "./gateway/directory.ts";
import type { Platform } from "./platform.ts";
import { createRealm, type RealmHost, realmLog } from "./realm.ts";
import { serveMachineDoor } from "./machine-doors.ts";
import {
  deploymentPageReads,
  implementPages,
  linkSecret,
  nothingHere,
  PAGES_PREFIX,
  servePage,
} from "./pages.ts";
import { implementUploads, receiveUpload, UPLOADS_PREFIX } from "./uploads.ts";
import {
  openPreviewSocket,
  PREVIEW_USE_EVERY_MS,
  type PreviewDeps,
  type PreviewSocket,
  previewAddress,
  previewStore,
  seldom,
  servePreview,
  VIA_PREVIEW_HEADER,
} from "./previews.ts";
import { callActor, tell } from "./rpc.ts";
import { type AppCalls, createThreadActor } from "./thread/actor.ts";
import { idleTokensOf } from "./thread/idle-compaction.ts";
import { createStoreActor } from "./store/actor.ts";
import { personStore, SERVER_STORE } from "./store/ids.ts";

/** Whether an operation's input declares a field: an object schema that names it. */
function declaresField(op: Op, field: string): boolean {
  const properties = (op.input as { properties?: Record<string, unknown> }).properties;
  return properties !== undefined && Object.hasOwn(properties, field);
}

export type { Member } from "./app/access.ts";

/** A message can carry a few scaled-down pictures with its words. */
const MAX_BODY_BYTES = 3 * 1024 * 1024;
/** The app's own part taking this long to start is said in the log. */
const SLOW_START_MS = 50;

/**
 * What trusted plugins read their settings from. The auth secret is there even where it was
 * made on first start and not set by hand: what a plugin keeps sealed is sealed under it.
 */
const envFor = (platform: Platform): Readonly<Record<string, string | undefined>> => ({
  ...platform.env,
  DOCODE_AUTH_SECRET: platform.env.DOCODE_AUTH_SECRET ?? platform.config.authSecret,
});

const CORE_CONTRACTS = [
  server,
  threads,
  models,
  users,
  push,
  audit,
  timeline,
  pagesContract,
  uploadsContract,
];

const json = (value: unknown, status = 200) => Response.json(value, { status });
const refuse = (status: number, error: string, code: string) => json({ error, code }, status);

export { CONNECT_PATH };
/**
 * What the daemon asks before it has a token, and so before anyone could be signed in on that
 * computer. Each is answered by an operation of the plugin that owns paired computers, called
 * as nobody: the pairing's own secrets are what guards them.
 */
const DAEMON_CALLS: Readonly<Record<string, string>> = {
  "/api/computers/pair/start": "machines.pairStart",
  "/api/computers/pair/poll": "machines.pairPoll",
  "/api/computers/enroll": "machines.enroll",
};
const DAEMON_AUTH = "machines.daemonAuth";
/** The daemon asks without a session, so the call is the deployment's own. */
const AS_DAEMON: Caller = { ...SYSTEM_CALLER, door: "http", via: ["daemon"] };
const AS_GATEWAY: Caller = { ...SYSTEM_CALLER, door: "http", via: ["gateway"] };
/**
 * One deployment: the gateway, and the factories of its actors. Built from a platform, which is
 * what the runtime provides (`platform.node.ts`).
 */
export type Deployment = {
  readonly platform: Platform;
  /**
   * Make one call as a member the platform vouched for (bb box's caller token). Decides what
   * they are in the thread the call names, from the app database and never
   * from what the input says, and carries the call to where it runs. Throws `OpError`.
   */
  call(member: Member, name: string, input: unknown, signal?: AbortSignal): Promise<unknown>;
  /** Whether a member may follow a thread: what `threadAccess` says. */
  mayRead(member: Member, threadId: string): Promise<boolean>;
  /**
   * Write down a member as the platform says they are, before any call of theirs: everyone the
   * platform's member list has, at start, so that their names are known. False, and nothing
   * written, for a member the platform removed (`removeMember`): they never come back.
   */
  admit(member: Member): Promise<boolean>;
  /**
   * A member the platform removed: they are no longer a member, and what they had open of its
   * threads here (a terminal they followed) ends. The platform has ended their sign-ins
   * and every connection of theirs already.
   */
  removeMember(memberId: string): Promise<void>;
  /** Every operation a member may call, by name: not the internal ones. */
  operations(): Promise<ReadonlyMap<string, Op>>;
  /**
   * The few requests that are not operations, each a route of its own until it is one of the
   * platform's open or raw routes (bb box's slices 3 and 4): what the daemon asks while it pairs
   * and connects, a page or a file under its signed link, an upload to its signed place, a
   * terminal's output and a machine's port, and a preview's host. `member` is who the platform
   * says is asking, or null on an open route. Undefined when the request is none of these.
   */
  serve(request: Request, member: Member | null): Promise<Response | undefined>;
  /**
   * A request to a link the server signed, on bb box's open routes (`linksUrl`): `/pages` for a
   * page, a picture or a file, `/uploads` for a place to upload to. `request`'s path is what
   * follows the route's prefix. Anyone on the network may ask, with no session: without a good
   * signature it answers `nothingHere`, whatever the path, the method or what is there.
   */
  serveLink(route: "pages" | "uploads", request: Request): Promise<Response>;
  threadActor(host: ActorHost): Actor;
  storeActor(host: ActorHost): Actor;
  /**
   * Check a daemon's request to connect, by the token it was given when its computer was paired.
   * Resolves with the computer whose link takes the socket, or undefined when the token is not
   * one: never issued, or its computer has been removed.
   */
  admitDaemon(request: Request): Promise<{ computerId: string; request: Request } | undefined>;
  /**
   * A WebSocket asked of a preview's host, opened to the machine's port: accept the browser's
   * socket with its `protocol` and hand it to `attach`. Undefined when the host is no preview's,
   * and a `Response` when the socket is refused.
   */
  previewSocket(request: Request): Promise<PreviewSocket | Response | undefined>;
  /** Runs operations as a caller, for code inside the deployment. */
  readonly app: AppCalls;
  /**
   * Let go of what the gateway's plugins hold: for a process that closes its deployment and
   * goes on living. The actors are the platform's to close.
   */
  dispose(): Promise<void>;
};

export function createDeployment(platform: Platform): Deployment {
  const pluginEnv = envFor(platform);
  /**
   * The threads whose readers are changing, held quiet until the platform has cut off those who
   * lost them; the ones a process before this left are read and seen through at once.
   */
  const holds = new ReaderHolds(platform);
  if (platform.live !== undefined) {
    void holds.load().catch((error: unknown) => platform.onReport?.(error));
  }
  const address = previewAddress(platform.env);
  const previews: PreviewDeps = {
    address,
    store: previewStore(platform.db, address),
    computers: platform.computers,
    now: () => Date.now(),
  };
  /** What came through a preview is a machine's server asking, and is never answered as the app. */
  const loop = (request: Request) =>
    request.headers.has(VIA_PREVIEW_HEADER)
      ? refuse(508, "A preview cannot load the app itself", "forbidden")
      : undefined;
  /**
   * What is kept is the realm and never the promise of one: a request that finds no realm builds
   * its own, and the first to finish is kept.
   */
  let realm: RealmHost | undefined;
  /**
   * Notes sent on the way that nothing waits for: a line of the audit log, word of an event.
   * A request waits for its own before it answers, because a runtime may drop what is still in
   * flight once the answer has gone.
   */
  const notes = new AsyncLocalStorage<Promise<unknown>[]>();
  const later = (note: Promise<unknown>) => void notes.getStore()?.push(note);
  /**
   * Someone looking at a preview is using the machine behind it: the thread is told, so that a
   * sandbox of its own is not stopped as idle under them. Seldom, and never a write for every
   * request: once for a machine every `PREVIEW_USE_EVERY_MS`, and the thread writes it down no
   * more often than that itself. Without the machines plugin there is nothing to tell.
   */
  const lookedAt = seldom(PREVIEW_USE_EVERY_MS, previews.now);
  previews.used = (preview) => {
    if (!lookedAt(`${preview.threadId}\n${preview.machineId}`)) return;
    later(
      (async () => {
        const op = (await catalogued()).ops.get("machines.noteUse");
        if (op === undefined) return;
        const input = { threadId: preview.threadId, machineId: preview.machineId };
        await (await appRealm()).call(AS_GATEWAY, op, input as never);
      })().catch(() => {
        // The preview was served all the same; the next use past the interval tells it again.
      }),
    );
  };
  /** The app's public address, for a link handed to someone (bb box's `BB_OPEN_URL`). */
  const origin = platform.config.baseUrl ?? "http://localhost";

  // What is done here is kept in the server's log. What is done in a person's own store is kept
  // there, by that store.
  const audited = (entry: AuditRecord) => {
    later(tell(platform.stores.get(SERVER_STORE), "/audit", { entry }, platform.onReport));
  };

  const appRealm = async (): Promise<RealmHost> => {
    if (realm !== undefined) return realm;
    {
      const began = Date.now();
      await migrateAppDatabase(platform.db);
      const migrated = Date.now();
      const host = createRealm({
        realm: "app",
        plugins: platform.plugins,
        now: () => Date.now(),
        log: realmLog((error) => platform.onReport?.(error)),
        record: audited,
        home: (op) => op.scope === "app",
        forward: async (op, input, call) => {
          if (op.scope === "thread") {
            const threadId = (input as { threadId?: unknown } | null)?.threadId;
            if (typeof threadId !== "string") fail("invalid", `${op.name} needs a threadId`);
            // A thread's agent reaches another thread only where the person it answers may.
            const refused = await agentRefusal(platform.db, call.caller, threadId as string);
            if (refused !== null) throw new OpError(refused.code, refused.message);
            return callActor(platform.threads.get(threadId as string), op, input, call);
          }
          // What a person keeps for themselves is in their own store: only theirs is reached,
          // or, by an internal operation, the one it names.
          const own = op.own?.(input as never) ?? false;
          if (own !== false) {
            const userId = typeof own === "string" && op.internal ? own : call.caller.user;
            if (userId === null) fail("not_found", `${op.name} asks for a person's own store`);
            return callActor(platform.stores.get(personStore(userId!)), op, input, call);
          }
          return callActor(platform.stores.get(SERVER_STORE), op, input, call);
        },
        emitted: (event, payload, audience) => {
          later(
            tell(
              platform.stores.get(SERVER_STORE),
              "/emit",
              { name: event.name, payload, ...audience },
              platform.onReport,
            ),
          );
        },
        db: platform.db,
        env: pluginEnv,
        computers: platform.computers,
        person: (userId) => directory.person(userId),
      });
      implementCore(host, platform, holds);
      implementPages(host, platform);
      implementUploads(host, platform);
      await host.start();
      // The call that needed the app's own part first waits for it: one line when it was slow.
      if (Date.now() - began >= SLOW_START_MS) {
        const fields = { ms: Date.now() - began, migrate: migrated - began };
        console.log(`[app] slow start ${JSON.stringify(fields)}`);
      }
      return (realm ??= host);
    }
  };

  const app: AppCalls = {
    call: async (caller, op, input, signal) =>
      (await appRealm()).call(caller, op, input as never, signal),
  };

  /** Every operation of the deployment, core's and the plugins', by name. */
  const catalogue = async () => {
    const host = await appRealm();
    const ops = new Map<string, Op>();
    const add = (members: Readonly<Record<string, { type: string; name: string }>>) => {
      for (const member of Object.values(members)) {
        if (member.type === "op") ops.set(member.name, member as Op);
      }
    };
    for (const contract of CORE_CONTRACTS) add(contract);
    for (const { members } of host.kernel.contracts()) add(members);
    return { ops };
  };
  const directory = threadDirectory(() => platform);
  let known: Awaited<ReturnType<typeof catalogue>> | undefined;
  const catalogued = async () => (known ??= await catalogue());

  /**
   * Each member as the platform last said they were: written before their first call, and again
   * when their name, address or role is no longer what was written.
   */
  let tablesReady: Promise<void> | undefined;
  const ready = () =>
    (tablesReady ??= migrateAppDatabase(platform.db).catch((error: unknown) => {
      tablesReady = undefined;
      throw error;
    }));
  const admitted = new Map<string, string>();
  /** Removed in this process: a call admitted before its removal is not taken as admitted after. */
  const removed = new Set<string>();
  const admit = async (member: Member): Promise<boolean> => {
    if (removed.has(member.id)) return false;
    await ready();
    const said = JSON.stringify([member.name, member.email, member.role]);
    if (admitted.get(member.id) === said) return true;
    if (!(await admitMember(platform.db, member))) {
      removed.add(member.id);
      return false;
    }
    if (removed.has(member.id)) return false;
    admitted.set(member.id, said);
    return true;
  };
  const admitOrRefuse = async (member: Member): Promise<void> => {
    if (!(await admit(member))) {
      throw new OpError("forbidden", "You are no longer a member here.");
    }
  };

  /**
   * Who is calling, decided here from the member the platform vouched for and the app database,
   * never from what the input says: what the person is (the platform's role), and whether they
   * may reach the thread it names. The thread is read only from a field the operation declares,
   * in input its contract has already accepted: the platform lets other fields through, and a
   * stray one must not choose where a call runs.
   */
  const callerFor = async (
    member: Member,
    op: Op,
    input: Record<string, unknown>,
  ): Promise<Caller> => {
    const declared = (field: string) => {
      const value = input[field];
      return typeof value === "string" && declaresField(op, field) ? value : null;
    };
    const threadId = declared("threadId");
    if (threadId !== null) {
      const access = await threadAccess(platform.db, member.id, threadId);
      if (access === undefined) fail("not_found", "There is no such thread");
      // Every operation on a thread is held here to what the person is in it, by its kind:
      // reading is anyone's who may read it, writing (all that changes it or makes it act) is
      // its creator's alone.
      const refused = await threadRefusal(platform.db, access!, threadNeed(op));
      if (refused !== null) throw new OpError("forbidden", refused);
      return {
        user: member.id,
        role: member.role,
        door: "app",
        thread: threadId,
        person: true,
        via: [],
      };
    }
    return { user: member.id, role: member.role, door: "app", thread: null, person: true, via: [] };
  };

  const call: Deployment["call"] = async (member, name, input, signal) => {
    const { ops } = await catalogued();
    const op = ops.get(name);
    if (op === undefined || op.internal) fail("not_found", "There is no such operation");
    const given =
      typeof input === "object" && input !== null && !Array.isArray(input)
        ? { ...(input as Record<string, unknown>) }
        : {};
    // Checked as the contract will check it, before anything in it is read.
    const accepted = accept(op!.input, given);
    if (!accepted.ok) throw new OpError("invalid_input", `${name}: ${accepted.message}`);
    await admitOrRefuse(member);
    const caller = await callerFor(member, op!, given);
    const pending: Promise<unknown>[] = [];
    return notes.run(pending, async () => {
      try {
        return await (await appRealm()).call(caller, op!, given as never, signal);
      } finally {
        await Promise.allSettled(pending);
      }
    });
  };

  /**
   * Stop every thread a removed member created, which act as them alone (their sub-threads and
   * their schedules' runs among them): busy or not, since one at rest can hold a queue, a retry
   * asleep or a command on a machine. Each queue is held, its wake-up cleared (`#wakeTime`), and
   * what it left running on a machine stopped (the commands plugin). A thread whose creator is
   * not a member does not run again in any case.
   */
  const stopWorkOf = async (memberId: string) => {
    const going = await platform.db.all<{ id: string }>(
      "SELECT id FROM docode_threads WHERE owner_id = ?",
      memberId,
    );
    await Promise.all(
      going.map(({ id }) =>
        app
          .call({ ...SYSTEM_CALLER, thread: id }, threads.stop, {
            threadId: id,
            holdQueue: true,
          })
          .catch((error: unknown) => platform.onReport?.(error)),
      ),
    );
  };

  const removeMember: Deployment["removeMember"] = async (memberId) => {
    removed.add(memberId);
    admitted.delete(memberId);
    await ready();
    await forgetMember(platform.db, memberId);
    await stopWorkOf(memberId);
    await tell(
      platform.stores.get(SERVER_STORE),
      "/remove",
      { userId: memberId },
      platform.onReport,
    );
    await endStreams(platform, { userId: memberId });
    await announceReaders(platform);
  };

  const mayRead: Deployment["mayRead"] = async (member, threadId) => {
    if (!(await admit(member))) return false;
    return (await threadAccess(platform.db, member.id, threadId)) !== undefined;
  };

  /** A body read only up to a limit: every person's requests share this process's memory. */
  const body = async (request: Request): Promise<Request> => {
    if (request.method === "GET" || request.method === "HEAD" || request.body === null) {
      return request;
    }
    if (declaredTooLarge(request.headers, MAX_BODY_BYTES)) {
      throw new OpError("invalid_input", "That is too large to send.");
    }
    try {
      const bytes = await readLimited(request.body, MAX_BODY_BYTES);
      return new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body: bytes.slice().buffer,
      });
    } catch (error) {
      if (error instanceof BodyTooLarge) {
        throw new OpError("invalid_input", "That is too large to send.");
      }
      throw new OpError("invalid_input", "The request was cut off before it was complete.");
    }
  };

  const admitDaemon: Deployment["admitDaemon"] = async (request) => {
    if (new URL(request.url).pathname !== CONNECT_PATH) return undefined;
    const header = request.headers.get("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (token === "") return undefined;
    const op = (await catalogued()).ops.get(DAEMON_AUTH);
    if (op === undefined) return undefined;
    const found = (await app.call(AS_DAEMON, op, { token })) as { computerId?: string | null };
    if (typeof found?.computerId !== "string") return undefined;
    return { computerId: found.computerId, request };
  };

  /**
   * The installer a person pipes to `sh` on a computer they want to pair. It fetches the daemon
   * from this same deployment and starts it, which begins pairing.
   */
  const installScript = (): Response => {
    const script = `#!/bin/sh
# Pairs this computer with ${origin}.
set -eu
command -v node >/dev/null 2>&1 || { echo "Node.js 20 or newer is required: https://nodejs.org" >&2; exit 1; }
DIR="\${DOCODE_DAEMON_DIR:-$HOME/.do-code}"
mkdir -p "$DIR/bin"
curl -fsSL "${origin}/daemon.js" -o "$DIR/bin/daemon.cjs"
chmod 755 "$DIR/bin/daemon.cjs"
echo "Installed the daemon to $DIR/bin/daemon.cjs"
echo "To keep it running in the background later: node $DIR/bin/daemon.cjs ${origin} --install-service"
exec node "$DIR/bin/daemon.cjs" "${origin}" "$@"
`;
    return new Response(script, {
      headers: { "content-type": "text/x-shellscript; charset=utf-8" },
    });
  };

  /** What the daemon and its installer ask for. Undefined when the request is not one of theirs. */
  const serveDaemon = async (request: Request, url: URL): Promise<Response | undefined> => {
    if (request.method === "GET" && url.pathname === "/install.sh") return installScript();
    if (
      request.method === "GET" &&
      (url.pathname === "/daemon.js" || url.pathname === "/api/daemon-version")
    ) {
      const daemon = await platform.daemon?.();
      if (daemon === undefined) {
        return refuse(404, "This deployment was built without the daemon", "not_found");
      }
      // A daemon asks which one is served when it connects and now and then after, and fetches
      // the one at `/daemon.js` when it is not the one it is running.
      if (url.pathname === "/api/daemon-version") {
        return Response.json(
          { version: daemon.version, sha256: daemon.sha256 },
          { headers: { "cache-control": "no-cache" } },
        );
      }
      return new Response(daemon.bundle, {
        headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" },
      });
    }
    const name = request.method === "POST" ? DAEMON_CALLS[url.pathname] : undefined;
    if (name !== undefined) {
      const op = (await catalogued()).ops.get(name);
      if (op === undefined) return refuse(404, "This deployment pairs no computers", "not_found");
      const said: unknown = await (await body(request)).json().catch(() => undefined);
      const input = typeof said === "object" && said !== null && !Array.isArray(said) ? said : {};
      // The address the person opens to confirm is this deployment's, never the daemon's word.
      return json(await app.call(AS_DAEMON, op, { ...input, origin }));
    }
    if (url.pathname === CONNECT_PATH) {
      const dialling = request.headers.get("upgrade")?.toLowerCase() === "websocket";
      if (!dialling && !request.headers.has("authorization")) {
        return new Response("Expected a WebSocket", { status: 426 });
      }
      const admitted = await admitDaemon(request);
      if (admitted === undefined) return new Response("Unauthorized", { status: 401 });
      if (!dialling) {
        // A daemon asking whether the connection it has is one this server has. It asks here,
        // at the address, because what answers on its socket may no longer be what the address
        // leads to (`liveness.ts`).
        const status = await platform.computers
          .get(admitted.computerId)
          .fetch(new Request("http://computer/status"));
        const { online } = (await status.json()) as { online?: boolean };
        return Response.json(
          { online: online === true },
          { headers: { "cache-control": "no-store" } },
        );
      }
      // Straight to the computer's link: only the object that accepts a socket can hibernate
      // with it. On Node the HTTP server owns the upgrade and never comes through here.
      return platform.computers.get(admitted.computerId).fetch(admitted.request);
    }
    return undefined;
  };

  /** What a page under its link is read as (`pages.ts`). */
  const pageReads = deploymentPageReads({ platform, realm: appRealm });

  /**
   * A member as a caller of a door to the thread's machine (following a terminal, loading a
   * port): the thread's creator alone. Whoever else reads the thread does not reach its machine.
   */
  const creator = async (member: Member | null, threadId: string): Promise<Caller | Response> => {
    if (member === null) return refuse(401, "Sign in first", "unauthenticated");
    if (!(await admit(member))) return refuse(403, "You are no longer a member here", "forbidden");
    const access = await threadAccess(platform.db, member.id, threadId);
    if (access === undefined) return refuse(404, "There is no such thread", "not_found");
    if (!access.writes) {
      return refuse(403, await onlyTheCreator(platform.db, access), "forbidden");
    }
    return {
      user: member.id,
      role: member.role,
      door: "app",
      thread: threadId,
      person: true,
      via: [],
    };
  };

  const serve: Deployment["serve"] = (request, member) => {
    const pending: Promise<unknown>[] = [];
    return notes.run(pending, async () => {
      try {
        return await doors(request, member);
      } catch (error) {
        if (!(error instanceof OpError)) platform.onReport?.(error);
        return errorResponse(error);
      } finally {
        await Promise.allSettled(pending);
      }
    });
  };

  const serveLink: Deployment["serveLink"] = async (route, request) => {
    const url = new URL(request.url);
    // The path as Do Code's own server has it, which is what the links' readers parse.
    const prefix = route === "pages" ? PAGES_PREFIX : UPLOADS_PREFIX;
    const rest = url.pathname.replace(/^\/+/, "");
    const own = new Request(`http://do-code${prefix}${rest}${url.search}`, {
      method: request.method,
      headers: request.headers,
      ...(request.body === null ? {} : { body: request.body, duplex: "half" }),
    } as RequestInit);
    try {
      const answer =
        route === "pages"
          ? await servePage(own, {
              secret: linkSecret(platform),
              reads: pageReads,
              decoratePage: platform.decoratePage,
            })
          : await receiveUpload(own, platform);
      return answer ?? nothingHere();
    } catch (error) {
      platform.onReport?.(error);
      return nothingHere();
    }
  };

  const doors = async (request: Request, member: Member | null): Promise<Response | undefined> => {
    const url = new URL(request.url);
    const looped = loop(request);
    if (looped !== undefined) return looped;
    // A preview's host is the machine's server, whatever the path: nothing of the app is there.
    const preview = await servePreview(request, previews).catch((error: unknown) => {
      platform.onReport?.(error);
      return refuse(502, "The machine did not answer", "unavailable");
    });
    if (preview !== undefined) return preview;
    const daemon = await serveDaemon(request, url);
    if (daemon !== undefined) return daemon;
    // A page, a picture or a file under its signed link, and a place to post an upload to:
    // the signature is the whole permission, as no cookie can be relied on there.
    const page = await servePage(request, {
      secret: linkSecret(platform),
      reads: pageReads,
      decoratePage: platform.decoratePage,
    });
    if (page !== undefined) return page;
    const upload = await receiveUpload(request, platform);
    if (upload !== undefined) return upload;
    return serveMachineDoor(request, url, {
      computers: platform.computers,
      // Following a terminal and loading a port reach the thread's machine: its creator's.
      reader: (_asking, threadId) => creator(member, threadId),
      call: async (caller, name, input, signal) => {
        const op = (await catalogued()).ops.get(name);
        if (op === undefined) throw new OpError("not_found", "This deployment has no machines");
        return (await appRealm()).call(caller, op, input as never, signal);
      },
      accessEnded: (caller, threadId, signal) => accessEnded(platform, caller, threadId, signal),
    });
  };

  return {
    platform,
    call,
    mayRead,
    admit,
    removeMember,
    operations: async () =>
      new Map([...(await catalogued()).ops].filter(([, op]) => op.internal !== true)),
    serve,
    serveLink,
    app,
    admitDaemon,
    previewSocket: async (request) => loop(request) ?? openPreviewSocket(request, previews),
    async dispose() {
      holds.close();
      const built = realm;
      realm = undefined;
      known = undefined;
      await built?.dispose();
    },
    threadActor: (host) =>
      createThreadActor(host, {
        models: platform.models.models,
        ...(platform.models.authContext === undefined
          ? {}
          : { modelsAuth: platform.models.authContext }),
        defaultModel: platform.models.defaultModel,
        modelOptions: platform.models.options,
        ...(platform.drain === undefined ? {} : { drain: platform.drain }),
        plugins: platform.plugins,
        directory,
        stores: platform.stores,
        threads: () => platform.threads,
        app: () => app,
        env: pluginEnv,
        computers: platform.computers,
        uploads: platform.uploads,
        onReport: (error) => platform.onReport?.(error),
        ...(platform.live === undefined
          ? {}
          : { publish: platform.live.thread, held: (threadId: string) => holds.held(threadId) }),
        // For a test that waits for a wake-up: how often a thread with live work wakes itself.
        ...(Number(pluginEnv.DOCODE_KEEPALIVE_MS) > 0
          ? { keepAliveMs: Number(pluginEnv.DOCODE_KEEPALIVE_MS) }
          : {}),
        // For a test of a stop that the run does not answer: how long the stop waits for it.
        ...(Number(pluginEnv.DOCODE_STOP_WAIT_MS) > 0
          ? { stopWaitMs: Number(pluginEnv.DOCODE_STOP_WAIT_MS) }
          : {}),
        // For a test of a request that keeps being cut off: how often one is started (0: never).
        ...(/^\d+$/.test(pluginEnv.DOCODE_REQUEST_TRIES ?? "")
          ? { requestTries: Number(pluginEnv.DOCODE_REQUEST_TRIES) }
          : {}),
        // For a test of a request to the model that nothing comes of: how long it is waited for.
        ...(Number(pluginEnv.DOCODE_MODEL_IDLE_MS) > 0
          ? { modelIdleMs: Number(pluginEnv.DOCODE_MODEL_IDLE_MS) }
          : {}),
        // How large a thread at rest must be to be compacted while it is still cached (0: never).
        idleCompactTokens: idleTokensOf(pluginEnv.DOCODE_IDLE_COMPACT_TOKENS),
        // How long after its last answer such a thread is looked at: ten minutes, or a test's.
        ...(Number(pluginEnv.DOCODE_IDLE_COMPACT_MS) > 0
          ? { idleCompactMs: Number(pluginEnv.DOCODE_IDLE_COMPACT_MS) }
          : {}),
        // For a test of a plugin that holds a run up: how long its part is waited for.
        ...(Number(pluginEnv.DOCODE_PREPARE_WAIT_MS) > 0
          ? {
              prepareWaits: {
                sectionMs: Number(pluginEnv.DOCODE_PREPARE_WAIT_MS),
                hookMs: Number(pluginEnv.DOCODE_PREPARE_WAIT_MS),
                envMs: Number(pluginEnv.DOCODE_PREPARE_WAIT_MS),
              },
            }
          : {}),
      }),
    storeActor: (host) =>
      createStoreActor(host, {
        plugins: platform.plugins,
        threads: () => platform.threads,
        app: () => app,
        env: pluginEnv,
        person: (userId) => directory.person(userId),
        readers: (threadId) => readersOfThread(platform.db, threadId),
        onReport: (error) => platform.onReport?.(error),
        ...(platform.live === undefined ? {} : { tell: platform.live.member }),
        people: async () => (await listPeople(platform.db)).map((person) => person.id),
        owners: () => listOwners(platform.db),
      }),
  };
}
