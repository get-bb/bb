import { checkpointStoredDocuments } from "../document-checkpoints.ts";
import {
  audit,
  type Audience,
  type AuditRecord,
  deny,
  doc,
  fail,
  type PluginDefinition,
  server,
  type StoredAuditRecord,
} from "@bb-box/agents-plugin";
import type {
  Json,
  MemberEvent,
  Presence,
  PresenceUpdate,
} from "@bb-box/agents-protocol";
import type {
  Actor,
  ActorHost,
  ActorNamespace,
  ActorSocket,
  BlobStore,
} from "@bb-box/agents-runtime";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  createRegistry,
  Harness,
  type Report,
} from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { readCaller } from "../caller.ts";
import { DocStore, serveDocs } from "../docs.ts";
import { maskedRecord } from "../audit.ts";
import { createRealm, type RealmHost, realmLog } from "../realm.ts";
import { callActor, serveOp } from "../rpc.ts";
import { afterTick } from "../overdue-wake.ts";
import { HARNESS_CACHE } from "../harness-cache.ts";
import type { AppCalls } from "../thread/actor.ts";
import { storeOwner } from "./ids.ts";
import { sweepUploads, UPLOAD_SWEEP_MS } from "../uploads.ts";

const context = BACKGROUND_CONTEXT;
const MAX_ID_CHARS = 100;
const AUDIT_PAGE = 100;
/** The most of a line's detail (an error's message) the audit log keeps. */
const AUDIT_DETAIL_CHARS = 2000;
/** How long a line of the audit log is kept. */
const AUDIT_DAYS = 90;
const DAY_MS = 24 * 60 * 60_000;
/** While work is in flight the actor wakes itself this often, which keeps it loaded. */
const KEEPALIVE_MS = 20_000;
/** An answer that took this long is said in the log. */
const SLOW_ANSWER_MS = 100;

const id = (value: unknown): string | null =>
  typeof value === "string" && value !== "" && value.length <= MAX_ID_CHARS
    ? value
    : null;

/** How many threads' readers are kept in memory before they are asked for again. */
const MAX_READERS_KEPT = 500;
/** How long what the app database said of a thread's readers is used before it is asked again. */
const READERS_KEPT_MS = 30_000;

type HereRow = {
  socket: string;
  user_id: string;
  thread_id: string | null;
  typing: number;
};

type AuditRow = {
  id: number;
  at: number;
  op: string;
  kind: string;
  user_id: string | null;
  role: string;
  door: string;
  thread_id: string | null;
  via: string;
  hooks: string;
  outcome: string;
  detail: string | null;
  duration_ms: number;
  input: string | null;
};

/** The most events that wait to be told on members' topics before they fold into a `reread`. */
export const MAX_MEMBER_EVENTS = 512;
export type StoreActorOptions = {
  /** The plugins compiled into the deployment. */
  readonly plugins: readonly PluginDefinition[];
  readonly threads: () => ActorNamespace;
  readonly app: () => AppCalls;
  /**
   * Who may be told of a thread, as the app database has it: `only` the people named when it is
   * private (null when every member reads it). Undefined when there is none.
   */
  readonly readers: (
    threadId: string,
  ) => Promise<{ only: readonly string[] | null } | undefined>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Looks a person up by id, for a plugin that names who did something. */
  readonly person?: (
    userId: string,
  ) => Promise<
    | { id: string; name: string; member?: boolean; role?: "owner" | "member" }
    | undefined
  >;
  readonly onReport?: (error: unknown) => void;
  /**
   * Tell one member something, on their `member` topic (bb box), whatever page of theirs is
   * open. Left out, only the sockets open here are told.
   */
  readonly tell?: (userId: string, event: MemberEvent) => Promise<void>;
  /** Every member, by id: who hears what is for all of them. */
  readonly people?: () => Promise<readonly string[]>;
  /** The server's owners, by id: who also hears what is about one person and theirs to see. */
  readonly owners?: () => Promise<readonly string[]>;
  /** Every person's uploads, which the server's store lets go of once their time is up. */
  readonly uploads?: BlobStore;
};

/** When the server's store last let go of the uploads whose time was up. */
const UploadsSwept = doc<{ at: number }>("core.uploadsSwept", () => ({
  at: 0,
}));

