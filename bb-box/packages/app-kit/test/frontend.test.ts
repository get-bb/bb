/**
 * The frame's event connection (docs/protocol/3-live.md), with the shell and the platform
 * mocked: `fetch` answers from a script, and each event connection is a stream the test writes.
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type BbError, connect } from "../src/frontend.ts";

const encoder = new TextEncoder();
const sse = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const refusal = (status: number, name: string) =>
  json(status, { error: { name, message: `${name}.`, from: "platform" } });

interface Stream {
  readonly push: (text: string) => void;
  readonly end: () => void;
}

let log: string[];
let streams: Stream[];
/** The event connections ended from the frame's side (their requests aborted), in order. */
let ended: string[];
/** How each attempt to open the event connection is answered: "ok", or a status. */
let opens: Array<"ok" | number>;
let answerSubscribe: (
  body: Record<string, any>,
) => Response | Promise<Response>;
let answerMembers: () => Response;
let signedIn: boolean;
/** How the shell answers each token request, in turn (after these: a token, or signed-out). */
let tokenAnswers: Array<"token" | "signed-out" | "unavailable" | "none">;
let tokenRequests: number;
/** How many times the frame said it saw signed-out. */
let acks: number;
/** When the first token expires, in seconds from now. */
let firstTokenSeconds: number;
/** Whether calls and raw requests fail to connect, as fetch does when the platform is down. */
let down: boolean;
/** How a call or a raw request is answered when it connects; "never" is no answer at all. */
let answerCall: () => Response | "never";
/** The shell's end of the frame's port. */
let shell: MessagePort;

/** Lets streams, ports and promises run, without moving the (fake) clock. */
const settle = async () => {
  for (let i = 0; i < 20; i++)
    await new Promise((resolve) => setImmediate(resolve));
};
const later = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
};

