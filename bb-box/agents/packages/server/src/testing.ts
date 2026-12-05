import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDoorTable,
  doorInput,
  doorResponse,
  errorResponse,
  OpError,
  OPS_PREFIX,
  type PluginDefinition,
} from "@bb-box/agents-plugin";
import {
  placeThreadItem,
  reduceThread,
  type ThreadEvent,
  type ThreadMark,
  type ThreadState,
  type ThreadStateAt,
  type ThreadTopicEvent,
  type ThreadTopicItem,
  type MemberEvent,
} from "@bb-box/agents-protocol";
import type { Member } from "./app/access.ts";
import { MAX_EVENT_BYTES } from "./thread/publish.ts";
import {
  createNodeDeployment,
  type NodeDeployment,
  type NodeDeploymentOptions,
} from "./platform.node.ts";
import type { Live } from "./platform.ts";

/** Header a test names its member in, where a request is passed on as it came. */
export const TEST_USER_HEADER = "x-test-user";

/** An event as the platform's topic holds it: where it is, and what it says. */
export type Published<E> = { position: string; event: E };

/**
 * What the platform does with one item of a thread's topic, where a test says (`faults`):
 * `fail` refuses it; `late` takes it and tells the pages, but answers after the publisher gave
 * up waiting, so that it fails all the same; `hold` takes it only once the promise given settles;
 * `answerAfter` takes it and tells the pages at once, and answers once the promise settles.
 */
export type TopicFaults = {
  thread?: (threadId: string, item: ThreadTopicItem) => ThreadFault;
  revoke?: (threadId: string, userId: string | null) => boolean;
};

export type ThreadFault =
  | "fail"
  | "late"
  | { hold: Promise<unknown> }
  | { answerAfter: Promise<unknown> }
  | undefined;

/**
 * One member's subscription to a thread's topic, as the platform holds it: what it has heard
 * since it was made, and whether the backend ended it (`revoke`).
 */
export type Subscription = {
  /** 200, or 403 where the backend said no when the platform asked (`Deployment.mayRead`). */
  readonly status: number;
  /** What it heard, in order. */
  events(): ThreadTopicEvent[];
  /** The same, with where each stands. */
  items(): ThreadTopicItem[];
  /** The platform's `ended` event, once the backend ended it. */
  ended(): { name: "Forbidden"; message: string } | undefined;
  stop(): void;
};

