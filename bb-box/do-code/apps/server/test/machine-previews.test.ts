import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Bb, callTool, newThread } from "@do-code/builtin-plugins/test/helpers.ts";
import type { Resource } from "@do-code/protocol";
import { chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { type SandboxServer, sandboxServer } from "./sandbox-server.ts";

type Opened = { previewId: string; url: string; expiresAt: number; machine: string; port: number };

/** The Chromium this computer already has, if it has one: none is downloaded. */
const browserPath = (() => {
  const cache = join(homedir(), ".cache", "ms-playwright");
  const found = (existsSync(cache) ? readdirSync(cache) : [])
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort()
    .flatMap((name) =>
      ["chrome-linux64", "chrome-linux"].map((dir) => join(cache, name, dir, "chrome")),
    )
    .filter((path) => existsSync(path));
  return process.env.PLAYWRIGHT_CHROMIUM_PATH ?? found.at(-1);
})();

/**
 * A small site as a dev server would serve it: a page whose script is at an absolute path, an
 * endpoint that sets a cookie and one that tells what it was sent, a redirect to its own
 * address, and a WebSocket that echoes.
 */
const site = (port: number, ws: string) => `
const { WebSocketServer } = require(${JSON.stringify(ws)})
const page = '<!doctype html><title>loading</title><body><script src="/assets/app.js"></script>'
const script = 'fetch("/api/login",{method:"POST"}).then(()=>fetch("/api/me")).then(r=>r.json()).then(me=>{document.title=me.headers.cookie||"no cookie";const s=new WebSocket("ws://"+location.host+"/echo");s.onopen=()=>s.send("hot");s.onmessage=e=>{document.body.dataset.echo=e.data}})'
const server = require("http").createServer((q, s) => {
  let body = ""
  q.on("data", (c) => (body += c))
  q.on("end", () => {
    const path = q.url.split("?")[0]
    if (path === "/") return s.writeHead(200, { "content-type": "text/html" }).end(page)
    if (path === "/assets/app.js") return s.writeHead(200, { "content-type": "text/javascript" }).end(script)
    if (path === "/api/login") return s.writeHead(200, { "set-cookie": "sid=abc; Path=/; HttpOnly" }).end("in")
    if (path === "/go") return s.writeHead(302, { location: "http://localhost:${port}/there?x=1" }).end()
    s.writeHead(200, { "content-type": "application/json" })
    s.end(JSON.stringify({ url: q.url, method: q.method, headers: q.headers, body }))
  })
})
const sockets = new WebSocketServer({ server, path: "/echo", handleProtocols: (offered) => (offered.has("chat") ? "chat" : false) })
sockets.on("connection", (socket, q) => {
  socket.on("message", (data, binary) => {
    if (!binary && data.toString() === "bye") return socket.close(4000, "done")
    if (!binary && data.toString() === "who") return socket.send(JSON.stringify(q.headers))
    socket.send(data, { binary })
  })
})
server.listen(${port}, "127.0.0.1")
`;

/** A port's own origin in a browser: `<id>.localhost`, straight through to the machine. */
describe("a preview of a sandbox's port, on an origin of its own", () => {
  let at: SandboxServer;
  let bb: Bb;
  let threadId: string;
  let port: number;
  let opened: Opened;

  beforeAll(async () => {
    at = await sandboxServer();
    bb = at.bb;
    await bb.person("mallory");
    threadId = (await newThread(bb)).id;
    expect((await callTool(bb, threadId, "bash", { command: "true" })).call.status).toBe("done");
    // One of the ports this checkout's tests may use (20390 to 20399 on the machine it was built
    // on), not a random one that may be another program's.
    port = Number(process.env.DOCODE_PREVIEW_TEST_PORT ?? 20391);
    const home = at.homes()[0]!;
    writeFileSync(join(home, "site.cjs"), site(port, createRequire(import.meta.url).resolve("ws")));
    const started = await callTool(bb, threadId, "bash", {
      command: `nohup ${process.execPath} site.cjs >/dev/null 2>&1 &`,
    });
    expect(started.call.status).toBe("done");
    // The site is on this computer: wait until it answers, rather than for a second.
    await vi.waitFor(
      async () => {
        if (!(await fetch(`http://127.0.0.1:${port}/`)).ok) throw new Error("not yet");
      },
      { timeout: 15_000, interval: 100 },
    );
    opened = await open(threadId, { port });
  }, 120_000);
  afterAll(() => at.close());

  const open = (thread: string, input: object) =>
    bb.api<Opened>("sawyer", "POST", `/api/v1/threads/${thread}/previews`, input);
  const hostOf = (id: string) => `${id}.localhost:${at.port}`;
  /** Ask the server as a browser would ask a preview: by its host name, and nothing else. */
  const ask = (
    id: string,
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ) =>
    new Promise<{
      status: number;
      headers: Record<string, string | string[] | undefined>;
      text: string;
    }>((done, failed) => {
      const outgoing = httpRequest(
        {
          host: "127.0.0.1",
          port: at.port,
          path,
          method: init.method ?? "GET",
          headers: { ...init.headers, host: hostOf(id) },
        },
        (incoming) => {
          let text = "";
          incoming.on("data", (chunk) => (text += chunk));
          incoming.on("end", () =>
            done({ status: incoming.statusCode!, headers: incoming.headers, text }),
          );
        },
      );
      outgoing.on("error", failed);
      outgoing.end(init.body);
    });
  const dial = (id: string, protocols: string[] = []) =>
    new WebSocket(`ws://127.0.0.1:${at.port}/echo`, protocols, { headers: { host: hostOf(id) } });
  const next = (socket: WebSocket) =>
    new Promise<{ data: Buffer; binary: boolean }>((done) =>
      socket.once("message", (data, binary) => done({ data: data as Buffer, binary })),
    );

  it("opens one for whoever may read the thread, at an address nobody could guess", async () => {
    expect(opened.previewId).toMatch(/^[a-z2-7]{26}$/);
    expect(opened.url).toBe(`http://${hostOf(opened.previewId)}/`);
    expect(opened.expiresAt).toBeGreaterThan(Date.now() + 7 * 60 * 60_000);
    // Asked again, the same address.
    expect((await open(threadId, { port })).previewId).toBe(opened.previewId);
    const { previews } = await bb.api<{ previews: Opened[] }>(
      "sawyer",
      "GET",
      `/api/v1/threads/${threadId}/previews`,
    );
    expect(previews).toMatchObject([{ previewId: opened.previewId, port }]);
    const stranger = await bb.handle(
      new Request(`http://docode.test/api/v1/threads/${threadId}/previews`, {
        method: "POST",
        headers: { "x-test-user": "mallory", "content-type": "application/json" },
        body: JSON.stringify({ port }),
      }),
    );
    expect(stranger.status).toBe(404);
  });

  it("loads the site with its absolute paths, its cookie and its redirects, as its own origin", async () => {
    const page = await ask(opened.previewId, "/");
    expect(page.status).toBe(200);
    expect(page.text).toContain('src="/assets/app.js"');
    expect(page.headers["x-robots-tag"]).toBe("noindex");
    expect(page.headers["referrer-policy"]).toBe("no-referrer");
    expect(page.headers["content-security-policy"]).toBeUndefined();
    const script = await ask(opened.previewId, "/assets/app.js");
    expect(script.status).toBe(200);
    expect(script.headers["content-type"]).toBe("text/javascript");

    const login = await ask(opened.previewId, "/api/login", { method: "POST" });
    expect(login.headers["set-cookie"]).toEqual(["sid=abc; Path=/; HttpOnly"]);
    const posted = await ask(opened.previewId, "/api/me?x=1", { method: "PUT", body: "typed" });
    expect(JSON.parse(posted.text)).toMatchObject({
      url: "/api/me?x=1",
      method: "PUT",
      body: "typed",
    });
    const moved = await ask(opened.previewId, "/go");
    expect(moved.status).toBe(302);
    expect(moved.headers.location).toBe(`http://${hostOf(opened.previewId)}/there?x=1`);
  });

  it("sends the machine the preview's own cookies and never the app's session", async () => {
    const seen = await ask(opened.previewId, "/api/me", {
      headers: {
        cookie: "sid=abc; better-auth.session_token=secret; __Secure-better-auth.session_token=s2",
        authorization: "Bearer docode_secret",
        "x-test-user": "sawyer",
        "x-forwarded-for": "10.0.0.1",
        origin: `http://${hostOf(opened.previewId)}`,
      },
    });
    const { headers } = JSON.parse(seen.text) as { headers: Record<string, string> };
    expect(headers.cookie).toBe("sid=abc");
    expect(headers.host).toBe(`localhost:${port}`);
    expect(headers.origin).toBe(`http://localhost:${port}`);
    for (const name of ["authorization", "x-test-user", "x-forwarded-for"]) {
      expect(headers[name]).toBeUndefined();
    }
    // Its own server's authorization is its own business.
    const own = await ask(opened.previewId, "/api/me", { headers: { authorization: "Basic abc" } });
    expect(JSON.parse(own.text).headers.authorization).toBe("Basic abc");
  });

  it("carries a WebSocket to the port: text, bytes, the subprotocol and the close code", async () => {
    const socket = dial(opened.previewId, ["other", "chat"]);
    await new Promise((done, failed) => socket.once("open", done).once("error", failed));
    expect(socket.protocol).toBe("chat");
    socket.send("hello");
    expect(await next(socket)).toMatchObject({ data: Buffer.from("hello"), binary: false });
    socket.send(Buffer.from([0, 1, 2, 255]));
    expect(await next(socket)).toEqual({ data: Buffer.from([0, 1, 2, 255]), binary: true });
    socket.send("who");
    const headers = JSON.parse((await next(socket)).data.toString()) as Record<string, string>;
    expect(headers.host).toBe(`localhost:${port}`);
    socket.send("bye");
    const closed = await new Promise<[number, string]>((done) =>
      socket.once("close", (code, reason) => done([code, reason.toString()])),
    );
    expect(closed).toEqual([4000, "done"]);

    // Nothing there to take one: refused before the browser's is accepted.
    const nowhere = await open(threadId, { port: port + 1 });
    const refused = dial(nowhere.previewId);
    expect(
      await new Promise((done) => refused.once("error", (error) => done(error.message))),
    ).toContain("502");
  });

  it.skipIf(browserPath === undefined)(
    "loads in a real browser, where the page's own requests and its socket work",
    async () => {
      const browser = await chromium.launch({ executablePath: browserPath! });
      try {
        const page = await browser.newPage();
        await page.goto(opened.url);
        // The script came from an absolute path; its requests carried the cookie it was given.
        await expect.poll(() => page.title(), { timeout: 20_000 }).toBe("sid=abc");
        await expect
          .poll(() => page.evaluate(() => document.body.dataset.echo), { timeout: 20_000 })
          .toBe("hot");
      } finally {
        await browser.close();
      }
    },
    60_000,
  );

  it("counts a look at a preview as use of the thread's sandbox, written down once for a burst", async () => {
    const { resources } = await bb.api<{ resources: Resource[] }>(
      "sawyer",
      "GET",
      `/api/v1/resources/${threadId}`,
    );
    const sandbox = resources.find((one) => one.kind === "machine")!;
    const { machineId } = sandbox.data as { machineId: string };
    /**
     * When the thread has its sandbox as last used. Asking is a use as well, but one so soon
     * after another is not written down, so what comes back is what was kept before.
     */
    const usedAt = async () => {
      const asked = await callTool(bb, threadId, "machine_op", {
        op: "noteUse",
        input: { machineId },
      });
      return (JSON.parse(String(asked.call.output)) as { usedAt: number }).usedAt;
    };
    // The clock, moved by hand: a use is written down at most every half minute.
    const real = Date.now.bind(Date);
    let ahead = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
    try {
      const before = await usedAt();
      expect(before).toBeLessThanOrEqual(Date.now());

      ahead += 60_000;
      const looked = Date.now();
      expect((await ask(opened.previewId, "/")).status).toBe(200);
      // Read a while after: had the look not been written, this would answer its own time.
      ahead += 10_000;
      const first = await usedAt();
      expect(first).toBeGreaterThanOrEqual(looked);
      expect(first).toBeLessThan(looked + 10_000);
      expect(first).toBeGreaterThan(before + 30_000);

      // A page's worth of requests over the next seconds: nothing more is written.
      for (let i = 0; i < 12; i++) {
        ahead += 1_000;
        expect((await ask(opened.previewId, `/assets/app.js?${i}`)).status).toBe(200);
      }
      expect(await usedAt()).toBe(first);

      // Still being looked at a minute later: the time moves again.
      ahead += 60_000;
      const again = Date.now();
      expect((await ask(opened.previewId, "/api/me")).status).toBe(200);
      ahead += 10_000;
      const second = await usedAt();
      expect(second).toBeGreaterThanOrEqual(again);
      expect(second).toBeLessThan(again + 10_000);

      // A machine that is not a sandbox of this thread's own has no time kept.
      const other = await callTool(bb, threadId, "machine_op", {
        op: "noteUse",
        input: { machineId: "no-such-machine" },
      });
      expect(JSON.parse(String(other.call.output))).toEqual({ usedAt: null });
    } finally {
      clock.mockRestore();
    }
  }, 60_000);

  it("puts the address on the thread's preview, once one is open", async () => {
    await callTool(bb, threadId, "machines", { action: "preview", port });
    await bb.api("sawyer", "POST", `/api/v1/resources/${threadId}/refresh`, {});
    const { resources } = await bb.api<{ resources: Resource[] }>(
      "sawyer",
      "GET",
      `/api/v1/resources/${threadId}`,
    );
    expect(resources.find((one) => one.kind === "preview")).toMatchObject({
      data: { port },
      state: { answers: true, status: 200, previewUrl: opened.url, previewId: opened.previewId },
    });
  });

  it("answers 404 for an id that is unknown, ran out or was closed, and never serves the app", async () => {
    expect((await ask("a".repeat(26), "/")).status).toBe(404);
    const brief = await open(threadId, { port: port + 2, ttlMs: 1 });
    await new Promise((done) => setTimeout(done, 20));
    expect((await ask(brief.previewId, "/")).status).toBe(404);

    // The server's own port, as a machine on the same computer could name it: refused.
    const self = await open(threadId, { port: at.port });
    expect((await ask(self.previewId, "/api/health")).status).toBe(508);
    await bb.api("sawyer", "DELETE", `/api/v1/threads/${threadId}/previews/${self.previewId}`);
    expect((await ask(self.previewId, "/api/health")).status).toBe(404);
    // A host that is no preview's is the app, as it ever was: it asks who is calling.
    expect((await ask("localhost", "/api/v1/threads")).status).toBe(401);
  });

  it("stops answering when its thread is deleted", async () => {
    expect((await ask(opened.previewId, "/")).status).toBe(200);
    await bb.api("sawyer", "DELETE", `/api/v1/threads/${threadId}`);
    expect((await ask(opened.previewId, "/")).status).toBe(404);
    const socket = dial(opened.previewId);
    expect(
      await new Promise((done) => socket.once("error", (error) => done(error.message))),
    ).toContain("404");
  });
});