beforeEach(() => {
  log = [];
  streams = [];
  ended = [];
  opens = [];
  signedIn = true;
  tokenAnswers = [];
  tokenRequests = 0;
  acks = 0;
  firstTokenSeconds = 3600;
  down = false;
  answerCall = () => json(200, {});
  answerSubscribe = () => json(200, { position: "x:1" });
  answerMembers = () => json(200, { members: [] });
  const far = () => Math.floor(Date.now() / 1000) + 3600;
  vi.stubGlobal("location", { href: "http://frame.test/" });
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    parent: {
      postMessage: (
        _message: unknown,
        _origin: string,
        [port]: MessagePort[],
      ) => {
        shell = port!;
        port!.onmessage = (event) => {
          if (event.data.type === "signed-out-seen") acks++;
          if (event.data.type === "open") {
            const { app, path, ask } = event.data;
            log.push(`open ${app} ${path}`);
            port!.postMessage({
              bb: 1,
              type: "open",
              ask,
              ...(app === "nope" && {
                refusal: {
                  name: "NotFound",
                  message: "There is no app called nope here.",
                },
              }),
            });
          }
          if (event.data.type !== "token") return;
          tokenRequests++;
          const answer =
            tokenAnswers.shift() ?? (signedIn ? "token" : "signed-out");
          if (answer === "none") return;
          port!.postMessage(
            answer === "token"
              ? {
                  bb: 1,
                  type: "token",
                  token: `t${tokenRequests + 1}`,
                  expiresAt: far(),
                }
              : answer === "signed-out"
                ? { bb: 1, type: "signed-out" }
                : { bb: 1, type: "token-unavailable" },
          );
        };
        port!.postMessage({
          bb: 1,
          type: "init",
          token: "t1",
          expiresAt: Math.floor(Date.now() / 1000) + firstTokenSeconds,
          home: "ws",
          me: {
            id: "mem_1",
            name: "Ada",
            email: "ada@example.com",
            role: "owner",
          },
          app: { id: "app", name: "App" },
          workspaces: [],
          path: "/",
          theme: "dark",
        });
      },
    },
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = new URL(url, "http://frame.test/").pathname;
    if (path === "/api/w/ws/events") {
      const plan = opens.shift() ?? "ok";
      log.push(`open ${plan}`);
      if (plan !== "ok") return refusal(plan, "BackendUnavailable");
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start: (c) => void (controller = c),
      });
      const stream: Stream = {
        push: (text) => controller.enqueue(encoder.encode(text)),
        // A connection the frame ended itself is closed already.
        end: () => {
          try {
            controller.close();
          } catch {
            // Already ended.
          }
        },
      };
      const id = `c${streams.length + 1}`;
      init.signal?.addEventListener("abort", () => {
        ended.push(id);
        try {
          controller.error(new Error("aborted"));
        } catch {
          // Already ended.
        }
      });
      streams.push(stream);
      stream.push(sse({ type: "open", connection: `c${streams.length}` }));
      return new Response(body, { status: 200 });
    }
    if (
      path.startsWith("/api/w/ws/test.bb.kit/") ||
      path.startsWith("/api/w/ws/raw/")
    ) {
      if (init.signal?.aborted)
        throw new DOMException("This operation was aborted", "AbortError");
      if (down) throw new TypeError("fetch failed");
      log.push(`call ${new Headers(init.headers).get("authorization")}`);
      const answer = answerCall();
      if (answer !== "never") return answer;
      // A connection left half open: nothing comes, until the caller stops waiting.
      return new Promise<Response>((_, reject) =>
        init.signal?.addEventListener("abort", () =>
          reject(new DOMException("This operation was aborted", "AbortError")),
        ),
      );
    }
    if (path === "/api/w/ws/members") {
      log.push(
        `members ${init.method ?? "GET"} ${new Headers(init.headers).get("authorization")}`,
      );
      return answerMembers();
    }
    const input = JSON.parse(String(init.body));
    log.push(
      `${path.split("/").at(-1)} ${input.connection} ${input.from ?? "-"}`,
    );
    if (path === "/api/w/ws/subscribe") return answerSubscribe(input);
    return json(200, {});
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const subscribed = async (options: {
  onGone?: () => void;
  onRefused?: (e: BbError) => void;
}) => {
  const bb = await connect();
  const events: unknown[] = [];
  await bb.api<any>("test.bb.kit").subscribe(
    "counter",
    undefined,
    (event: unknown) => {
      events.push(event);
      log.push(`event ${(event as { n: number }).n}`);
    },
    options,
  );
  return events;
};

test("one failed reconnect is not the last: it keeps trying, waiting longer each time, 3 s at most", async () => {
  opens = ["ok", "ok", 503, 503, 503, 503, "ok"];
  await subscribed({ onGone: () => log.push("onGone") });
  expect(log).toEqual(["open ok", "subscribe c1 -"]);
  streams[0]!.end();
  await later(1000);
  // Opened again at once: from where it was.
  expect(log.slice(2)).toEqual(["open ok", "subscribe c2 x:1"]);
  streams[1]!.end();
  await later(1000);
  expect(log.slice(4)).toEqual(["open 503"]);
  await later(1999);
  expect(log.slice(5)).toEqual([]);
  await later(1);
  expect(log.slice(5)).toEqual(["open 503"]);
  await later(3000);
  expect(log.slice(6)).toEqual(["open 503"]);
  await later(3000);
  expect(log.slice(7)).toEqual(["open 503"]);
  await later(3000);
  // The platform could not be reached meanwhile, and may have started again with nothing of
  // before: made afresh, not from an old position it would refuse (410), and read again.
  expect(log.slice(8)).toEqual(["open ok", "subscribe c3 -", "onGone"]);
});

test("a call that reaches the platform while the event connection waits makes it try at once", async () => {
  opens = ["ok", 503, "ok"];
  const bb = await connect();
  await bb
    .api<any>("test.bb.kit")
    .subscribe("counter", undefined, () => undefined, {});
  streams[0]!.end();
  await later(1000);
  expect(log.slice(-1)).toEqual(["open 503"]);
  // Waiting 2 s to try again; a call is answered after 10 ms.
  await later(10);
  await bb.api<any>("test.bb.kit").call("ping", {});
  await settle();
  expect(log.slice(-3)).toEqual([
    "call Bearer t1",
    "open ok",
    "subscribe c2 -",
  ]);
});