export type TestDeployment = NodeDeployment & {
  /**
   * Make a member, as the platform would sign them up: the first is its owner
   * unless a role is given.
   */
  person(id: string, name?: string, role?: Member["role"]): Promise<Member>;
  /** A member made with `person`. */
  member(userId: string): Member | undefined;
  /** Call an operation as a member, as the platform's adapter is called: the answer, or `OpError`. */
  op<T>(userId: string, name: string, input?: object): Promise<T>;
  /**
   * Call an operation by its old REST address (the doors each contract still declares), or one
   * of the routes that are not operations (`Deployment.serve`), as a member, and answer as HTTP.
   * For tests written against the old gateway: what runs is the adapter's call.
   */
  request(
    userId: string | null,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response>;
  /**
   * The same for a request as it came (a test's own HTTP server passes them on): its member is
   * named in `x-test-user`, as the platform would vouch for them.
   */
  handle(request: Request): Promise<Response>;
  /** The same, reading the JSON it answers, failing on an error status. */
  api<T>(
    userId: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T>;
  /**
   * Follow a thread as a page does on bb box until `done` says so: subscribe to its `thread`
   * topic, read `threads.state`, apply the events after the position it was read at, and read it
   * again at `reread`. Resolves with what the page would then show.
   */
  follow(
    userId: string,
    threadId: string,
    done: (state: ThreadState) => boolean,
    timeoutMs?: number,
  ): Promise<ThreadState>;
  /**
   * A thread as a page holds it from now on: subscribed, read with `threads.state`, and every
   * state after each event heard after the position it was read at, the first being the read.
   */
  view(userId: string, threadId: string): Promise<{ states(): ThreadState[] }>;
  /** What was published on a thread's topic so far, oldest first. */
  published(threadId: string): readonly Published<ThreadTopicItem>[];
  /**
   * What the platform does with each item published on a thread's topic from now on, and
   * whether it refuses a revoke (true: it fails).
   */
  faults: TopicFaults;
  /** What was published on a member's topic so far, oldest first. */
  told(userId: string): readonly Published<MemberEvent>[];
  /** Subscribe to a thread's topic as a member's page does, asked of the backend first. */
  subscribe(userId: string, threadId: string): Promise<Subscription>;
  /** Remove a member, as the platform does and as the backend then hears. */
  remove(userId: string): Promise<void>;
};

/** The deployments made here that have not been closed. */
const open = new Set<{ close(): Promise<void> }>();

/**
 * Close every deployment made here that is still open. A suite closes its own; this is for
 * the one it did not get to, because a test or a hook failed first: its timers, its databases
 * and the daemons of its sandboxes would otherwise outlive the run.
 */
export async function closeTestDeployments(): Promise<void> {
  await Promise.all(
    [...open].map((deployment) => deployment.close().catch(() => undefined)),
  );
}

// Under vitest that happens by itself when a test file ends, after the file's own hooks.
if (process.env.VITEST !== undefined) {
  const { afterAll } = await import("vitest");
  try {
    afterAll(closeTestDeployments);
  } catch {
    // Loaded where no test file is being collected: there is nothing to hook to.
  }
}

/** A subscription the platform holds: whose, to which thread, and how it ended. */
type Held = {
  userId: string;
  threadId: string;
  ended?: { name: "Forbidden"; message: string };
  /** How many of the topic's events it heard before it ended. */
  until?: number;
};

/**
 * The platform's topics, in this process: what is published is kept in order, each with a
 * position, and refused as the platform refuses it when it is too large.
 */
function topics() {
  const threads = new Map<string, Published<ThreadTopicItem>[]>();
  const faults: TopicFaults = {};
  /** Open subscriptions, and how each ends. */
  const subscriptions = new Set<Held>();
  const members = new Map<string, Published<MemberEvent>[]>();
  const waiting = new Set<() => void>();
  let count = 0;
  const add = <E>(
    lists: Map<string, Published<E>[]>,
    key: string,
    event: E,
  ): string => {
    const text = JSON.stringify(event);
    if (new TextEncoder().encode(text).length > 64 * 1024) {
      throw new Error(
        `An event of ${text.length} characters is over the platform's 64 KB.`,
      );
    }
    const position = `p${++count}`;
    let list = lists.get(key);
    if (list === undefined) lists.set(key, (list = []));
    // As it would arrive: what went over the wire, not the object that was given.
    list.push({ position, event: JSON.parse(text) as E });
    for (const wake of [...waiting]) wake();
    return position;
  };
  const live: Live = {
    thread: async (threadId, item) => {
      const fault = faults.thread?.(threadId, item);
      if (fault === "fail")
        throw new Error("The platform did not take it (a test said so).");
      if (typeof fault === "object" && "hold" in fault) await fault.hold;
      add(threads, threadId, item);
      if (fault === "late")
        throw new Error("The platform's answer was late (a test said so).");
      if (typeof fault === "object" && "answerAfter" in fault)
        await fault.answerAfter;
    },
    member: async (userId, event) => void add(members, userId, event),
    revoke: async (threadId, userId, message) => {
      if (faults.revoke?.(threadId, userId) === true) {
        throw new Error(
          "The platform did not take the revoke (a test said so).",
        );
      }
      for (const one of subscriptions) {
        if (
          one.threadId !== threadId ||
          (userId !== null && one.userId !== userId)
        )
          continue;
        one.ended = { name: "Forbidden", message };
        // Nothing published after this reaches it.
        one.until = threads.get(threadId)?.length ?? 0;
        subscriptions.delete(one);
      }
      for (const wake of [...waiting]) wake();
    },
  };
  return {
    live,
    faults,
    thread: (threadId: string) => threads.get(threadId) ?? [],
    member: (userId: string) => members.get(userId) ?? [],
    subscriptions,
    /** Resolves when something is published, or after `ms`. */
    next: (ms: number) =>
      new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          waiting.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, ms);
        waiting.add(wake);
      }),
  };
}

/**
 * A deployment on Node in a temporary directory, with the echo model, called as bb box's
 * platform calls it: by a member it vouches for. For tests of the server and of plugins. It is
 * closed when the test file that made it ends, if the file has not closed it by then.
 */
