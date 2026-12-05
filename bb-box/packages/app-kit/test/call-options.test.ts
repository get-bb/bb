/**
 * A frame's call with a signal and with `keepalive` (docs/app-page.md, "Calls"), with the shell
 * and the platform mocked: the shell answers token requests over the frame's port, and `fetch`
 * is the browser's, scripted.
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { connect } from "../src/frontend.ts";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Each request the frame made: its operation, its token, and whether it was keepalive. */
let sent: string[];
/** The signal each request was made with. */
let signals: Array<AbortSignal | undefined>;
/** How the shell answers token requests: with a token, or not at all. */
let shellAnswers: boolean;
let tokenRequests: number;
/** When the first token expires, in seconds from now. */
let firstTokenSeconds: number;
/** Whether the browser refuses a keepalive request, as it does one over its limit. */
let refusesKeepalive: boolean;
/** Whether every request fails to connect, as when the platform is down. */
let down: boolean;
/** How a request is answered; "never" is no answer until it is aborted. */
let answer: (signal: AbortSignal | undefined) => Response | "never";
let shell: MessagePort;

const settle = async () => {
  for (let i = 0; i < 20; i++)
    await new Promise((resolve) => setImmediate(resolve));
};
const later = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
};
const outcome = (promise: Promise<unknown>) => {
  const seen: { value?: unknown; error?: unknown; settled: boolean } = {
    settled: false,
  };
  promise.then(
    (value) => Object.assign(seen, { settled: true, value }),
    (error) => Object.assign(seen, { settled: true, error }),
  );
  return seen;
};

beforeEach(() => {
  sent = [];
  signals = [];
  shellAnswers = true;
  tokenRequests = 0;
  firstTokenSeconds = 3600;
  refusesKeepalive = false;
  down = false;
  answer = () => json(200, { ok: true });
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
          if (event.data.type !== "token") return;
          tokenRequests++;
          if (!shellAnswers) return;
          port!.postMessage({
            bb: 1,
            type: "token",
            token: `t${tokenRequests + 1}`,
            expiresAt: Math.floor(Date.now() / 1000) + 3600,
          });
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
          theme: "light",
        });
      },
    },
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const operation = new URL(url, "http://frame.test/").pathname
      .split("/")
      .at(-1);
    if (init.signal?.aborted) throw init.signal.reason;
    const bearer = new Headers(init.headers)
      .get("authorization")
      ?.slice("Bearer ".length);
    sent.push(`${operation} ${bearer}${init.keepalive ? " keepalive" : ""}`);
    signals.push(init.signal ?? undefined);
    if (down) throw new TypeError("Failed to fetch");
    if (init.keepalive && refusesKeepalive)
      throw new TypeError("Failed to fetch");
    const given = answer(init.signal ?? undefined);
    if (given !== "never") return given;
    return new Promise<Response>((_, reject) =>
      init.signal?.addEventListener("abort", () => reject(init.signal!.reason)),
    );
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  shell?.close();
});

const kit = async () => (await connect()).api<any>("test.bb.kit");

test("keepalive and the caller's signal reach the request; without them it is as before", async () => {
  const calls = await kit();
  const caller = new AbortController();
  expect(
    await calls.call("a", {}, { keepalive: true, signal: caller.signal }),
  ).toEqual({
    ok: true,
  });
  expect(await calls.call("b", {})).toEqual({ ok: true });
  expect(sent).toEqual(["a t1 keepalive", "b t1"]);
  // The request's signal follows the caller's.
  answer = () => "never";
  const pending = outcome(calls.call("c", {}, { signal: caller.signal }));
  await settle();
  expect(signals[2]!.aborted).toBe(false);
  caller.abort();
  await settle();
  expect(signals[2]!.aborted).toBe(true);
  expect(pending.error).toBe(caller.signal.reason);
});