test("after PositionGone it subscribes again first, then calls onGone, then what arrived meanwhile", async () => {
  await subscribed({ onGone: () => log.push("onGone") });
  answerSubscribe = async (input) => {
    if (input.from !== undefined) return refusal(410, "PositionGone");
    // An event published after the platform has the new subscription, before its answer.
    streams[1]!.push(
      sse({ topic: "test.bb.kit/counter", position: "y:5", event: { n: 5 } }),
    );
    await settle();
    return json(200, { position: "y:4" });
  };
  streams[0]!.end();
  await later(1000);
  expect(log).toEqual([
    "open ok",
    "subscribe c1 -",
    "open ok",
    "subscribe c2 x:1",
    "subscribe c2 -",
    "onGone",
    "event 5",
  ]);
  // It goes on from the newest position it has seen.
  answerSubscribe = () => json(200, { position: "y:5" });
  streams[1]!.end();
  await later(1000);
  expect(log.at(-1)).toBe("subscribe c3 y:5");
});

test("after PositionGone, a fresh subscribe that fails for now still ends in onGone when tried again", async () => {
  await subscribed({ onGone: () => log.push("onGone") });
  const answers = [
    refusal(410, "PositionGone"),
    refusal(503, "BackendUnavailable"),
  ];
  answerSubscribe = () => answers.shift() ?? json(200, { position: "y:4" });
  streams[0]!.end();
  await later(1000);
  await later(1000);
  expect(log.slice(2)).toEqual([
    "open ok",
    "subscribe c2 x:1",
    "subscribe c2 -",
    // The gap is not forgotten: no position, and onGone once the subscribe has succeeded.
    "subscribe c2 -",
    "onGone",
  ]);
  // Told once: the next connection resumes from the new position.
  streams[1]!.end();
  await later(1000);
  expect(log.slice(7)).toEqual(["open ok", "subscribe c3 y:4"]);
});

test("a subscription the platform now refuses for good ends with onRefused, and nothing reopens", async () => {
  const refused: string[] = [];
  await subscribed({
    onRefused: (error) => refused.push(`${error.name} ${error.status}`),
  });
  answerSubscribe = () => refusal(403, "Forbidden");
  streams[0]!.end();
  await later(1000);
  expect(refused).toEqual(["Forbidden 403"]);
  streams[1]!.end();
  await later(60_000);
  expect(log.filter((line) => line.startsWith("open"))).toHaveLength(2);
});

test("a subscription the backend ends is over, and the connection and the others carry on", async () => {
  const refused: string[] = [];
  const bb = await connect();
  const kit = bb.api<any>("test.bb.kit");
  await kit.subscribe(
    "thread",
    "th_1",
    (event: any) => void log.push(`th_1 ${event.n}`),
    {
      onRefused: (error: BbError) =>
        refused.push(`${error.name} ${error.status} ${error.message}`),
    },
  );
  await kit.subscribe(
    "thread",
    "th_2",
    (event: any) => void log.push(`th_2 ${event.n}`),
  );
  streams[0]!.push(
    sse({
      type: "ended",
      topic: "test.bb.kit/thread/th_1",
      error: { name: "Forbidden", message: "This thread is private now." },
    }),
  );
  await settle();
  expect(refused).toEqual(["Forbidden 403 This thread is private now."]);
  // Nothing more arrives on it; the other subscription carries on, on the same connection.
  streams[0]!.push(
    sse({ topic: "test.bb.kit/thread/th_1", position: "x:2", event: { n: 2 } }),
  );
  streams[0]!.push(
    sse({ topic: "test.bb.kit/thread/th_2", position: "x:3", event: { n: 3 } }),
  );
  await settle();
  expect(log.filter((line) => line.startsWith("th_"))).toEqual(["th_2 3"]);
  expect(bb.workspaces).toEqual([]);
  // A new connection resumes only th_2, from what it last saw.
  streams[0]!.end();
  await later(1000);
  expect(log.filter((line) => line.startsWith("subscribe c2"))).toEqual([
    "subscribe c2 x:3",
  ]);
  expect(tokenRequests).toBe(0);
});

