import {
  BodyTooLarge,
  type HelloFrame,
  type JobEndFrame,
  MAX_JOB_WATCHES,
  parseFrame,
  readLimited,
  REMOTE_FILE_CAP,
  REVOKED_CLOSE_CODE,
  SUPERSEDED_CLOSE_CODE,
} from "@do-code/protocol";
import type { Actor, ActorHost } from "@do-code/runtime";
import {
  LinkCore,
  type LinkCoreOptions,
  RemoteError,
  type RemoteErrorCode,
  type TunnelSocketEvent,
} from "./link-core.ts";

/** What the link knows about its computer between requests. */
export type LinkStatus = {
  online: boolean;
  lastSeenAt: number | null;
  hello: Omit<HelloFrame, "t"> | null;
  /**
   * How the daemon stands against the one this deployment serves, once it has said what it is
   * and where the deployment serves one: `current` when it is that one, `updating` when it is
   * not and keeps itself up to date, `outdated` when it is not and is replaced only by hand.
   */
  daemon?: "current" | "updating" | "outdated";
};

const STATUS: Partial<Record<RemoteErrorCode, number>> = {
  offline: 503,
  disconnected: 503,
  timeout: 504,
  aborted: 499,
  not_found: 404,
  read_only: 403,
  permission_denied: 403,
  too_large: 413,
  bad_request: 400,
};

const json = (value: unknown, status = 200) => Response.json(value, { status });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A daemon that was told to update is not told again for this long. */
const TELL_EVERY_MS = 60_000;
/** How long something that needs a newer daemon waits for the daemon to become one. */
const UPDATE_WAIT_MS = 20_000;
/** How long a daemon that has connected is given to say what it can do, before it is taken for one that cannot. */
const HELLO_WAIT_MS = 5_000;
/** A watch whose end never came is forgotten after this long: longer than any job may run. */
const WATCH_KEEP_MS = 2 * 24 * 60 * 60_000;
/**
 * How long after the link is loaded a computer that was connected when the server before this
 * one stopped is waited for, before it is said to be offline. A daemon dials again a second
 * after its connection drops, and two after that, so it is back a moment after the server: the
 * runs that carry on as the server starts must not find it gone meanwhile.
 */
const RETURN_WAIT_MS = 15_000;

export type LinkActorOptions = LinkCoreOptions & {
  /**
   * The daemon this deployment serves. With it, a daemon that is another is told to update
   * when it connects and whenever something is asked of it. Without it, only when something
   * is asked of it that it cannot do.
   */
  readonly daemonVersion?: () => Promise<string | undefined>;
  readonly updateWaitMs?: number;
  /**
   * Tell whoever watches a job (the thread that is the job's scope) that it ended. Without it,
   * jobs are not watched: whoever started one looks at it now and then instead.
   */
  readonly onJobEnded?: (scope: string, jobs: string[]) => Promise<void>;
};

/**
 * Holds one paired computer's connection and turns requests from an agent into frames to its
 * daemon. One actor per computer; it trusts its callers, which are the gateway (for the daemon's
 * socket, after checking its token) and agent actors.
 */