export async function createTestDeployment(
  options: {
    plugins?: readonly PluginDefinition[];
    env?: Record<string, string | undefined>;
    dataDir?: string;
    /**
     * Unload every idle thread and store before each request, so that nothing can lean on
     * what an actor happened to keep in memory. Default: on when `AGENTS_TEST_EVICT` is `1`.
     */
    evictBetweenCalls?: boolean;
    /** What a thread's actor is given as its host, to watch its wake-ups or fail its store. */
    threadHost?: NodeDeploymentOptions["threadHost"];
    /**
     * What the platform does from the start (`faults`), for what the deployment does as it
     * starts, before a test could set them.
     */
    faults?: TopicFaults;
  } = {},
): Promise<TestDeployment> {
  const dataDir =
    options.dataDir ?? mkdtempSync(join(tmpdir(), "agents-test-"));
  const people = new Map<string, Member>();
  const published = topics();
  Object.assign(published.faults, options.faults);
  const deployment = createNodeDeployment({
    dataDir,
    live: published.live,
    // Everything the deployment keeps, machines that are folders on this computer included,
    // stays in its own temporary directory.
    // The echo model writes a hundred times as fast as it does for a person, so that a turn
    // takes as long as its work. A test that needs a reply to take a while says how fast.
    env: {
      AGENTS_BASE_URL: "http://agents.test",
      AGENTS_DATA_DIR: dataDir,
      AGENTS_ECHO_TOKENS_PER_SECOND: "6000",
      // The same for every test deployment, so that one started again on the same data opens
      // what it sealed.
      AGENTS_AUTH_SECRET: "agents-test-auth-secret",
      ...options.env,
    },
    plugins: options.plugins ?? [],
    ...(options.threadHost === undefined
      ? {}
      : { threadHost: options.threadHost }),
    onReport: (error) => console.error("[test deployment]", error),
  });
  const evicting =
    options.evictBetweenCalls ?? process.env.AGENTS_TEST_EVICT === "1";
  const memberOf = (userId: string): Member => {
    const member = people.get(userId);
    if (member === undefined)
      throw new OpError("forbidden", `${userId} is not a member`);
    return member;
  };
  let doors: ReturnType<typeof createDoorTable> | undefined;
  const op: TestDeployment["op"] = async <T>(
    userId: string,
    name: string,
    input: object = {},
  ) => {
    if (evicting) await deployment.evict();
    // As it went over the wire, both ways.
    const given = JSON.parse(JSON.stringify(input)) as unknown;
    const answer = await deployment.call(memberOf(userId), name, given);
    return (
      answer === undefined ? undefined : JSON.parse(JSON.stringify(answer))
    ) as T;
  };
  const handle: TestDeployment["handle"] = async (asked) => {
    try {
      if (evicting) await deployment.evict();
      const userId = asked.headers.get(TEST_USER_HEADER);
      const member = userId === null ? null : (people.get(userId) ?? null);
      const routed = await deployment.serve(asked, member);
      if (routed !== undefined) return routed;
      if (member === null)
        return Response.json({ error: "Sign in first" }, { status: 401 });
      const url = new URL(asked.url);
      const ops = await deployment.operations();
      if (url.pathname.startsWith(OPS_PREFIX) && asked.method === "POST") {
        const name = decodeURIComponent(url.pathname.slice(OPS_PREFIX.length));
        const op = ops.get(name);
        if (op === undefined)
          return Response.json({ error: "No such operation" }, { status: 404 });
        const input = await doorInput(op, asked, {});
        return doorResponse(op, await deployment.call(member, name, input));
      }
      doors ??= createDoorTable([...ops.values()]);
      const match = doors.match(asked.method, url.pathname);
      if (match === null)
        return Response.json({ error: "Not found" }, { status: 404 });
      const input = await doorInput(match.op, asked, match.params);
      return doorResponse(
        match.op,
        await deployment.call(member, match.op.name, input),
      );
    } catch (error) {
      return errorResponse(error);
    }
  };
  const request: TestDeployment["request"] = (userId, method, path, body) =>
    handle(
      new Request(`http://agents.test${path}`, {
        method,
        headers: {
          ...(userId === null ? {} : { [TEST_USER_HEADER]: userId }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  // Closed once, however many times it is asked: by the suite, and by the hook above.
  let closing: Promise<void> | undefined;
  const tracked = {
    close: () =>
      (closing ??= deployment.close().finally(() => {
        open.delete(tracked);
      })),
  };
  open.add(tracked);
  return {
    ...deployment,
    close: tracked.close,
    op,
    request,
    handle,
    published: published.thread,
    faults: published.faults,
    async subscribe(userId, threadId) {
      const member = people.get(userId);
      if (
        member === undefined ||
        !(await deployment.mayRead(member, threadId))
      ) {
        return {
          status: 403,
          events: () => [],
          items: () => [],
          ended: () => undefined,
          stop: () => {},
        };
      }
      const from = published.thread(threadId).length;
      const held: Held = { userId, threadId };
      published.subscriptions.add(held);
      const items = () =>
        published
          .thread(threadId)
          .slice(from, held.until)
          .map(({ event }) => event);
      return {
        status: 200,
        items,
        events: () =>
          items().map(({ at: _at, ...event }) => event as ThreadTopicEvent),
        ended: () => held.ended,
        stop: () => void published.subscriptions.delete(held),
      };
    },
    async remove(userId) {
      people.delete(userId);
      // The platform ends everything the member had open, then the backend hears of it.
      for (const held of published.subscriptions) {
        if (held.userId !== userId) continue;
        held.ended = {
          name: "Forbidden",
          message: "You are no longer a member here.",
        };
        held.until = published.thread(held.threadId).length;
        published.subscriptions.delete(held);
      }
      await deployment.removeMember(userId);
    },
    member: (userId) => people.get(userId),
    told: published.member,
    async person(id, name = id[0]!.toUpperCase() + id.slice(1), role) {
      const member: Member = {
        id,
        name,
        email: `${id}@example.com`,
        // As the platform had them, unless it says otherwise.
        role:
          role ??
          people.get(id)?.role ??
          (people.size === 0 ? "owner" : "member"),
      };
      people.set(id, member);
      // The platform's member list has them from now on, whether or not they have called.
      await deployment.admit(member);
      return member;
    },
    async api<T>(userId: string, method: string, path: string, body?: unknown) {
      const response = await request(userId, method, path, body);
      if (!response.ok) {
        throw new Error(
          `${method} ${path} answered ${response.status}: ${await response.text()}`,
        );
      }
      return (response.status === 204 ? null : await response.json()) as T;
    },
    async view(userId, threadId) {
      if (!(await deployment.mayRead(memberOf(userId), threadId))) {
        throw new Error(`${userId} may not follow ${threadId}`);
      }
      const from = published.thread(threadId).length;
      const { at, ...first } = await op<ThreadStateAt>(
        userId,
        "threads.state",
        { threadId },
      );
      if (at === null) throw new Error("The thread was read with no mark.");
      return {
        states: () => {
          let state: ThreadState = first;
          let held: ThreadMark = at;
          const all = [state];
          for (const { event: item } of published
            .thread(threadId)
            .slice(from)) {
            const place = placeThreadItem(held, item);
            if (place === "skip") continue;
            if (place === "reread")
              throw new Error("The page was told to read again.");
            state = reduceThread(state, item as ThreadEvent) ?? state;
            held = item.at;
            all.push(state);
          }
          return all;
        },
      };
    },
    async follow(userId, threadId, done, timeoutMs = 15_000) {
      const deadline = Date.now() + timeoutMs;
      if (!(await deployment.mayRead(memberOf(userId), threadId))) {
        throw new Error(`${userId} may not follow ${threadId}`);
      }
      // Subscribe first, then read.
      let from = published.thread(threadId).length;
      let state: ThreadState | undefined;
      let held: ThreadMark | undefined;
      const read = async () => {
        const { at, ...rest } = await op<ThreadStateAt>(
          userId,
          "threads.state",
          { threadId },
        );
        if (at === null) throw new Error("The thread was read with no mark.");
        state = rest;
        held = at;
      };
      await read();
      for (;;) {
        if (state !== undefined && done(state)) return state;
        const list = published.thread(threadId);
        if (from < list.length) {
          const { event: item } = list[from++]!;
          const place = placeThreadItem(held!, item);
          if (place === "reread") await read();
          else if (place === "apply") {
            state = reduceThread(state, item as ThreadEvent);
            held = item.at;
          }
          continue;
        }
        const left = deadline - Date.now();
        if (left <= 0) break;
        await published.next(Math.min(left, 1000));
      }
      throw new Error(
        `The thread did not get there in ${timeoutMs} ms. Last seen: ${JSON.stringify(state)?.slice(0, 2000)}\nIn short: ${JSON.stringify(
          state === undefined
            ? null
            : {
                status: state.status,
                busy: state.busy,
                requests: state.requests.length,
                messages: state.messages.map((message) => [
                  message.role,
                  message.parts.map((part) =>
                    part.type === "text"
                      ? `text:${part.text.slice(0, 40)}`
                      : part.type,
                  ),
                ]),
              },
        )}`,
      );
    },
  };
}

export { MAX_EVENT_BYTES };