test("a subscription ended while it was being made again is over: no onGone, nothing held, taken back", async () => {
  await subscribed({
    onGone: () => log.push("onGone"),
    onRefused: (error) => log.push(`onRefused ${error.name}`),
  });
  answerSubscribe = async (input) => {
    if (input.from !== undefined) return refusal(410, "PositionGone");
    // Before the answer: an event (held until onGone), then the backend ends the subscription.
    streams[1]!.push(
      sse({ topic: "test.bb.kit/counter", position: "y:5", event: { n: 5 } }),
    );
    await settle();
    streams[1]!.push(
      sse({
        type: "ended",
        topic: "test.bb.kit/counter",
        error: { name: "Forbidden" },
      }),
    );
    await settle();
    return json(200, { position: "y:4" });
  };
  streams[0]!.end();
  await later(1000);
  await settle();
  await settle();
  expect(log).toEqual([
    "open ok",
    "subscribe c1 -",
    "open ok",
    "subscribe c2 x:1",
    "subscribe c2 -",
    "onRefused Forbidden",
    // The platform made it after all: it is taken back.
    "unsubscribe c2 -",
  ]);
  // And not made again on the next connection.
  streams[1]!.end();
  await later(60_000);
  expect(log.filter((line) => line.startsWith("subscribe"))).toHaveLength(3);
});

test("a subscribe that fails for now is tried again, alone, on the same connection", async () => {
  await subscribed({});
  let failures = 1;
  answerSubscribe = () =>
    failures-- > 0
      ? refusal(502, "BackendUnavailable")
      : json(200, { position: "x:1" });
  streams[0]!.end();
  await later(1000);
  await later(1000);
  expect(log.slice(2)).toEqual([
    "open ok",
    "subscribe c2 x:1",
    "subscribe c2 x:1",
  ]);
});

test("a subscribe told its connection is gone opens a new one", async () => {
  await subscribed({});
  let failures = 1;
  answerSubscribe = () =>
    failures-- > 0
      ? refusal(404, "UnknownConnection")
      : json(200, { position: "x:1" });
  streams[0]!.end();
  await later(1000);
  await later(1000);
  expect(log.slice(2)).toEqual([
    "open ok",
    "subscribe c2 x:1",
    "open ok",
    "subscribe c3 x:1",
  ]);
});

test("when access ends and the shell says signed out, it stops", async () => {
  await subscribed({});
  signedIn = false;
  streams[0]!.push(
    sse({
      type: "closed",
      error: { name: "Unauthenticated", message: "Gone." },
    }),
  );
  await settle();
  streams[0]!.end();
  await later(60_000);
  expect(log).toEqual(["open ok", "subscribe c1 -"]);
});

test("a token request the shell leaves unanswered is asked again, and one answer serves every waiter", async () => {
  firstTokenSeconds = 30; // within a minute of expiring: every call asks for a new one
  tokenAnswers = ["none"];
  const kit = (await connect()).api<any>("test.bb.kit");
  const calls = Promise.all([
    kit.call("a", {}),
    kit.call("b", {}),
    kit.call("c", {}),
  ]);
  await settle();
  expect(tokenRequests).toBe(1);
  await later(5000);
  expect(tokenRequests).toBe(2);
  await calls;
  expect(log).toEqual(["call Bearer t3", "call Bearer t3", "call Bearer t3"]);
});

test("while the platform is down a call fails, and the next one asks again", async () => {
  firstTokenSeconds = 30;
  tokenAnswers = ["unavailable"];
  const kit = (await connect()).api<any>("test.bb.kit");
  await expect(kit.call("a", {})).rejects.toMatchObject({
    name: "Unavailable",
    status: 503,
  });
  await kit.call("b", {});
  expect(log).toEqual(["call Bearer t3"]);
  expect(tokenRequests).toBe(2);
});

