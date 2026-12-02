/**
 * Events and raw routes (docs/protocol/3-live.md), against a real platform running hello, the
 * Python whoami backend and two frontend-only fixture apps.
 */
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import WebSocket from "ws";
import { type Events, isOpen, openEvents } from "./events.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  helloApp,
  Person,
  raw,
  type Running,
  startPlatform,
  waitUntil,
  withTwo,
} from "./platform.ts";

let platform: Running;
let ada: Person;
let bea: Person;
let ws: string;
const tokens: Record<string, string> = {};
const appTokens: Record<string, string> = {};

const apps = () =>
  appsDir(helloApp, ...["whoami-py", "other", "peer"].map((name) => fixture("apps", name)));

/** The BB_APP_TOKEN a backend process was started with. */
const appTokenOf = (pid: number) =>
  readFileSync(`/proc/${pid}/environ`, "utf8")
    .split("\0")
    .find((entry) => entry.startsWith("BB_APP_TOKEN="))!
    .slice("BB_APP_TOKEN=".length);

const call = (token: string | undefined, api: string, op: string, body: unknown = {}) =>
  frameCall(platform.url, token, `/api/w/${ws}/${api}/${op}`, body);
const subscribe = (
  token: string | undefined,
  body: Record<string, unknown>,
  action = "subscribe",
) => frameCall(platform.url, token, `/api/w/${ws}/${action}`, body);
const events = async (token: string) => {
  const opened = await openEvents(platform.port, ws, token);
  if (!isOpen(opened)) throw new Error(JSON.stringify(opened));
  return opened;
};
const publish = (token: string | undefined, body: unknown, headers: Record<string, string> = {}) =>
  raw(
    platform.port,
    "POST",
    "/bb/publish",
    {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...headers,
    },
    JSON.stringify(body),
  );
const stats = async () => (await call(tokens["ada:hello"], "app.bb.hello", "internal.stats")).body;

beforeAll(async () => {
  ({ platform, ada, bea, workspace: ws } = await withTwo({ apps: apps() }));
  await platform.waitFor(/\[hello\] ready/);
  await platform.waitFor(/\[whoami-py\] ready/);
  for (const app of ["hello", "other", "peer"]) {
    tokens[`ada:${app}`] = await ada.frameToken(app);
    tokens[`bea:${app}`] = await bea.frameToken(app);
  }
  appTokens["hello"] = appTokenOf((await stats()).pid);
  const seen = await call(tokens["ada:peer"], "test.bb.whoamipy", "whoami");
  appTokens["whoami-py"] = appTokenOf(seen.body.pid);
});
afterAll(cleanUp);