export function createComputerLinkActor(host: ActorHost, options?: LinkActorOptions): Actor {
  // Only one socket is ever kept, so "the socket" is whichever is open.
  const core = new LinkCore((frame) => host.sockets()[0]?.send(frame) ?? false, options);
  let ready: Promise<void> | undefined;
  const prepare = () =>
    (ready ??= (async () => {
      await host.sql.exec(
        "CREATE TABLE IF NOT EXISTS docode_link (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT",
      );
      // The jobs a thread asked to be told the end of: kept, so that a daemon that comes back
      // (or a new one) is asked again to watch them.
      await host.sql.exec(
        "CREATE TABLE IF NOT EXISTS docode_watch (scope TEXT NOT NULL, job TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (scope, job)) STRICT",
      );
    })());
  const get = async (key: string) =>
    (await host.sql.get<{ value: string }>("SELECT value FROM docode_link WHERE key = ?", key))
      ?.value;
  const set = (key: string, value: string) =>
    host.sql.run(
      "INSERT INTO docode_link (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  const seen = () => set("last_seen", String(host.now()));

  const loadedAt = host.now();
  let hadSocket = false;
  /**
   * Where no daemon is connected but one was a moment before this link was loaded (when the
   * server before this one stopped, or while it stopped: its sockets are closed as it does),
   * wait for it to dial in again, until `RETURN_WAIT_MS` after the link was loaded. One that
   * does not is taken to be gone, and nothing waits for it again.
   */
  const returned = async () => {
    // One that was connected to this link as it is loaded now went away while the server ran.
    if (hadSocket || host.sockets().length > 0) return;
    const lastSeen = Number((await get("last_seen")) ?? 0);
    if ((await get("connected")) !== "1" && loadedAt - lastSeen > RETURN_WAIT_MS) return;
    while (host.sockets().length === 0 && host.now() < loadedAt + RETURN_WAIT_MS) await sleep(50);
    if (host.sockets().length === 0) await set("connected", "0");
  };

  const status = async (): Promise<LinkStatus> => {
    const [lastSeen, hello] = [await get("last_seen"), await get("hello")];
    return {
      online: host.sockets().length > 0,
      lastSeenAt: lastSeen === undefined ? null : Number(lastSeen),
      hello: hello === undefined ? null : JSON.parse(hello),
    };
  };

  /** The status as it is told to whoever asks: with how the daemon stands against the one served. */
  const shown = async (): Promise<LinkStatus> => {
    const known = await status();
    if (known.hello === null) return known;
    const served = await options?.daemonVersion?.().catch(() => undefined);
    if (served === undefined) return known;
    return {
      ...known,
      daemon:
        known.hello.version === served
          ? "current"
          : known.hello.updates === true
            ? "updating"
            : "outdated",
    };
  };

  /** Ask the daemon through `send` to watch every job that is watched, as it does not yet. */
  const rewatch = async (send: (frame: string) => boolean) => {
    // No job runs this long: one whose end never came was lost with whatever ran it.
    await host.sql.run("DELETE FROM docode_watch WHERE at < ?", host.now() - WATCH_KEEP_MS);
    const rows = await host.sql.all<{ scope: string; job: string }>(
      "SELECT scope, job FROM docode_watch ORDER BY at LIMIT ?",
      MAX_JOB_WATCHES,
    );
    const byScope = new Map<string, string[]>();
    for (const row of rows) byScope.set(row.scope, [...(byScope.get(row.scope) ?? []), row.job]);
    let n = 0;
    for (const [scope, jobs] of byScope) {
      // Nobody waits for the answer: it is dropped as one nobody asked for.
      send(
        JSON.stringify({
          t: "job",
          id: `w${++n}-${host.now().toString(36)}`,
          op: "watch",
          scope,
          jobs,
        }),
      );
    }
  };

  /** A watched job ended: whoever watched it is told, once. */
  const ended = async (frame: JobEndFrame) => {
    if (typeof frame.scope !== "string" || typeof frame.job !== "string") return;
    const known = await host.sql.get<{ job: string }>(
      "SELECT job FROM docode_watch WHERE scope = ? AND job = ?",
      frame.scope,
      frame.job,
    );
    // Only what was asked for is told: a daemon cannot wake threads at will.
    if (known === undefined) return;
    await host.sql.run(
      "DELETE FROM docode_watch WHERE scope = ? AND job = ?",
      frame.scope,
      frame.job,
    );
    try {
      await options?.onJobEnded?.(frame.scope, [frame.job]);
    } catch (error) {
      // The thread looks at its jobs now and then all the same, and finds this one over then.
      console.error("Telling a thread that its command ended failed", error);
    }
  };

  let toldAt = 0;
  /** Tell the daemon to look for a newer one now. Resolves with whether it was there to tell. */
  const tell = (): boolean => {
    toldAt = host.now();
    return host.sockets()[0]?.send(JSON.stringify({ t: "update" })) ?? false;
  };
  /** Tell a daemon that keeps itself up to date, and is not the one served, to catch up. */
  const tellIfBehind = async (hello: LinkStatus["hello"]) => {
    if (hello?.updates !== true || host.now() - toldAt < TELL_EVERY_MS) return;
    const served = await options?.daemonVersion?.().catch(() => undefined);
    if (served !== undefined && hello.version !== served) tell();
  };
  /**
   * See that the daemon can do `ability`, which a newer one can. One that keeps itself up to
   * date is told to, and waited for: it is back in about a second unless the agent has it
   * busy. Resolves with why not, where it still cannot.
   */
  const able = async (
    ability: "jobs" | "terminals" | "http" | "ws",
  ): Promise<string | undefined> => {
    let hello = (await status()).hello;
    // A daemon says what it can do first thing, and one that connected a moment ago may not
    // have yet: it is waited for, not taken for one that is too old. A new sandbox's first
    // command would otherwise be run as a plain call, which nothing can stop or leave running.
    const saidBy = host.now() + HELLO_WAIT_MS;
    while (hello === null && host.sockets().length > 0 && host.now() < saidBy) {
      await sleep(20);
      hello = (await status()).hello;
    }
    if (hello?.[ability] === true) return undefined;
    if (hello?.updates !== true || !tell()) {
      return "The program that connects this computer is too old for that, and does not update itself. Whoever the computer belongs to can run the install command from Computers there again.";
    }
    const until = host.now() + (options?.updateWaitMs ?? UPDATE_WAIT_MS);
    while (host.now() < until) {
      await sleep(100);
      hello = (await status()).hello;
      if (hello?.[ability] === true && host.sockets().length > 0) return undefined;
    }
    return "The program that connects this computer is updating itself to be able to do that, and is not back yet. Try again in a minute.";
  };

  /**
   * Ask to be told when jobs end. Answers whether they are watched: not by a daemon from before
   * it could (which is not waited for to update, as a job is: its jobs are looked at instead),
   * nor where nobody would be told.
   */
  const watch = async (asked: { scope?: unknown; jobs?: unknown }) => {
    const { scope, jobs } = asked;
    if (
      typeof scope !== "string" ||
      !Array.isArray(jobs) ||
      !jobs.every((job) => typeof job === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(job))
    ) {
      throw new RemoteError("bad_request", "watch needs a scope and the jobs to watch.");
    }
    if (options?.onJobEnded === undefined || (await status()).hello?.jobEnds !== true) {
      return { watching: false };
    }
    const count = await host.sql.get<{ n: number }>("SELECT COUNT(*) AS n FROM docode_watch");
    if ((count?.n ?? 0) + jobs.length > MAX_JOB_WATCHES) return { watching: false };
    // Written down before the daemon is asked, so that an end it sends at once is known.
    for (const job of jobs as string[]) {
      await host.sql.run(
        "INSERT INTO docode_watch (scope, job, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
        scope,
        job,
        host.now(),
      );
    }
    await core.job({ op: "watch", scope, jobs: jobs as string[] });
    return { watching: true };
  };

  return {
    async fetch(request) {
      await prepare();
      const url = new URL(request.url);
      try {
        if (request.method === "GET" && url.pathname === "/status") return json(await shown());
        if (request.method !== "POST") return json({ error: "Not found" }, 404);
        // Being used is when being behind matters.
        if (url.pathname !== "/revoke" && url.pathname !== "/update") {
          if (url.pathname !== "/cancel") await returned();
          void tellIfBehind((await status()).hello);
        }
        switch (url.pathname) {
          case "/update": {
            // Someone looked and saw that it is behind. Only one that updates itself is told.
            const hello = (await status()).hello;
            return json({ told: hello?.updates === true && tell() });
          }
          case "/cancel": {
            const { id } = (await request.json()) as { id?: unknown };
            if (typeof id !== "string" || id.length === 0 || id.length > 200)
              return json({ error: "Invalid exec id" }, 400);
            core.cancel(id);
            return json({ ok: true });
          }
          case "/exec":
            return json(await core.exec(...execArguments(await request.json())));
          case "/job": {
            // A daemon from before there were jobs would not answer at all. One that is not
            // there is another matter, and is said to be offline as for anything else.
            if (host.sockets().length === 0) {
              throw new RemoteError("offline", "The computer is offline.");
            }
            const asked = (await request.json()) as {
              op?: unknown;
              scope?: unknown;
              jobs?: unknown;
            };
            if (asked.op === "watch") return json({ value: await watch(asked) });
            const lacking = await able("jobs");
            if (lacking !== undefined) return json({ error: lacking, code: "unsupported" }, 409);
            return json({ value: await core.job(asked as never) });
          }
          case "/term": {
            if (host.sockets().length === 0) {
              throw new RemoteError("offline", "The computer is offline.");
            }
            const lacking = await able("terminals");
            if (lacking !== undefined) return json({ error: lacking, code: "unsupported" }, 409);
            return json({ value: await core.term((await request.json()) as never) });
          }
          case "/http": {
            if (host.sockets().length === 0) {
              throw new RemoteError("offline", "The computer is offline.");
            }
            const lacking = await able("http");
            if (lacking !== undefined) return json({ error: lacking, code: "unsupported" }, 409);
            // What to ask rides in headers of this request, and the port's own answer in
            // headers of ours, so that neither is mistaken for the link's.
            const ask = JSON.parse(
              decodeURIComponent(request.headers.get("x-tunnel") ?? "%7B%7D"),
            ) as {
              port: number;
              method: string;
              path: string;
              headers: [string, string][];
            };
            const answer = await core.http({ ...ask, body: request.body });
            return new Response(answer.body, {
              headers: {
                "x-tunnel": encodeURIComponent(
                  JSON.stringify({ status: answer.status, headers: answer.headers }),
                ),
              },
            });
          }
          case "/ws": {
            if (host.sockets().length === 0) {
              throw new RemoteError("offline", "The computer is offline.");
            }
            const lacking = await able("ws");
            if (lacking !== undefined) return json({ error: lacking, code: "unsupported" }, 409);
            // A WebSocket as two streams of lines, one event to a line: what the person's end
            // says is this request's body, and what the machine's end says is our answer's.
            const ask = JSON.parse(
              decodeURIComponent(request.headers.get("x-tunnel") ?? "%7B%7D"),
            ) as { port: number; path: string; headers: [string, string][]; protocols: string[] };
            const opened = await core.socket(ask);
            void (async () => {
              try {
                for await (const event of eventLines(request.body)) {
                  if ("close" in event) return opened.close(event.code, event.reason);
                  opened.send(event.data, event.binary);
                }
                opened.close(1001, "Nobody is listening");
              } catch {
                opened.close(1001, "Nobody is listening");
              }
            })();
            const encoder = new TextEncoder();
            return new Response(
              opened.events.pipeThrough(
                new TransformStream<TunnelSocketEvent, Uint8Array>({
                  transform: (event, controller) =>
                    controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)),
                }),
              ),
              {
                headers: {
                  "content-type": "application/x-ndjson",
                  "x-tunnel": encodeURIComponent(JSON.stringify({ protocol: opened.protocol })),
                },
              },
            );
          }
          case "/fs":
            return json({ value: await core.fs((await request.json()) as never) });
          case "/image": {
            if (host.sockets().length === 0) {
              throw new RemoteError("offline", "The computer is offline.");
            }
            // Not waited for to update, as a job is: the picture is read as it is meanwhile.
            if ((await status()).hello?.images !== true) {
              return json(
                { error: "This computer's program cannot prepare pictures.", code: "unsupported" },
                409,
              );
            }
            return json({ value: await core.image((await request.json()) as never) });
          }
          case "/read": {
            const { path } = (await request.json()) as { path: string };
            const bytes = await core.readFile(path);
            // The bytes as they are: a copy would be one more file's worth held at once.
            return new Response(bytes as Uint8Array<ArrayBuffer>, {
              headers: { "content-type": "application/octet-stream" },
            });
          }
          case "/write": {
            const path = url.searchParams.get("path");
            if (path === null) return json({ error: "path is required" }, 400);
            // Counted as it arrives: a body over the limit is refused before it is all held.
            let bytes: Uint8Array;
            try {
              bytes = await readLimited(request.body, REMOTE_FILE_CAP);
            } catch (error) {
              if (!(error instanceof BodyTooLarge)) throw error;
              return json(
                {
                  error: `That is over the ${Math.round(REMOTE_FILE_CAP / (1024 * 1024))} MB limit for files on a paired computer.`,
                  code: "too_large",
                },
                413,
              );
            }
            await core.writeFile(path, bytes);
            return json({ ok: true });
          }
          case "/revoke": {
            await set("revoked", "1");
            for (const socket of host.sockets()) {
              socket.send(JSON.stringify({ t: "revoked" }));
              socket.close(REVOKED_CLOSE_CODE, "This computer was removed");
            }
            return json({ ok: true });
          }
          default:
            return json({ error: "Not found" }, 404);
        }
      } catch (error) {
        if (error instanceof RemoteError) {
          return json({ error: error.message, code: error.code }, STATUS[error.code] ?? 502);
        }
        throw error;
      }
    },

    async alarm() {},

    async socketOpen(socket) {
      await prepare();
      if ((await get("revoked")) === "1") {
        socket.send(JSON.stringify({ t: "revoked" }));
        socket.close(REVOKED_CLOSE_CODE, "This computer was removed");
        return;
      }
      // A new connection from the same computer replaces any older one.
      for (const other of host.sockets()) {
        if (other.id !== socket.id)
          other.close(SUPERSEDED_CLOSE_CODE, "Replaced by a newer connection");
      }
      // Requests about jobs asked over a connection before this one are asked again over it,
      // by the job's id: the daemon kept the job, whether or not it is the daemon that was asked.
      hadSocket = true;
      core.onOnline((frame) => socket.send(frame));
      await seen();
      await set("connected", "1");
    },

    async socketMessage(socket, data) {
      await prepare();
      const hello = parseFrame<HelloFrame>(data);
      if (hello?.t === "hello") {
        const { t: _t, ...info } = hello;
        await set("hello", JSON.stringify(info));
        await seen();
        // It asks for itself when it connects. This is for when that look did not get through.
        toldAt = 0;
        await tellIfBehind(info);
        // A daemon that restarted forgot what it watched; a new one never knew.
        if (info.jobEnds === true && options?.onJobEnded !== undefined) {
          await rewatch((frame) => socket.send(frame));
        }
        return;
      }
      const end = parseFrame<JobEndFrame>(data);
      if (end?.t === "job_end") return ended(end);
      core.onFrame(data);
    },

    async socketClose() {
      // File operations fail at once; requests about jobs wait a while for the daemon to be back.
      if (host.sockets().length === 0) core.onOffline();
      await prepare();
      await seen();
      // Gone: waited for by the next server only if that starts a moment from now (`returned`).
      if (host.sockets().length === 0) await set("connected", "0");
    },
  };
}

/** The events of a WebSocket through the tunnel, read from a stream of lines. */
export async function* eventLines(
  body: ReadableStream<Uint8Array> | null,
): AsyncGenerator<TunnelSocketEvent> {
  if (body === null) return;
  const reader = body.pipeThrough(new TextDecoderStream() as never).getReader();
  let pending = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    pending += value as unknown as string;
    const lines = pending.split("\n");
    pending = lines.pop()!;
    for (const line of lines) if (line !== "") yield JSON.parse(line) as TunnelSocketEvent;
  }
}

function execArguments(
  input: unknown,
): [
  string,
  { cwd?: string; env?: Record<string, string>; timeoutMs?: number; requestId?: string },
] {
  const { command, cwd, env, timeoutMs, requestId } = input as {
    command: string;
    cwd?: string;
    env?: Record<string, string>;
    timeoutMs?: number;
    requestId?: unknown;
  };
  return [
    command,
    {
      cwd,
      env,
      timeoutMs,
      ...(typeof requestId === "string" && requestId.length > 0 && requestId.length <= 200
        ? { requestId }
        : {}),
    },
  ];
}