test("a shell that never answers fails the call after three asks, not never", async () => {
  firstTokenSeconds = 30;
  tokenAnswers = ["none", "none", "none"];
  const kit = (await connect()).api<any>("test.bb.kit");
  const call = kit.call("a", {}).catch((error: BbError) => error.name);
  await later(15_000);
  expect(await call).toBe("Unavailable");
  expect(tokenRequests).toBe(3);
});

test("after closed, a shell that cannot say does not stop the reconnecting", async () => {
  await subscribed({});
  tokenAnswers = ["unavailable"];
  streams[0]!.push(
    sse({
      type: "closed",
      error: { name: "Unauthenticated", message: "Gone." },
    }),
  );
  streams[0]!.end();
  await settle();
  await later(1000);
  expect(log.slice(2)).toEqual(["open ok", "subscribe c2 x:1"]);
});

test("onState: connecting, live, reconnecting while it is down, live again, signed-out", async () => {
  opens = ["ok", 503, "ok"];
  const bb = await connect();
  const states: string[] = [];
  bb.onState((state) => states.push(state));
  await bb
    .api<any>("test.bb.kit")
    .subscribe("counter", undefined, () => undefined);
  expect(states).toEqual(["live", "connecting", "live"]);
  streams[0]!.end();
  await settle();
  expect(states.at(-1)).toBe("reconnecting");
  await later(1000); // 503
  expect(states.at(-1)).toBe("reconnecting");
  await later(2000);
  expect(states.at(-1)).toBe("live");
  // The shell says signed out (before it replaces the frame): told, and answered.
  signedIn = false;
  streams[1]!.push(
    sse({
      type: "closed",
      error: { name: "Unauthenticated", message: "Gone." },
    }),
  );
  await settle();
  streams[1]!.end();
  await settle();
  await later(60_000);
  expect(states.at(-1)).toBe("signed-out");
  expect(acks).toBe(1);
  expect(log.filter((line) => line.startsWith("open"))).toHaveLength(3);
});

test("a call or raw request that cannot reach the platform is Unavailable; an answer keeps its own error", async () => {
  const bb = await connect();
  const kit = bb.api<any>("test.bb.kit");
  down = true;
  const unavailable = { name: "Unavailable", status: 503, from: "platform" };
  await expect(kit.call("a", {})).rejects.toMatchObject(unavailable);
  await expect(bb.raw().fetch("/x")).rejects.toMatchObject(unavailable);
  // The caller's own abort is still an abort.
  const abort = new AbortController();
  abort.abort();
  await expect(
    bb.raw().fetch("/x", { signal: abort.signal }),
  ).rejects.toMatchObject({
    name: "AbortError",
  });
  down = false;
  answerCall = () => refusal(502, "BackendUnavailable");
  await expect(kit.call("b", {})).rejects.toMatchObject({
    name: "BackendUnavailable",
    status: 502,
  });
  expect((await bb.raw().fetch("/x")).status).toBe(502);
  // No token was asked for: the one it had was still good.
  expect(tokenRequests).toBe(0);
});

test("a call that gets no answer fails with Unavailable after 30 s, or its own limit", async () => {
  const bb = await connect();
  const kit = bb.api<any>("test.bb.kit");
  answerCall = () => "never";
  const outcome = (promise: Promise<unknown>) => {
    const seen: { error?: unknown; settled: boolean } = { settled: false };
    promise.then(
      () => (seen.settled = true),
      (error) => Object.assign(seen, { settled: true, error }),
    );
    return seen;
  };
  const byDefault = outcome(kit.call("a", {}));
  const short = outcome(kit.call("b", {}, { timeoutMs: 5000 }));
  const never = outcome(kit.call("c", {}, { timeoutMs: Infinity }));
  await later(4999);
  expect(short.settled).toBe(false);
  await later(1);
  expect(short.error).toMatchObject({
    name: "Unavailable",
    status: 503,
    from: "platform",
  });
  await later(24_999);
  expect(byDefault.settled).toBe(false);
  await later(1);
  expect(byDefault.error).toMatchObject({
    name: "Unavailable",
    status: 503,
    from: "platform",
  });
  await later(10 * 60_000);
  expect(never.settled).toBe(false);
  // Raw requests have no limit of their own.
  const raw = outcome(bb.raw().fetch("/x"));
  await later(10 * 60_000);
  expect(raw.settled).toBe(false);
});