describe("publishing", () => {
  test("needs the backend's own token, a topic of its own API, and the loopback address", async () => {
    const counter = { topic: "counter", event: { type: "count", value: 1 } };
    expect((await publish(undefined, counter)).status).toBe(401);
    expect((await publish("nonsense", counter)).status).toBe(401);
    // whoami-py's token cannot publish on hello's topic: it is not a topic of its API.
    const other = await publish(appTokens["whoami-py"], counter);
    expect(other.status).toBe(404);
    expect(other.body.error.name).toBe("UnknownOperation");
    const ok = await publish(appTokens["hello"], counter);
    expect(ok.status).toBe(200);
    expect(ok.body.position).toMatch(/^[0-9a-f]+:\d+$/);
    // Only on the address backends are given.
    expect(
      (await publish(appTokens["hello"], counter, { host: `localhost:${platform.port}` })).status,
    ).toBe(403);
    expect(
      (await publish(appTokens["hello"], counter, { "x-forwarded-for": "10.0.0.1" })).status,
    ).toBe(403);
    // Malformed items.
    expect(
      (await publish(appTokens["hello"], { topic: "counter", event: { value: 1 } })).status,
    ).toBe(400);
    expect((await publish(appTokens["hello"], { ...counter, key: "k1" })).status).toBe(400);
    expect(
      (await publish(appTokens["whoami-py"], { topic: "room", event: { type: "said" } })).status,
    ).toBe(400);
  });

  test("a Python backend publishes, with nothing but the standard library", async () => {
    const live = await events(tokens["ada:peer"]!);
    expect(
      (
        await subscribe(tokens["ada:peer"], {
          connection: live.connection,
          topic: "test.bb.whoamipy/seen",
        })
      ).status,
    ).toBe(200);
    await call(tokens["ada:peer"], "test.bb.whoamipy", "whoami");
    await live.waitFor((m) =>
      m.some((x) => x["event"]?.["type"] === "seen" && x["event"]["name"] === "Ada"),
    );
    live.close();
  });

  test("ndjson kept open: each line is delivered as it arrives", async () => {
    const live = await events(tokens["ada:hello"]!);
    await subscribe(tokens["ada:hello"], {
      connection: live.connection,
      topic: "app.bb.hello/counter",
    });
    const answer = new Promise<{ status: number; body: any }>((resolve) => {
      const request = httpRequest(
        {
          host: "127.0.0.1",
          port: platform.port,
          method: "POST",
          path: "/bb/publish",
          headers: {
            authorization: `Bearer ${appTokens["hello"]}`,
            "content-type": "application/x-ndjson",
          },
        },
        (response) => {
          let text = "";
          response.on("data", (chunk) => (text += chunk));
          response.on("end", () =>
            resolve({ status: response.statusCode!, body: JSON.parse(text) }),
          );
        },
      );
      void (async () => {
        request.write(
          `${JSON.stringify({ topic: "counter", event: { type: "count", value: 101 } })}\n`,
        );
        await live.waitFor((m) => m.some((x) => x["event"]?.["value"] === 101));
        request.write(
          `${JSON.stringify({ topic: "counter", event: { type: "count", value: 102 } })}\n`,
        );
        await live.waitFor((m) => m.some((x) => x["event"]?.["value"] === 102));
        request.end();
      })();
    });
    const { status, body } = await answer;
    expect(status).toBe(200);
    expect(body.count).toBe(2);
    live.close();
  });
});