test("a call called off before its answer rejects with the caller's reason, never Unavailable, and nothing more is asked", async () => {
  const calls = await kit();
  answer = () => "never";
  const caller = new AbortController();
  const plain = outcome(calls.call("a", {}, { signal: caller.signal }));
  const own = new AbortController();
  const withReason = outcome(calls.call("b", {}, { signal: own.signal }));
  await settle();
  caller.abort();
  own.abort(new Error("Left the thread."));
  await settle();
  expect(plain.error).toBeInstanceOf(DOMException);
  expect((plain.error as DOMException).name).toBe("AbortError");
  expect(withReason.error).toEqual(new Error("Left the thread."));
  await later(60_000);
  expect(sent).toEqual(["a t1", "b t1"]);
  expect(tokenRequests).toBe(0);
});

test("a call whose signal is already aborted rejects so, and sends nothing", async () => {
  const calls = await kit();
  const caller = new AbortController();
  caller.abort();
  const called = outcome(calls.call("a", {}, { signal: caller.signal }));
  await settle();
  expect(called.error).toBe(caller.signal.reason);
  expect(sent).toEqual([]);
  expect(tokenRequests).toBe(0);
});

test("called off while its token is asked for, it sends nothing when the token comes", async () => {
  firstTokenSeconds = 30;
  shellAnswers = false;
  const calls = await kit();
  const caller = new AbortController();
  const called = outcome(calls.call("a", {}, { signal: caller.signal }));
  await settle();
  expect(tokenRequests).toBe(1);
  caller.abort();
  await settle();
  expect((called.error as DOMException).name).toBe("AbortError");
  shell.postMessage({
    bb: 1,
    type: "token",
    token: "t2",
    expiresAt: Date.now() / 1000 + 3600,
  });
  await settle();
  expect(sent).toEqual([]);
});

test("called off as a 401 comes, it does not ask for a new token or send again", async () => {
  const calls = await kit();
  const caller = new AbortController();
  // The answer has come when the caller calls it off.
  answer = () => {
    caller.abort();
    return json(401, {
      error: { name: "Unauthenticated", message: "", from: "platform" },
    });
  };
  const called = outcome(calls.call("a", {}, { signal: caller.signal }));
  await settle();
  expect((called.error as DOMException).name).toBe("AbortError");
  expect(sent).toEqual(["a t1"]);
  expect(tokenRequests).toBe(0);
});

test("a keepalive call the browser refuses is sent once more without it, and that is all", async () => {
  const calls = await kit();
  refusesKeepalive = true;
  expect(await calls.call("a", {}, { keepalive: true })).toEqual({ ok: true });
  expect(sent).toEqual(["a t1 keepalive", "a t1"]);
  // A platform that cannot be reached: the second fails too, and the call is Unavailable.
  down = true;
  await expect(calls.call("b", {}, { keepalive: true })).rejects.toMatchObject({
    name: "Unavailable",
    status: 503,
  });
  // A call without keepalive is not sent again.
  await expect(calls.call("c", {})).rejects.toMatchObject({
    name: "Unavailable",
  });
  expect(sent).toEqual([
    "a t1 keepalive",
    "a t1",
    "b t1 keepalive",
    "b t1",
    "c t1",
  ]);
});

test("a keepalive call takes the token it has until it has expired, not asking the shell", async () => {
  firstTokenSeconds = 30;
  const calls = await kit();
  await calls.call("a", {}, { keepalive: true });
  expect(tokenRequests).toBe(0);
  // Without keepalive, under a minute left is a new token first, as before.
  await calls.call("b", {});
  expect(tokenRequests).toBe(1);
  expect(sent).toEqual(["a t1 keepalive", "b t2"]);
});

test("a keepalive call whose token has expired asks the shell for one first", async () => {
  firstTokenSeconds = -1;
  const calls = await kit();
  await calls.call("a", {}, { keepalive: true });
  expect(tokenRequests).toBe(1);
  expect(sent).toEqual(["a t2 keepalive"]);
});

test("a call with a signal that gets no answer is still Unavailable at its limit", async () => {
  const calls = await kit();
  answer = () => "never";
  const caller = new AbortController();
  const called = outcome(
    calls.call("a", {}, { signal: caller.signal, timeoutMs: 5000 }),
  );
  await later(5000);
  expect(called.error).toMatchObject({
    name: "Unavailable",
    status: 503,
    from: "platform",
  });
  // Calling it off afterwards changes nothing.
  caller.abort();
  await settle();
  expect(called.error).toMatchObject({ name: "Unavailable" });
});