test("a raw request stays under the app's raw routes, and does not follow a redirect with the token", async () => {
  const bb = await connect();
  const sent: Array<{ path: string; redirect: string | undefined }> = [];
  const platform = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
    sent.push({
      path: new URL(url, "http://frame.test/").pathname,
      redirect: init.redirect,
    });
    return platform(url, init);
  });
  for (const path of [
    "/../../../../open/door/x",
    "/%2e%2e/%2E%2E/other/x",
    "\\..\\..\\open",
    "/x/./y",
    "//elsewhere.example/x",
    "x",
  ]) {
    await expect(bb.raw().fetch(path), path).rejects.toMatchObject({
      name: "InvalidInput",
    });
    await expect(bb.raw().socket(path), path).rejects.toMatchObject({
      name: "InvalidInput",
    });
  }
  expect(sent).toEqual([]);
  // Within the prefix is fine, and a redirect is handed back, not followed.
  expect((await bb.raw().fetch("/echo?x=1")).status).toBe(200);
  expect(
    (await bb.raw("other").fetch("/echo", { redirect: "follow" })).status,
  ).toBe(200);
  expect(sent).toEqual([
    { path: "/api/w/ws/raw/app/echo", redirect: "manual" },
    { path: "/api/w/ws/raw/other/echo", redirect: "manual" },
  ]);
});

test("one subscription its backend keeps failing is tried again alone, waiting longer each time", async () => {
  const bb = await connect();
  const kit = bb.api<any>("test.bb.kit");
  await kit.subscribe("thread", "th_1", () => undefined);
  await kit.subscribe("thread", "th_2", () => undefined);
  const states: string[] = [];
  bb.onState((state) => states.push(state));
  // From now on th_1's backend cannot say whether you may; th_2 is fine.
  answerSubscribe = (input) =>
    input.topic.endsWith("th_1")
      ? refusal(502, "BackendFailed")
      : json(200, { position: "x:1" });
  streams[0]!.end();
  await later(1000);
  await later(1000);
  await later(2000);
  await later(4000);
  const subscribes = log.filter((line) => line.startsWith("subscribe c2"));
  // One connection, not one a second: th_2 once, th_1 again after 1, 2 and 4 seconds.
  expect(log.filter((line) => line.startsWith("open"))).toHaveLength(2);
  expect(subscribes).toHaveLength(5);
  expect(states.filter((state) => state === "reconnecting")).toHaveLength(1);
  answerSubscribe = () => json(200, { position: "x:1" });
  await later(8000);
  await later(60_000);
  expect(log.filter((line) => line.startsWith("subscribe c2"))).toHaveLength(6);
});

/**
 * c2's resume is still waiting for its answer when c2 drops and c3 makes the subscription again
 * (PositionGone, then a fresh one, then onGone). c2's answer then arrives: it belongs to a
 * connection that is gone, and changes nothing.
 */
const lateAnswerFromAnOldConnection = async (answer: Response) => {
  await subscribed({
    onGone: () => log.push("onGone"),
    onRefused: (error) => log.push(`onRefused ${error.name}`),
  });
  let late!: (response: Response) => void;
  answerSubscribe = (input) => {
    if (input.connection === "c2")
      return new Promise<Response>((resolve) => (late = resolve));
    if (input.from === "x:1") return refusal(410, "PositionGone");
    return json(200, { position: "z:1" });
  };
  streams[0]!.end();
  await later(1000);
  streams[1]!.end();
  await later(1000);
  expect(log.slice(2)).toEqual([
    "open ok",
    "subscribe c2 x:1",
    "open ok",
    "subscribe c3 x:1",
    "subscribe c3 -",
    "onGone",
  ]);
  late(answer);
  await settle();
  await later(60_000);
  // Nothing more: no second subscribe, no second onGone, not ended.
  expect(log.slice(8)).toEqual([]);
  // The next connection goes on from where c3's subscription is.
  streams[2]!.end();
  await later(1000);
  expect(log.slice(8)).toEqual(["open ok", "subscribe c4 z:1"]);
};