describe("subscribing", () => {
  test("the event connection needs a frame token for this workspace", async () => {
    const none = await openEvents(platform.port, ws, undefined);
    expect(isOpen(none) ? 200 : none.status).toBe(401);
    const wrong = await openEvents(platform.port, "ws_nope", tokens["ada:hello"]);
    expect(isOpen(wrong) ? 200 : wrong.status).toBe(404);
  });

  test("each check of subscribe refuses", async () => {
    const adaPeer = await events(tokens["ada:peer"]!);
    const beaPeer = await events(tokens["bea:peer"]!);
    const as = (token: string | undefined, connection: string, topic: string) =>
      subscribe(token, { connection, topic });
    const expectRefused = async (
      answer: Promise<{ status: number; body: any }>,
      status: number,
      name: string,
    ) => {
      const { status: got, body } = await answer;
      expect(got, JSON.stringify(body)).toBe(status);
      expect(body.error.name).toBe(name);
    };
    await expectRefused(
      as(undefined, adaPeer.connection, "app.bb.hello/counter"),
      401,
      "Unauthenticated",
    );
    await expectRefused(
      as(tokens["ada:peer"], "c_nope", "app.bb.hello/counter"),
      404,
      "UnknownConnection",
    );
    // Someone else's connection.
    await expectRefused(
      as(tokens["ada:peer"], beaPeer.connection, "app.bb.hello/counter"),
      404,
      "UnknownConnection",
    );
    await expectRefused(
      as(tokens["ada:peer"], adaPeer.connection, "app.bb.hello/nope"),
      404,
      "UnknownOperation",
    );
    await expectRefused(
      as(tokens["ada:peer"], adaPeer.connection, "test.bb.whoamipy/room"),
      404,
      "UnknownOperation",
    );
    // The app does not list the API.
    const adaOther = await events(tokens["ada:other"]!);
    await expectRefused(
      as(tokens["ada:other"], adaOther.connection, "app.bb.hello/counter"),
      403,
      "Forbidden",
    );
    // A private topic of another app.
    await expectRefused(
      as(tokens["ada:peer"], adaPeer.connection, "test.bb.whoamipy/secret"),
      403,
      "Forbidden",
    );
    // The member lacks the topic's permission; the owner has it.
    await expectRefused(
      as(tokens["bea:peer"], beaPeer.connection, "test.bb.whoamipy/audit"),
      403,
      "Forbidden",
    );
    expect(
      (await as(tokens["ada:peer"], adaPeer.connection, "test.bb.whoamipy/audit")).status,
    ).toBe(200);
    for (const live of [adaPeer, beaPeer, adaOther]) live.close();
  });

  test("several topics share one connection, and unsubscribe stops one", async () => {
    const live = await events(tokens["ada:peer"]!);
    await subscribe(tokens["ada:peer"], {
      connection: live.connection,
      topic: "app.bb.hello/counter",
    });
    await subscribe(tokens["ada:peer"], {
      connection: live.connection,
      topic: "test.bb.whoamipy/seen",
    });
    await subscribe(tokens["ada:peer"], {
      connection: live.connection,
      topic: "test.bb.whoamipy/room/r1",
    });
    await call(tokens["ada:peer"], "app.bb.hello", "increment");
    await call(tokens["ada:peer"], "test.bb.whoamipy", "whoami");
    await publish(appTokens["whoami-py"], {
      topic: "room",
      key: "r1",
      event: { type: "said", text: "hi" },
    });
    await publish(appTokens["whoami-py"], {
      topic: "room",
      key: "r2",
      event: { type: "said", text: "elsewhere" },
    });
    await live.waitFor((m) =>
      ["app.bb.hello/counter", "test.bb.whoamipy/seen", "test.bb.whoamipy/room/r1"].every((t) =>
        m.some((x) => x["topic"] === t),
      ),
    );
    expect(live.messages.some((x) => x["topic"] === "test.bb.whoamipy/room/r2")).toBe(false);
    await subscribe(
      tokens["ada:peer"],
      { connection: live.connection, topic: "app.bb.hello/counter" },
      "unsubscribe",
    );
    const before = live.messages.filter((x) => x["topic"] === "app.bb.hello/counter").length;
    await call(tokens["ada:peer"], "app.bb.hello", "increment");
    await call(tokens["ada:peer"], "test.bb.whoamipy", "whoami");
    await live.waitFor((m) => m.filter((x) => x["topic"] === "test.bb.whoamipy/seen").length >= 2);
    expect(live.messages.filter((x) => x["topic"] === "app.bb.hello/counter").length).toBe(before);
    live.close();
  });

  test("replay from a position, and PositionGone", async () => {
    const live = await events(tokens["ada:hello"]!);
    const first = await subscribe(tokens["ada:hello"], {
      connection: live.connection,
      topic: "app.bb.hello/counter",
    });
    const from = first.body.position as string;
    const a = (await call(tokens["ada:hello"], "app.bb.hello", "increment")).body.value;
    const b = (await call(tokens["ada:hello"], "app.bb.hello", "increment")).body.value;
    live.close();
    const again = await events(tokens["ada:hello"]!);
    const resumed = await subscribe(tokens["ada:hello"], {
      connection: again.connection,
      topic: "app.bb.hello/counter",
      from,
    });
    expect(resumed.status).toBe(200);
    await again.waitFor((m) => m.filter((x) => x["topic"]).length >= 2);
    expect(again.messages.filter((x) => x["topic"]).map((x) => x["event"].value)).toEqual([a, b]);
    expect(resumed.body.position).toBe(again.messages.at(-1)!["position"]);
    for (const gone of ["nonsense", "00000000:1", `${from.split(":")[0]}:999999`]) {
      const answer = await subscribe(tokens["ada:hello"], {
        connection: again.connection,
        topic: "app.bb.hello/counter",
        from: gone,
      });
      expect(answer.status, gone).toBe(410);
      expect(answer.body.error.name).toBe("PositionGone");
    }
    // More than 1,000 events later, the first position is gone.
    const lines = Array.from({ length: 1001 }, (_, i) =>
      JSON.stringify({ topic: "room", key: "busy", event: { type: "said", text: String(i) } }),
    );
    const firstOnBusy = await publish(appTokens["whoami-py"], {
      topic: "room",
      key: "busy",
      event: { type: "said", text: "first" },
    });
    await raw(
      platform.port,
      "POST",
      "/bb/publish",
      { authorization: `Bearer ${appTokens["whoami-py"]}`, "content-type": "application/x-ndjson" },
      lines.join("\n"),
    );
    const peer = await events(tokens["ada:peer"]!);
    const tooOld = await subscribe(tokens["ada:peer"], {
      connection: peer.connection,
      topic: "test.bb.whoamipy/room/busy",
      from: firstOnBusy.body.position,
    });
    expect(tooOld.status).toBe(410);
    again.close();
    peer.close();
  });

  test("a connection holds at most 100 subscriptions", async () => {
    const live = await events(tokens["ada:peer"]!);
    for (let i = 0; i < 100; i++) {
      const answer = await subscribe(tokens["ada:peer"], {
        connection: live.connection,
        topic: `test.bb.whoamipy/room/k${i}`,
      });
      expect(answer.status).toBe(200);
    }
    const over = await subscribe(tokens["ada:peer"], {
      connection: live.connection,
      topic: "test.bb.whoamipy/room/k100",
    });
    expect(over.status).toBe(400);
    expect(over.body.error.name).toBe("TooManySubscriptions");
    live.close();
  });

  test("a reader that does not keep up is cut off", async () => {
    const live = await events(tokens["ada:peer"]!);
    await subscribe(tokens["ada:peer"], {
      connection: live.connection,
      topic: "test.bb.whoamipy/room/flood",
    });
    live.response.pause();
    const text = "x".repeat(60 * 1024);
    const lines = Array.from({ length: 300 }, () =>
      JSON.stringify({ topic: "room", key: "flood", event: { type: "said", text } }),
    );
    const sent = await raw(
      platform.port,
      "POST",
      "/bb/publish",
      { authorization: `Bearer ${appTokens["whoami-py"]}`, "content-type": "application/x-ndjson" },
      lines.join("\n"),
    );
    expect(sent.status).toBe(200);
    live.response.resume();
    await live.whenEnded;
    const received = live.messages.filter(
      (x) => x["topic"] === "test.bb.whoamipy/room/flood",
    ).length;
    expect(received).toBeLessThan(300);
  });

  test("a keep-alive arrives at least every 15 seconds", async () => {
    const live = await events(tokens["ada:peer"]!);
    await waitUntil(() => live.pings() > 0, 15_000);
    live.close();
  }, 20_000);

  test("after a restart, every position is gone", async () => {
    const { platform: other, ada: owner } = await withTwo({ apps: apps() });
    await other.waitFor(/\[hello\] ready/);
    const token = await owner.frameToken("hello");
    const otherWs = (await owner.call("GET", "/shell/me")).body.workspace.id;
    const opened = await openEvents(other.port, otherWs, token);
    if (!isOpen(opened)) throw new Error("no connection");
    const sub = await frameCall(other.url, token, `/api/w/${otherWs}/subscribe`, {
      connection: opened.connection,
      topic: "app.bb.hello/counter",
    });
    opened.close();
    await other.stop();
    const again = await startPlatform({ dataDir: other.dataDir, apps: apps() });
    const owner2 = new Person(again.url);
    owner2.cookies = owner.cookies;
    const token2 = await owner2.frameToken("hello");
    const reopened = await openEvents(again.port, otherWs, token2);
    if (!isOpen(reopened)) throw new Error("no connection");
    const gone = await frameCall(again.url, token2, `/api/w/${otherWs}/subscribe`, {
      connection: reopened.connection,
      topic: "app.bb.hello/counter",
      from: sub.body.position,
    });
    expect(gone.status).toBe(410);
    expect(gone.body.error.name).toBe("PositionGone");
    reopened.close();
  });
});