type Opened = {
  harness: Harness;
  /** The store's kernel and its plugins. */
  realm: RealmHost;
  docs: DocStore;
};

/**
 * What is kept beyond one thread. The server's store (`server`) is what every thread shares: the
 * documents plugins keep for everyone, the audit log, and what open pages hear (a socket for each
 * open tab, who is where). A person's own store (`person:<id>`) keeps what is theirs alone, and
 * its audit log, and tells only them. The actor trusts its gateway, which has checked the caller.
 */
export class StoreActor implements Actor {
  readonly #host: ActorHost;
  readonly #options: StoreActorOptions;
  /** Whose own store this is; null for the server's. */
  readonly #person: string | null;
  #opened: Promise<Opened> | undefined;
  #tables: Promise<void> | undefined;
  /** Who reads each thread that was asked about, kept a short while or until the gateway says. */
  readonly #readers = new Map<
    string,
    { at: number; found: Promise<readonly string[] | null | undefined> }
  >();

  constructor(host: ActorHost, options: StoreActorOptions) {
    this.#host = host;
    this.#options = options;
    this.#person = storeOwner(host.name);
  }

  #report = (error: unknown) => this.#options.onReport?.(error);

  /**
   * Where each socket is lives in the actor's database and not in memory, because a runtime may
   * unload the actor while its sockets stay connected.
   */
  #prepare(): Promise<void> {
    this.#tables ??= (async () => {
      await this.#host.sql.exec(
        `CREATE TABLE IF NOT EXISTS agents_here (
          socket TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          thread_id TEXT,
          typing INTEGER NOT NULL
        ) STRICT`,
      );
      await this.#host.sql.exec(
        `CREATE TABLE IF NOT EXISTS agents_audit (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at INTEGER NOT NULL,
          op TEXT NOT NULL,
          kind TEXT NOT NULL,
          user_id TEXT,
          role TEXT NOT NULL,
          door TEXT NOT NULL,
          thread_id TEXT,
          via TEXT NOT NULL,
          hooks TEXT NOT NULL,
          outcome TEXT NOT NULL,
          detail TEXT,
          duration_ms INTEGER NOT NULL,
          input TEXT
        ) STRICT`,
      );
      await this.#host.sql.exec(
        "CREATE INDEX IF NOT EXISTS agents_audit_by_thread ON agents_audit (thread_id, id)",
      );
      // Every line kept lets go of the ones too old to keep (`#record`): without this, each is a
      // read of the whole log.
      await this.#host.sql.exec(
        "CREATE INDEX IF NOT EXISTS agents_audit_by_at ON agents_audit (at)",
      );
    })();
    return this.#tables;
  }

  #open(): Promise<Opened> {
    const fresh = this.#opened === undefined;
    this.#opened ??= (async () => {
      await this.#prepare();
      const ready = Promise.withResolvers<Harness>();
      ready.promise.catch(() => undefined);
      const docs = new DocStore(() => ready.promise);
      // The session is opened first: which plugins run here is one of its documents.
      const storage = await SqliteStorage.open(this.#host.sql);
      if (this.#options.env?.AGENTS_STORAGE_DIAGNOSTICS === "on") {
        try {
          const documents = await this.#host.sql.all(
            `WITH bases AS (
               SELECT document_id, MAX(seq) AS seq FROM document_revisions
               WHERE kind = 'base' GROUP BY document_id
             )
             SELECT d.kind, COUNT(*) AS revisions,
               SUM(length(r.content)) AS bytes, MAX(length(r.content)) AS largest,
               SUM(CASE WHEN r.seq > b.seq THEN 1 ELSE 0 END) AS replayRevisions,
               SUM(CASE WHEN r.seq >= b.seq THEN length(r.content) ELSE 0 END) AS replayBytes
             FROM document_revisions r JOIN documents d ON d.id = r.document_id
             JOIN bases b ON b.document_id = d.id
             GROUP BY d.id ORDER BY replayBytes DESC LIMIT 20`,
          );
          console.log(
            `[store] storage sizes ${JSON.stringify({ store: this.#host.name, documents })}`,
          );
        } catch (error) {
          this.#report(error);
        }
      }
      await checkpointStoredDocuments(this.#host.sql, storage);
      const harness = await Harness.open(
        storage,
        {
          // No model is ever asked anything here: the session is a document store.
          models: createModels(),
          registry: createRegistry(),
          now: () => this.#host.now(),
          onReport: (report: Report) => this.#report(report.error),
          settings: HARNESS_CACHE,
        },
        context,
      );
      ready.resolve(harness);
      const build = async (): Promise<RealmHost> => {
        const realm = createRealm({
          realm: "store",
          plugins: this.#options.plugins,
          now: () => this.#host.now(),
          log: realmLog((error) => this.#report(error)),
          record: (entry) => void this.#record(entry).catch(this.#report),
          home: (op) => op.scope === "store",
          forward: async (op, input, call) => {
            if (op.scope === "app") {
              return this.#options
                .app()
                .call(call.caller, op, input, call.signal);
            }
            const threadId = (input as { threadId?: unknown } | null)?.threadId;
            if (typeof threadId !== "string")
              fail("invalid", `${op.name} needs a threadId`);
            return callActor(
              this.#options.threads().get(threadId as string),
              op,
              input,
              call,
            );
          },
          changed: (name, audience) =>
            void this.#sendTo({ type: "changed", name }, audience),
          emitted: (event, payload, audience) =>
            void this.#sendTo(
              { type: "event", name: event.name, payload: payload as Json },
              audience,
            ),
          store: {
            id: this.#host.name,
            person: this.#person,
            doc: (def) => docs.handle(def),
          },
          harness: () => ready.promise,
          actor: { name: this.#host.name, sql: this.#host.sql },
          ...(this.#options.person === undefined
            ? {}
            : { person: this.#options.person }),
          ...(this.#options.env === undefined
            ? {}
            : { env: this.#options.env }),
        });
        this.#implement(realm, docs);
        await realm.start();
        return realm;
      };
      const opened: Opened = {
        harness,
        realm: await build(),
        docs,
      };
      return opened;
    })();
    this.#opened.catch(() => {
      this.#opened = undefined;
    });
    if (fresh) this.#reopenAfterFailure(this.#opened);
    return this.#opened;
  }

  /**
   * An error from the store ends the harness for good: it closes itself and its database, and
   * every later call on it is refused. The host is asked for a new actor then, so the next call
   * opens the store again (its commits are atomic, so what it holds is consistent) instead of
   * meeting a dead harness for as long as this actor stays in memory.
   */
  #reopenAfterFailure(opening: Promise<Opened>): void {
    void opening
      .then(async (opened) => {
        const end = await opened.harness.closed;
        if (end.kind !== "failed") return;
        if (this.#opened === opening) this.#opened = undefined;
        try {
          await this.#host.reset();
        } finally {
          await opened.realm.dispose();
        }
      })
      // An open that failed is let go where it was started, and the store's own error has
      // been reported by the harness; what is left is a plugin that could not be unloaded.
      .catch(() => undefined);
  }

  #implement(realm: RealmHost, docs: DocStore): void {
    const core = realm.core;
    const uploads = this.#options.uploads;
    if (this.#person === null && uploads !== undefined) {
      // Every hour: what nobody sent in time goes.
      const swept = docs.handle(UploadsSwept);
      realm.wake({
        tick: async () => {
          const now = this.#host.now();
          if (now < (await swept.get()).at + UPLOAD_SWEEP_MS) return;
          await sweepUploads(uploads, "", now);
          await swept.update((state) => {
            state.at = now;
          });
        },
        next: async () => (await swept.get()).at + UPLOAD_SWEEP_MS,
      });
    }
    core.implement(server.presence, async (_input, { caller }) => {
      const seen = await this.#presence(await this.#here());
      // The host is nobody's tab: it is told where everyone is.
      return {
        here: caller.role === "system" ? seen(undefined) : seen(caller.user),
      };
    });
    core.implement(audit.list, async (input, { caller }) => {
      // The server's log is the owner's to read. They are shown who did what, but not what was
      // said in a thread they may not read.
      if (
        this.#person === null &&
        caller.role !== "owner" &&
        caller.role !== "system"
      ) {
        deny("Only the owner reads the server's audit log.");
      }
      const closed = new Map<string, boolean>();
      const mayRead = async (threadId: string): Promise<boolean> => {
        if (caller.role === "system") return true;
        let known = closed.get(threadId);
        if (known === undefined) {
          const only = await this.#readersOf(threadId);
          known = !(
            only === null ||
            (only !== undefined && only.includes(caller.user ?? ""))
          );
          closed.set(threadId, known);
        }
        return !known;
      };
      if (input.threadId !== undefined && !(await mayRead(input.threadId)))
        return { records: [] };
      const limit = Math.min(
        Math.max(Math.trunc(input.limit ?? AUDIT_PAGE), 1),
        500,
      );
      const rows = await this.#host.sql.all<AuditRow>(
        `SELECT * FROM agents_audit WHERE id < ? AND (? IS NULL OR thread_id = ?)
          ORDER BY id DESC LIMIT ?`,
        input.before ?? Number.MAX_SAFE_INTEGER,
        input.threadId ?? null,
        input.threadId ?? null,
        limit,
      );
      // Every thread of the page is asked about at once, not one after another.
      await Promise.all(
        [
          ...new Set(
            rows.flatMap((row) =>
              row.thread_id === null ? [] : [row.thread_id],
            ),
          ),
        ].map(mayRead),
      );
      const hidden = new Set<number>();
      for (const row of rows) {
        if (row.thread_id !== null) {
          if (!(await mayRead(row.thread_id))) hidden.add(row.id);
        } else if (
          // Starting a thread is recorded before it has an id, with its first message. Someone
          // else's is shown only where it can be seen not to have been private.
          row.op === "threads.create" &&
          caller.role !== "system" &&
          row.user_id !== caller.user &&
          row.input !== null &&
          (row.input.endsWith("…") || row.input.includes('"private":true'))
        ) {
          hidden.add(row.id);
        }
      }
      return {
        records: rows.map((row): StoredAuditRecord => ({
          id: row.id,
          at: row.at,
          op: row.op,
          kind: row.kind as AuditRecord["kind"],
          caller: {
            user: row.user_id,
            role: row.role as AuditRecord["caller"]["role"],
            door: row.door as AuditRecord["caller"]["door"],
            thread: hidden.has(row.id) ? null : row.thread_id,
            person: row.user_id !== null,
            via: JSON.parse(row.via) as string[],
          },
          hooks: JSON.parse(row.hooks) as AuditRecord["hooks"],
          outcome: row.outcome as AuditRecord["outcome"],
          detail: hidden.has(row.id) ? null : row.detail,
          durationMs: row.duration_ms,
          input: hidden.has(row.id) ? null : row.input,
        })),
      };
    });
  }

  /** Keep a line of the audit log, and let go of the ones that are too old to keep. */
  async #record(given: AuditRecord): Promise<void> {
    await this.#prepare();
    // Every line comes through here, whatever the scope of the call it records. Only a line
    // with something to mask loads the store's plugins for it: most of a thread's lines have
    // no input or detail, and recording one is no reason to load all the store holds.
    const entry =
      given.input === null && given.detail === null
        ? given
        : await maskedRecord(given, (await this.#open()).realm, this.#report);
    // Cut once masked, so that a stored value cut in two is still found and replaced. An error's
    // message can carry a whole response, and a page of the log is up to 500 lines.
    const detail =
      entry.detail === null || entry.detail.length <= AUDIT_DETAIL_CHARS
        ? entry.detail
        : `${entry.detail.slice(0, AUDIT_DETAIL_CHARS)}…`;
    await this.#host.sql.run(
      `INSERT INTO agents_audit (at, op, kind, user_id, role, door, thread_id, via, hooks, outcome,
         detail, duration_ms, input) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      entry.at,
      entry.op,
      entry.kind,
      entry.caller.user,
      entry.caller.role,
      entry.caller.door,
      entry.caller.thread,
      JSON.stringify(entry.caller.via),
      JSON.stringify(entry.hooks),
      entry.outcome,
      detail,
      Math.round(entry.durationMs),
      entry.input,
    );
    await this.#host.sql.run(
      "DELETE FROM agents_audit WHERE at < ?",
      entry.at - AUDIT_DAYS * DAY_MS,
    );
  }

  /** Everyone here. Rows whose socket has gone, as after a restart, are swept up on the way. */
  async #here(closing?: string): Promise<HereRow[]> {
    await this.#prepare();
    const open = new Set(this.#host.sockets().map((socket) => socket.id));
    if (closing !== undefined) open.delete(closing);
    const rows = await this.#host.sql.all<HereRow>(
      "SELECT * FROM agents_here ORDER BY rowid",
    );
    const present: HereRow[] = [];
    for (const row of rows) {
      if (!open.has(row.socket)) {
        await this.#host.sql.run(
          "DELETE FROM agents_here WHERE socket = ?",
          row.socket,
        );
        continue;
      }
      present.push(row);
    }
    return present;
  }

  /**
   * Who may be told of a thread: null for every member, or the people named for a private one.
   * Undefined when there is no such thread, which nobody is told of. What the app database said is kept for a short while, so that every key someone presses
   * is not a question to it; the gateway says when a thread has fewer readers than it had, and
   * what is kept is dropped then.
   */
  #readersOf(threadId: string): Promise<readonly string[] | null | undefined> {
    const now = this.#host.now();
    let known = this.#readers.get(threadId);
    if (known === undefined || now - known.at > READERS_KEPT_MS) {
      if (this.#readers.size >= MAX_READERS_KEPT) this.#readers.clear();
      const found = this.#options
        .readers(threadId)
        .then((found) => found?.only);
      // What could not be asked is asked again next time, and until then nobody is told.
      found.catch(() => this.#readers.delete(threadId));
      known = { at: now, found };
      this.#readers.set(threadId, known);
    }
    return known.found.catch((error: unknown) => {
      this.#report(error);
      return undefined;
    });
  }

  /**
   * Who is here, as each person may see it. Everyone here is shown to everyone; which thread
   * someone has open, and that they are writing in it, only to those who may read that thread,
   * and only if the one who says they are in it may read it too. With no person, as it is.
   */
  async #presence(
    rows: readonly HereRow[],
  ): Promise<(userId: string | null | undefined) => Presence[]> {
    // Asked for every thread at once: what is not kept is a question to the app database each.
    const threadIds = [
      ...new Set(
        rows.flatMap((row) => (row.thread_id === null ? [] : [row.thread_id])),
      ),
    ];
    const readers = new Map<string, readonly string[] | null | undefined>(
      await Promise.all(
        threadIds.map(
          async (threadId) =>
            [threadId, await this.#readersOf(threadId)] as const,
        ),
      ),
    );
    const reads = (userId: string, threadId: string) => {
      const only = readers.get(threadId);
      return only === null || (only !== undefined && only.includes(userId));
    };
    return (userId) =>
      rows.map((row): Presence => {
        const shown =
          row.thread_id !== null &&
          (userId === undefined ||
            (userId !== null &&
              reads(row.user_id, row.thread_id) &&
              reads(userId, row.thread_id)));
        return {
          userId: row.user_id,
          threadId: shown ? row.thread_id : null,
          typing: shown && row.typing === 1,
        };
      });
  }

  /** Tell every open tab who is here, each as its own person may see it. */
  async #announcePresence(only: { closing?: string } = {}): Promise<void> {
    const rows = await this.#here(only.closing);
    const seen = await this.#presence(rows);
    const whose = new Map(rows.map((row) => [row.socket, row.user_id]));
    const frames = new Map<string, string>();
    for (const socket of this.#host.sockets()) {
      if (socket.id === only.closing) continue;
      const userId = whose.get(socket.id);
      // A socket nobody is known to hold is told nothing of anyone.
      if (userId === undefined) continue;
      let frame = frames.get(userId);
      if (frame === undefined) {
        frame = JSON.stringify({
          type: "presence",
          here: seen(userId),
        } satisfies MemberEvent);
        frames.set(userId, frame);
      }
      socket.send(frame);
    }
  }

  /**
   * Tell whom a plugin said (`Audience`). What names a thread, as its audience or in an event's
   * payload, is for the people who may read that thread: a private thread's id, or that it is
   * at work, is not told to anyone else, and nothing is told of a thread that is gone. With
   * `owners`, the server's owners hear it too.
   */
  async #sendTo(event: MemberEvent, audience: Audience): Promise<void> {
    const named =
      event.type === "event"
        ? (event.payload as { threadId?: unknown } | null)
        : null;
    const threadIds = [audience.threadId, named?.threadId].filter(
      (one): one is string => typeof one === "string",
    );
    let people: readonly string[] | undefined =
      audience.userId === undefined ? undefined : [audience.userId];
    for (const threadId of new Set(threadIds)) {
      const only = await this.#readersOf(threadId);
      if (only === undefined) people = [];
      else if (only !== null)
        people = (people ?? only).filter((one) => only.includes(one));
    }
    if (audience.owners === true && people !== undefined) {
      const owners = (await this.#options.owners?.()) ?? [];
      people = [...new Set([...people, ...owners])];
    }
    this.#send(event, people === undefined ? {} : { userId: people });
  }

  /** An event about a thread that does not say who may hear it is told to nobody, and logged. */
  #noAudience(what: string, threadId: string): Response {
    this.#report(
      new Error(
        `/${what} for thread ${threadId} named no audience; nobody was told.`,
      ),
    );
    return Response.json(
      { error: "An audience is needed: `only`, or null for everyone." },
      { status: 400 },
    );
  }

  /**
   * Tell the open tabs something. With `userId` only that person's tabs hear it, which is how a
   * private thread stays private on the way out.
   */
  #send(
    event: MemberEvent,
    only: {
      userId?: string | readonly string[] | undefined;
      except?: string;
    } = {},
  ): void {
    const frame = JSON.stringify(event);
    this.#tellMembers(event, only.userId);
    const deliver = (allowed?: Set<string>) => {
      for (const socket of this.#host.sockets()) {
        if (socket.id === only.except) continue;
        if (allowed !== undefined && !allowed.has(socket.id)) continue;
        socket.send(frame);
      }
    };
    if (only.userId === undefined) return deliver();
    const people =
      typeof only.userId === "string" ? [only.userId] : only.userId;
    if (people.length === 0) return;
    void this.#prepare()
      .then(() =>
        this.#host.sql.all<{ socket: string }>(
          `SELECT socket FROM agents_here WHERE user_id IN (${people.map(() => "?").join(", ")})`,
          ...people,
        ),
      )
      .then((rows) => deliver(new Set(rows.map((row) => row.socket))))
      .catch(this.#report);
  }

  /**
   * Tell members on their own topics: the people named, or everyone this store is for (every
   * member, or the one person whose own store it is). In order,
   * one event after the other, as the sockets were told, by one loop. At most
   * `MAX_MEMBER_EVENTS` wait: past that, what waits is dropped and everyone is told `reread`.
   */
  #toTell: {
    event: MemberEvent;
    userId: string | readonly string[] | undefined;
  }[] = [];
  #tellingMembers = false;
  #tellMembers(
    event: MemberEvent,
    userId: string | readonly string[] | undefined,
  ): void {
    if (this.#options.tell === undefined) return;
    if (this.#toTell.length >= MAX_MEMBER_EVENTS) {
      this.#toTell = [{ event: { type: "reread" }, userId: undefined }];
    } else this.#toTell.push({ event, userId });
    if (this.#tellingMembers) return;
    this.#tellingMembers = true;
    void (async () => {
      const { tell, people } = this.#options;
      try {
        for (
          let next = this.#toTell.shift();
          next !== undefined;
          next = this.#toTell.shift()
        ) {
          try {
            const named =
              next.userId === undefined
                ? this.#person !== null
                  ? [this.#person]
                  : ((await people?.()) ?? [])
                : typeof next.userId === "string"
                  ? [next.userId]
                  : next.userId;
            for (const one of named)
              await tell!(one, next.event).catch(this.#report);
          } catch (error) {
            this.#report(error);
          }
        }
      } finally {
        this.#tellingMembers = false;
      }
    })();
  }

  async fetch(request: Request): Promise<Response> {
    const began = this.#host.now();
    let answered = began;
    try {
      return await this.#route(request);
    } catch (error) {
      this.#report(error);
      return Response.json(
        { error: error instanceof Error ? error.message : String(error) },
        { status: 500 },
      );
    } finally {
      answered = this.#host.now();
      // A plugin may have asked to be woken, or left work going, in what was just done.
      await this.#rearm().catch(this.#report);
      // Threads wait for what they ask here: an answer that was slow is one line of the log,
      // with how much of it was the answer and how much the look at what to be woken for.
      const ended = this.#host.now();
      if (ended - began >= SLOW_ANSWER_MS) {
        const fields = {
          path: new URL(request.url).pathname,
          ms: ended - began,
          answer: answered - began,
          rearm: ended - answered,
        };
        console.log(`[store] slow answer ${JSON.stringify(fields)}`);
      }
    }
  }

  async #route(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const segments = url.pathname.split("/").filter(Boolean);
    const body = async <T>() => (await request.json().catch(() => ({}))) as T;
    if (
      segments[0] === "ops" &&
      segments[1] !== undefined &&
      request.method === "POST"
    ) {
      const { realm } = await this.#open();
      return serveOp(realm, request, decodeURIComponent(segments[1]));
    }
    if (segments[0] === "docs" && segments[1] !== undefined) {
      const { docs } = await this.#open();
      return serveDocs(docs, request, decodeURIComponent(segments[1]));
    }
    if (request.method !== "POST")
      return Response.json({ error: "Not found" }, { status: 404 });
    switch (segments[0]) {
      // A thread was made or changed, as far as a list shows it.
      case "thread": {
        const { thread, only } = await body<{
          thread: Extract<MemberEvent, { type: "thread" }>["thread"];
          /** Who may hear of it: null for everyone here. Left out, nobody is told. */
          only?: string | string[] | null;
        }>();
        if (only === undefined) return this.#noAudience("thread", thread.id);
        this.#send({ type: "thread", thread }, { userId: only ?? undefined });
        return Response.json({ ok: true });
      }
      // One person's own row for a thread changed. Their tabs alone hear of it.
      case "thread-viewer": {
        const { threadId, userId, viewer } = await body<{
          threadId: string;
          userId: string;
          viewer: Extract<MemberEvent, { type: "thread.viewer" }>["viewer"];
        }>();
        this.#send({ type: "thread.viewer", threadId, viewer }, { userId });
        return Response.json({ ok: true });
      }
      case "thread-deleted": {
        const { threadId, only } = await body<{
          threadId: string;
          only?: string | string[] | null;
        }>();
        if (only === undefined)
          return this.#noAudience("thread-deleted", threadId);
        this.#send(
          { type: "thread.deleted", threadId },
          { userId: only ?? undefined },
        );
        return Response.json({ ok: true });
      }
      // Who may read a thread changed: it was made private or open, or it is gone. Who is shown to be in which thread is said again.
      case "readers": {
        this.#readers.clear();
        await this.#announcePresence();
        return Response.json({ ok: true });
      }
      // What an operation returns has changed. Whoever shows it asks again.
      case "changed": {
        const { name, ...audience } = await body<{ name: string } & Audience>();
        await this.#sendTo({ type: "changed", name }, audience);
        return Response.json({ ok: true });
      }
      // A live value for one person's tabs.
      case "live": {
        const { name, value, userId } = await body<{
          name: string;
          value: Json;
          userId: string;
        }>();
        this.#send({ type: "live", name, value }, { userId });
        return Response.json({ ok: true });
      }
      // An event a plugin emitted in a thread: heard here, and by the open tabs.
      case "emit": {
        const { name, payload, ...audience } = await body<
          { name: string; payload: Json } & Audience
        >();
        const { realm } = await this.#open();
        await this.#sendTo({ type: "event", name, payload }, audience);
        // Whoever brought the event waits for what it set off here, so that the listeners'
        // work is part of a request and the actor is not unloaded in the middle of it.
        await realm.kernel.deliver(name, payload);
        return Response.json({ ok: true });
      }
      case "audit": {
        const { entry } = await body<{ entry: AuditRecord }>();
        await this.#record(entry);
        return Response.json({ ok: true });
      }
      // Someone was removed: their tabs are let go.
      case "remove": {
        await this.#prepare();
        const { userId } = await body<{ userId?: unknown }>();
        const rows = await this.#host.sql.all<HereRow>(
          "SELECT * FROM agents_here WHERE user_id = ?",
          String(userId),
        );
        const theirs = new Set(rows.map((row) => row.socket));
        for (const socket of this.#host.sockets()) {
          if (theirs.has(socket.id)) socket.close(4403, "No longer a member");
        }
        await this.#host.sql.run(
          "DELETE FROM agents_here WHERE user_id = ?",
          String(userId),
        );
        await this.#announcePresence();
        return Response.json({ ok: true });
      }
      default:
        return Response.json({ error: "Not found" }, { status: 404 });
    }
  }

  /** Whether no plugin has work of its own under way here. */
  async idle(): Promise<boolean> {
    if (this.#opened === undefined) return true;
    try {
      return !(await this.#opened).realm.busy();
    } catch {
      return true;
    }
  }

  async alarm(): Promise<void> {
    const { realm } = await this.#open();
    for (const wake of realm.wakes) {
      try {
        await wake.tick();
      } catch (error) {
        this.#report(error);
      }
    }
    await this.#rearm(true);
  }

  /**
   * Set the one wake-up to the sooner of two needs: keeping work in flight going, and the next
   * time a plugin asked to be woken. Clear it when there is neither.
   */
  async #rearm(ticked = false): Promise<void> {
    if (this.#opened === undefined) return;
    const { realm } = await this.#opened;
    let live = realm.busy();
    let scheduled: number | null = null;
    for (const wake of realm.wakes) {
      try {
        if (!live && (await wake.working?.()) === true) live = true;
        const asked = (await wake.next?.()) ?? null;
        // Just woken and due again at once: a while later (`overdue-wake.ts`).
        const at = ticked ? afterTick(asked, this.#host.now()) : asked;
        if (at !== null && (scheduled === null || at < scheduled))
          scheduled = at;
      } catch (error) {
        this.#report(error);
      }
    }
    const keepAlive = live ? this.#host.now() + KEEPALIVE_MS : null;
    const wake =
      keepAlive === null
        ? scheduled
        : scheduled === null
          ? keepAlive
          : Math.min(keepAlive, scheduled);
    // Work in flight wakes the actor as soon as a server starts again (`ActorHost.setAlarm`).
    if (wake !== null) await this.#host.setAlarm(wake, { live });
    else if ((await this.#host.getAlarm()) !== null)
      await this.#host.setAlarm(null);
  }

  async close(): Promise<void> {
    const opened = this.#opened;
    this.#opened = undefined;
    if (opened === undefined) return;
    const { harness, realm } = await opened;
    await realm.dispose();
    await harness.close(context);
  }

  async socketOpen(socket: ActorSocket, request: Request): Promise<void> {
    await this.#prepare();
    const caller = readCaller(request);
    if (caller === undefined || caller.user === null) {
      socket.close(4401, "Sign in first");
      return;
    }
    await this.#host.sql.run(
      `INSERT INTO agents_here (socket, user_id, thread_id, typing) VALUES (?, ?, NULL, 0)
       ON CONFLICT (socket) DO UPDATE SET user_id = excluded.user_id, thread_id = NULL, typing = 0`,
      socket.id,
      caller.user,
    );
    await this.#announcePresence();
  }

  async socketMessage(socket: ActorSocket, data: string): Promise<void> {
    await this.#prepare();
    let update: PresenceUpdate;
    try {
      update = JSON.parse(data) as PresenceUpdate;
    } catch {
      return;
    }
    if (update === null || typeof update !== "object") return;
    const threadId = id(update.threadId);
    await this.#host.sql.run(
      "UPDATE agents_here SET thread_id = ?, typing = ? WHERE socket = ?",
      threadId,
      threadId !== null && update.typing === true ? 1 : 0,
      socket.id,
    );
    await this.#announcePresence();
  }

  async socketClose(socket: ActorSocket): Promise<void> {
    await this.#prepare();
    await this.#host.sql.run(
      "DELETE FROM agents_here WHERE socket = ?",
      socket.id,
    );
    await this.#announcePresence({ closing: socket.id });
  }
}

export function createStoreActor(
  host: ActorHost,
  options: StoreActorOptions,
): Actor {
  return new StoreActor(host, options);
}