test("a late PositionGone from an old connection changes nothing of the current subscription", () =>
  lateAnswerFromAnOldConnection(refusal(410, "PositionGone")));

test("a late refusal from an old connection does not end the current subscription", () =>
  lateAnswerFromAnOldConnection(refusal(403, "Forbidden")));

test("a late yes from an old connection does not resume the subscription a second time", () =>
  lateAnswerFromAnOldConnection(json(200, { position: "x:1" })));

test("a first subscribe whose connection drops before its answer is made on the next one", async () => {
  const bb = await connect();
  let late!: (response: Response) => void;
  answerSubscribe = (input) =>
    input.connection === "c1"
      ? new Promise<Response>((resolve) => (late = resolve))
      : json(200, { position: "z:1" });
  const made = bb
    .api<any>("test.bb.kit")
    .subscribe("counter", undefined, () => undefined);
  await settle();
  streams[0]!.end();
  await later(1000);
  late(refusal(404, "UnknownConnection"));
  await made;
  expect(log).toEqual([
    "open ok",
    "subscribe c1 -",
    "open ok",
    "subscribe c2 -",
  ]);
});

test("a subscription's wait to be tried again ends with it: unsubscribed, ended, or signed out", async () => {
  const bb = await connect();
  const kit = bb.api<any>("test.bb.kit");
  const stop = await kit.subscribe("thread", "th_1", () => undefined);
  await kit.subscribe("thread", "th_2", () => undefined);
  await kit.subscribe("thread", "th_3", () => undefined);
  answerSubscribe = () => refusal(502, "BackendFailed");
  streams[0]!.end();
  await later(1000);
  // c2 is open, and each of the three waits to be tried again.
  expect(log.filter((line) => line.startsWith("subscribe c2"))).toHaveLength(3);
  const waits = vi.getTimerCount();
  stop();
  expect(vi.getTimerCount()).toBe(waits - 1);
  streams[1]!.push(sse({ type: "ended", topic: "test.bb.kit/thread/th_2" }));
  await settle();
  expect(vi.getTimerCount()).toBe(waits - 2);
  shell.postMessage({ bb: 1, type: "signed-out" });
  await settle();
  expect(vi.getTimerCount()).toBe(waits - 3);
});

test("the event connection ends when nothing needs it: the last subscription stopped, or the first refused for good", async () => {
  const bb = await connect();
  const kit = bb.api<any>("test.bb.kit");
  const one = await kit.subscribe("thread", "th_1", () => undefined);
  const two = await kit.subscribe("thread", "th_2", () => undefined);
  one();
  await settle();
  expect(log).toEqual([
    "open ok",
    "subscribe c1 -",
    "subscribe c1 -",
    "unsubscribe c1 -",
  ]);
  expect(ended).toEqual([]);
  two();
  await settle();
  await later(5000);
  // Ended, not unsubscribed: and not opened again.
  expect(log.slice(4)).toEqual([]);
  expect(ended).toEqual(["c1"]);

  // The first subscription refused for good: the connection opened for it ends too.
  answerSubscribe = () => refusal(403, "Forbidden");
  await expect(
    kit.subscribe("thread", "th_3", () => undefined),
  ).rejects.toMatchObject({
    name: "Forbidden",
  });
  await settle();
  await later(5000);
  expect(log.slice(4)).toEqual(["open ok", "subscribe c2 -"]);
  expect(ended).toEqual(["c1", "c2"]);
});

test("a resume refused as signed out even with a new token goes the sign-in way, not the retry", async () => {
  opens = ["ok", "ok", 401, 401];
  await subscribed({});
  answerSubscribe = (input) =>
    input.connection === "c1"
      ? json(200, { position: "x:1" })
      : refusal(401, "Unauthenticated");
  streams[0]!.end();
  await later(1000);
  await later(60_000);
  // Asked once with a new token, then the connection is opened again, and that says signed out.
  expect(log.slice(2)).toEqual([
    "open ok",
    "subscribe c2 x:1",
    "subscribe c2 x:1",
    "open 401",
    "open 401",
  ]);
});