describe("raw routes", () => {
  const rawPath = (rest: string) => `/api/w/${ws}/raw/hello${rest}`;

  test("method, path, query, headers and body pass; Authorization, Cookie and Host do not", async () => {
    const answer = await raw(
      platform.port,
      "PUT",
      rawPath("/echo/request?x=1&y=two"),
      {
        authorization: `Bearer ${tokens["ada:hello"]}`,
        cookie: "secret=1",
        "x-custom": "kept",
        "content-type": "text/plain",
        "bb-caller": "forged",
      },
      "the body",
    );
    expect(answer.status).toBe(200);
    expect(answer.headers["x-hello"]).toBe("yes");
    expect(answer.headers["access-control-allow-origin"]).toBe("*");
    const seen = answer.body;
    expect(seen.method).toBe("PUT");
    expect(seen.path).toBe("/bb/raw/echo/request");
    expect(seen.query).toBe("?x=1&y=two");
    expect(seen.body).toBe("the body");
    expect(seen.headers["x-custom"]).toBe("kept");
    expect(seen.headers["content-type"]).toBe("text/plain");
    expect(seen.headers["authorization"]).toBeUndefined();
    expect(seen.headers["cookie"]).toBeUndefined();
    expect(seen.headers["host"]).not.toContain(String(platform.port));
    const claims = JSON.parse(
      Buffer.from(seen.headers["bb-caller"].split(".")[1], "base64url").toString(),
    );
    expect(claims).toMatchObject({ op: "raw:/echo", aud: "hello", name: "Ada" });
    expect(seen.caller).toBe("Ada");
  });

  test("a call straight to the backend without BB-Caller is refused", async () => {
    const port = Number(
      (platform.output().match(/\[hello\] ready on 127\.0\.0\.1:(\d+)/) ?? [])[1],
    );
    const direct = await raw(port, "GET", "/bb/raw/echo/request", { host: `127.0.0.1:${port}` });
    expect(direct.status).toBe(401);
  });

  test("the checks: token, app may use the route, route exists", async () => {
    const get = (token: string | undefined, rest: string) =>
      raw(
        platform.port,
        "GET",
        rawPath(rest),
        token === undefined ? {} : { authorization: `Bearer ${token}` },
      );
    expect((await get(undefined, "/echo/request")).status).toBe(401);
    // /echo is private to hello: peer uses the API, other does not; neither may use it.
    for (const app of ["peer", "other"]) {
      const answer = await raw(platform.port, "GET", `/api/w/${ws}/raw/hello/echo/request`, {
        authorization: `Bearer ${tokens[`ada:${app}`]}`,
      });
      expect(answer.status, app).toBe(403);
    }
    expect((await get(tokens["ada:hello"], "/nope")).status).toBe(404);
    expect((await get(tokens["ada:hello"], "/echoes")).status).toBe(404);
    expect(
      (
        await raw(platform.port, "GET", `/api/w/${ws}/raw/nope/echo`, {
          authorization: `Bearer ${tokens["ada:hello"]}`,
        })
      ).status,
    ).toBe(404);
  });

  test("a streamed answer is not buffered: the first tick arrives before it ends", async () => {
    const first = await new Promise<string>((resolve, reject) => {
      const request = httpRequest(
        {
          host: "127.0.0.1",
          port: platform.port,
          path: rawPath("/echo/ticks"),
          headers: { authorization: `Bearer ${tokens["ada:hello"]}` },
        },
        (response) => {
          expect(response.headers["content-type"]).toBe("text/event-stream");
          response.setEncoding("utf8");
          response.once("data", (chunk: string) => {
            resolve(chunk);
            request.destroy();
          });
        },
      );
      request.on("error", (error) =>
        error.message.includes("aborted") ? undefined : reject(error),
      );
      request.end();
    });
    expect(first).toBe('data: {"tick":1}\n\n');
  });

  const socket = (token: string | undefined, protocols?: string[]) =>
    new WebSocket(
      `ws://127.0.0.1:${platform.port}${rawPath("/echo")}`,
      protocols ?? ["bb.v1", ...(token === undefined ? [] : [`bb.token.${token}`])],
    );
  const refusedStatus = (ws: WebSocket) =>
    new Promise<number>((resolve) => {
      ws.on("unexpected-response", (_, response) => resolve(response.statusCode ?? 0));
      ws.on("open", () => resolve(101));
      ws.on("error", () => undefined);
    });

  test("a WebSocket with the token echoes; without it, or for another app, the upgrade is refused", async () => {
    const echo = socket(tokens["ada:hello"]);
    await new Promise((resolve) => echo.on("open", resolve));
    expect(echo.protocol).toBe("bb.v1");
    const reply = new Promise((resolve) => echo.once("message", (data) => resolve(String(data))));
    echo.send("hello there");
    expect(await reply).toBe("hello there");
    echo.close();
    expect(await refusedStatus(socket(undefined))).toBe(401);
    expect(await refusedStatus(socket("nonsense"))).toBe(401);
    expect(await refusedStatus(socket(tokens["ada:peer"]))).toBe(403);
    expect(
      await refusedStatus(socket(tokens["ada:hello"], [`bb.token.${tokens["ada:hello"]}`])),
    ).toBe(400);
  });
});

describe("taking access away", () => {
  /** A member with an event connection, a ticks response and a WebSocket open. */
  const openEverything = async (person: Person) => {
    const token = await person.frameToken("hello");
    const live = await events(token);
    await subscribe(token, { connection: live.connection, topic: "app.bb.hello/counter" });
    let ticksEnded = false;
    const ticks = await new Promise<void>((resolve) => {
      const request = httpRequest(
        {
          host: "127.0.0.1",
          port: platform.port,
          path: `/api/w/${ws}/raw/hello/echo/ticks`,
          headers: { authorization: `Bearer ${token}` },
        },
        (response) => {
          response.once("data", () => resolve());
          response.on("close", () => (ticksEnded = true));
          response.on("error", () => (ticksEnded = true));
        },
      );
      request.on("error", () => (ticksEnded = true));
      request.end();
    }).then(() => () => ticksEnded);
    const echo = new WebSocket(`ws://127.0.0.1:${platform.port}/api/w/${ws}/raw/hello/echo`, [
      "bb.v1",
      `bb.token.${token}`,
    ]);
    await new Promise((resolve) => echo.on("open", resolve));
    let socketClosed = false;
    echo.on("close", () => (socketClosed = true));
    return { token, live, ticksEnded: ticks, socketClosed: () => socketClosed };
  };

  const expectAllClosed = async (
    open: Awaited<ReturnType<typeof openEverything>>,
    before: number,
  ) => {
    // Promptly: well inside the sweep that would catch it anyway.
    await waitUntil(() => open.live.ended() && open.ticksEnded() && open.socketClosed(), 2000);
    const closed = open.live.messages.at(-1)!;
    expect(closed["type"]).toBe("closed");
    expect(closed["error"]["name"]).toBe("Unauthenticated");
    // The backend saw its side of the raw ones close.
    await waitUntil(async () => (await stats()).raw.open === before, 2000);
    expectRefusedCall(await call(open.token, "app.bb.hello", "whoami"));
  };
  const expectRefusedCall = (answer: { status: number; body: any }) => {
    expect(answer.status).toBe(401);
    expect(answer.body.error.name).toBe("Unauthenticated");
  };

  test("removing a member closes everything they have open, at once", async () => {
    const before = (await stats()).raw.open;
    const open = await openEverything(bea);
    expect((await stats()).raw.open).toBe(before + 2);
    const beaId = (await bea.call("GET", "/shell/me")).body.me.id;
    expect((await ada.call("DELETE", `/shell/members/${beaId}`)).status).toBe(200);
    await expectAllClosed(open, before);
  });

  test("signing out closes everything that sign-in has open, and nothing else", async () => {
    const before = (await stats()).raw.open;
    const second = await ada.another("ada@example.com");
    const mine = await openEverything(ada);
    const open = await openEverything(second);
    expect((await second.call("POST", "/shell/auth/sign-out", {})).status).toBe(200);
    await expectAllClosed(open, before + 2);
    // Ada's other sign-in keeps what it has open.
    expect(mine.live.ended()).toBe(false);
    expect(mine.socketClosed()).toBe(false);
    mine.live.close();
  });
});

export type { Events };