test("word of a backend: told to onBackend as it changes, and a start of its own is onGone for its topics alone", async () => {
  const bb = await connect();
  const kit = bb.api<any>("test.bb.kit");
  const said: string[] = [];
  // Before any word: running, as far as the frame knows.
  kit.onBackend((state: string) => said.push(state));
  expect(said).toEqual(["running"]);
  await kit.subscribe("counter", undefined, () => undefined, {
    onGone: () => log.push("onGone kit"),
  });
  await bb
    .api<any>("test.bb.other")
    .subscribe("news", undefined, () => undefined, {
      onGone: () => log.push("onGone other"),
    });
  const backend = (api: string, state: string, start?: string) =>
    streams[0]!.push(
      sse({ type: "backend", api, state, ...(start ? { start } : {}) }),
    );
  // What the platform says after `open`: where each backend stands.
  backend("test.bb.kit", "running", "s1");
  backend("test.bb.other", "running", "o1");
  await settle();
  expect(said).toEqual(["running"]);
  backend("test.bb.kit", "stopped");
  await settle();
  expect(said).toEqual(["running", "stopped"]);
  expect(log.filter((line) => line.startsWith("onGone"))).toEqual([]);
  // Back, as a new start: what it had not published is lost, for its own topics only.
  backend("test.bb.kit", "running", "s2");
  await settle();
  expect(said).toEqual(["running", "stopped", "running"]);
  expect(log.filter((line) => line.startsWith("onGone"))).toEqual([
    "onGone kit",
  ]);
  // The same start said again is no news.
  backend("test.bb.kit", "running", "s2");
  await settle();
  expect(log.filter((line) => line.startsWith("onGone"))).toEqual([
    "onGone kit",
  ]);
});

test("members asks the platform with the frame token, and a refusal is a BbError", async () => {
  const bb = await connect();
  const ada = {
    id: "mem_1",
    name: "Ada",
    email: "ada@example.com",
    role: "owner",
  };
  answerMembers = () => json(200, { members: [ada] });
  expect(await bb.members()).toEqual([ada]);
  expect(log).toEqual(["members GET Bearer t1"]);
  answerMembers = () => refusal(404, "UnknownWorkspace");
  await expect(bb.members()).rejects.toMatchObject({
    name: "UnknownWorkspace",
    status: 404,
  });
});

test("the shell's light or dark: from init, then each change it tells, once", async () => {
  const bb = await connect();
  expect(bb.theme).toBe("dark");
  const told: string[] = [];
  bb.onTheme((theme) => told.push(theme));
  expect(told).toEqual(["dark"]);
  shell.postMessage({ bb: 1, type: "theme", theme: "light" });
  shell.postMessage({ bb: 1, type: "theme", theme: "light" });
  await settle();
  expect(told).toEqual(["dark", "light"]);
  expect(bb.theme).toBe("light");
});

test("the workspace's APIs: from init, then each apis message the shell sends", async () => {
  const bb = await connect();
  expect(bb.workspaces).toEqual([]);
  const told: unknown[] = [];
  bb.onApis((workspaces) => told.push(workspaces));
  const now = [
    {
      id: "ws",
      name: "Ada's workspace",
      apis: { "app.bb.notes": { operations: ["hello"], topics: [] } },
    },
  ];
  shell.postMessage({ bb: 1, type: "apis", workspaces: now });
  await settle();
  expect(told).toEqual([now]);
  expect(bb.workspaces).toEqual(now);
});

test("open asks the shell for an app at an address, and settles with its answer", async () => {
  const bb = await connect();
  await bb.open("hello", "/live?x=1");
  await bb.open("hello");
  await expect(bb.open("nope", "/x")).rejects.toMatchObject({
    name: "NotFound",
    status: 404,
    message: "There is no app called nope here.",
  });
  expect(log).toEqual(["open hello /live?x=1", "open hello /", "open nope /x"]);
});
