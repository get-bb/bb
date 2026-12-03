import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GitFile, GitState } from "@do-code/builtin-plugins/git/contract.ts";
import { machines, type Terminal } from "@do-code/builtin-plugins/machines/contract.ts";
import { type Bb, callTool, deployment, newThread } from "@do-code/builtin-plugins/test/helpers.ts";
import { definePlugin, type ServerApi } from "@do-code/plugin";
import { defineTool, Type } from "@do-code/plugin/agent";
import type { Resource, ThreadState } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";

const daemonDir = fileURLToPath(new URL("../../daemon", import.meta.url));

/** Calls one of the machines operations that only the server reaches, as a plugin would. */
const reach = definePlugin({
  manifest: { id: "panels-under-test" },
  server(bb: ServerApi) {
    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    bb.agent.extend({
      tools: [
        defineTool({
          name: "machine_op",
          description: "Call an operation of machines",
          parameters: Type.Object({ op: Type.String(), input: Type.Any() }),
          execute: async ({ op, input }) => {
            const result = await bb.call((machines as never)[op as string], {
              threadId: thread.id,
              ...(input as object),
            } as never);
            return { output: [{ type: "text" as const, text: JSON.stringify(result) }] };
          },
        }),
      ],
    });
  },
});

/**
 * What the app's panels ask of a machine, against a sandbox with a real daemon in it that
 * dialled a real socket: a terminal, a port, listings and search, diffs, and the stopping and
 * deleting of a sandbox with its thread.
 */
describe("a sandbox as the app's panels use it", () => {
  let bb: Bb;
  let server: Server;
  let root: string;
  const sockets = new WebSocketServer({ noServer: true });
  let threadId: string;
  let sandbox: string;
  let home: string;

  beforeAll(async () => {
    execFileSync(process.execPath, ["build.mjs"], { cwd: daemonDir, stdio: "ignore" });
    root = mkdtempSync(join(tmpdir(), "docode-panels-"));
    server = createServer((incoming, outgoing) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of incoming) chunks.push(chunk as Buffer);
        const response = await bb.handle(
          new Request(`http://${incoming.headers.host}${incoming.url}`, {
            method: incoming.method,
            headers: incoming.headers as Record<string, string>,
            ...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) }),
          }),
        );
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        outgoing.end(Buffer.from(await response.arrayBuffer()));
      })().catch(() => outgoing.writeHead(500).end());
    });
    server.on("upgrade", (incoming, socket, head) => {
      void (async () => {
        const admitted = await bb.admitDaemon(
          new Request(`http://${incoming.headers.host}${incoming.url}`, {
            headers: incoming.headers as Record<string, string>,
          }),
        );
        if (admitted === undefined) return socket.destroy();
        sockets.handleUpgrade(incoming, socket, head, (accepted) => {
          void bb.connectComputer(admitted.computerId, accepted as never, admitted.request);
        });
      })();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    bb = await deployment(
      {
        DOCODE_SANDBOX: "process",
        DOCODE_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        DOCODE_PROCESS_MACHINES: root,
        DOCODE_DAEMON_PATH: join(daemonDir, "dist", "daemon.cjs"),
      },
      [reach],
    );
    await bb.person("mallory");
    threadId = (await newThread(bb)).id;
    const made = await callTool(bb, threadId, "bash", {
      command: [
        "mkdir -p proj/src && cd proj && git init -q -b main",
        "echo one > a.txt && echo ignored.log > .gitignore && touch ignored.log src/app.ts",
        "printf 'a\\0b' > bin.dat && git add -A",
        "git -c user.email=a@b.c -c user.name=n commit -qm first",
        "echo two >> a.txt && echo new > src/new.ts",
      ].join(" && "),
    });
    expect(made.call.status).toBe("done");
    home = readdirSync(root)
      .map((name) => join(root, name))
      .find((path) => statSync(path).isDirectory())!;
    sandbox = (await listed()).find((one) => one.kind === "machine")!.title;
  }, 120_000);

  afterAll(async () => {
    // The deployment ends its sandboxes' daemons as it closes, whatever a failed test left
    // running. Their sockets go with them, and the server they dialled can then close.
    await bb?.close();
    for (const socket of sockets.clients) socket.terminate();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const listed = async () =>
    (await bb.api<{ resources: Resource[] }>("sawyer", "GET", `/api/v1/resources/${threadId}`))
      .resources;
  const running = (): boolean => {
    try {
      process.kill(Number(readFileSync(`${home}.pid`, "utf8")), 0);
      return true;
    } catch {
      return false;
    }
  };
  const op = async <T>(name: string, input: object = {}): Promise<T> => {
    const { call } = await callTool(bb, threadId, "machine_op", { op: name, input });
    expect(call.status, String(call.output)).toBe("done");
    return JSON.parse(String(call.output)) as T;
  };
  const as = (user: string, path: string, init: RequestInit = {}) =>
    bb.handle(
      new Request(`http://docode.test${path}`, {
        ...init,
        headers: { "x-test-user": user, ...(init.headers as Record<string, string>) },
      }),
    );

  type StreamEvent = {
    type: string;
    offset: number;
    next?: number;
    data?: string;
    code?: number | null;
  };
  /** Follow a terminal until `done` says so. Answers the events, and the bytes as text. */
  const follow = async (path: string, done: (text: string, events: StreamEvent[]) => boolean) => {
    const abort = new AbortController();
    const response = await as("sawyer", path, { signal: abort.signal });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    const events: StreamEvent[] = [];
    let text = "";
    let pending = "";
    while (!done(text, events)) {
      const { value, done: ended } = await reader.read();
      if (ended) break;
      pending += value;
      const parts = pending.split("\n\n");
      pending = parts.pop()!;
      for (const part of parts) {
        if (!part.startsWith("data: ")) continue;
        const event = JSON.parse(part.slice(6)) as StreamEvent;
        events.push(event);
        if (event.type === "output") text += Buffer.from(event.data!, "base64").toString("utf8");
      }
    }
    abort.abort();
    return { events, text };
  };

  it("says in the timeline that the thread works in a new sandbox, and of which kind", async () => {
    const state = await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);
    const rows = state.messages
      .flatMap((message) => message.parts)
      .filter((part) => part.type === "row" && part.kind === "machines.started");
    // The sandbox got the name every unnamed one gets, which is not said: title and detail
    // are read together, and "a new sandbox sandbox" is what that used to read as.
    expect(sandbox).toBe("sandbox");
    expect(rows).toMatchObject([
      { title: "Working in a new sandbox", detail: "Sandbox on this server", status: "done" },
    ]);
  });

  it("opens a terminal, types into it, resizes it, replays it from an offset, and tells its end", async () => {
    const base = `/api/v1/threads/${threadId}/terminals`;
    const opened = await bb.api<Terminal>("sawyer", "POST", base, { cols: 80, rows: 24 });
    expect(opened).toMatchObject({ machine: sandbox, cols: 80, rows: 24, exit: null, cwd: home });
    const terminal = `${base}/${opened.terminalId}`;

    await bb.api("sawyer", "POST", `${terminal}/write`, { data: "echo hi\n" });
    const first = await follow(`${terminal}/stream`, (text) => /[\r\n]hi\r\n/.test(text));
    expect(first.events[0]).toMatchObject({ type: "attached", offset: 0, cols: 80, rows: 24 });
    // What was typed is echoed by the tty, and then the command prints on a line of its own.
    expect(first.text).toMatch(/[\r\n]hi\r\n/);

    await bb.api("sawyer", "POST", `${terminal}/resize`, { cols: 120, rows: 40 });
    await bb.api("sawyer", "POST", `${terminal}/write`, { data: "stty size\n" });
    const resized = await follow(`${terminal}/stream`, (text) => text.includes("40 120"));
    // Attached from the start again: the scroll-back replays what was printed before.
    expect(resized.text.startsWith(first.text)).toBe(true);
    expect(
      (await bb.api<{ terminals: Terminal[] }>("sawyer", "GET", base)).terminals,
    ).toMatchObject([{ terminalId: opened.terminalId, cols: 120, rows: 40 }]);

    // From an offset: only what came after it, and then the end.
    await bb.api("sawyer", "POST", `${terminal}/write`, { data: "exit 3\n" });
    const rest = await follow(`${terminal}/stream?after=5`, (_text, events) =>
      events.some((event) => event.type === "exit"),
    );
    expect(rest.events[0]).toMatchObject({ type: "attached", offset: 5 });
    expect(rest.events[1]).toMatchObject({ type: "output", offset: 5 });
    expect(rest.text.startsWith(resized.text.slice(5, 40))).toBe(true);
    expect(rest.events.at(-1)).toMatchObject({ type: "exit", code: 3 });

    // Somebody who cannot see the thread cannot follow its terminal, and a reader cannot type.
    expect((await as("mallory", `${terminal}/stream`)).status).toBe(404);
    expect((await bb.request("sawyer", "DELETE", terminal)).status).toBe(200);
    expect((await bb.api<{ terminals: Terminal[] }>("sawyer", "GET", base)).terminals).toEqual([]);
    expect((await as("sawyer", `${terminal}/stream`)).status).toBe(404);
  }, 60_000);

  it("shows a stored value printed in a terminal as its name, at every offset", async () => {
    const SECRET = "hunter2-sekrit-value";
    const kept = await bb.request("sawyer", "PUT", "/api/v1/credentials", {
      scope: "personal",
      kind: "env",
      name: "PANEL_TOKEN",
      value: SECRET,
      inject: "always",
    });
    expect(kept.status, await kept.text()).toBeLessThan(300);
    // A thread begun after it was stored: what a thread knows of the store is kept a while.
    const thread = (await newThread(bb)).id;
    await callTool(bb, thread, "bash", { command: "true" });
    const base = `/api/v1/threads/${thread}/terminals`;
    const opened = await bb.api<Terminal>("sawyer", "POST", base, { cols: 80, rows: 24 });
    const terminal = `${base}/${opened.terminalId}`;
    await bb.api("sawyer", "POST", `${terminal}/write`, { data: `echo x-${SECRET}-y\n` });
    // Typed, and printed: the tty's echo of the line and the command's own output.
    const twice = /x-‹PANEL_TOKEN›-y[^]*[\r\n]x-‹PANEL_TOKEN›-y\r\n/;
    const whole = await follow(`${terminal}/stream`, (text) => twice.test(text));
    expect(whole.text).toMatch(twice);
    expect(whole.text).not.toContain(SECRET);
    // Read again from the middle of the value, as a reader who was sent its beginning would:
    // the rest of it is not what they are sent.
    const at = new TextEncoder().encode(whole.text.slice(0, whole.text.indexOf("‹"))).length + 6;
    const rest = await follow(`${terminal}/stream?after=${at}`, (text) => text.includes("-y"));
    expect(rest.text.startsWith("‹PANEL_TOKEN›-y")).toBe(true);
    expect(rest.text).not.toContain(SECRET.slice(8));
    await bb.request("sawyer", "DELETE", terminal);
  }, 60_000);

  it("serves a port of the sandbox as a sandboxed page, and sends the machine no cookie", async () => {
    // One of the ports this checkout's tests may use (20390 to 20399 on the machine it was built
    // on), not a random one that may be another program's.
    const port = Number(process.env.DOCODE_PANEL_TEST_PORT ?? 20392);
    const program = `require("http").createServer((q,s)=>{let b="";q.on("data",c=>b+=c);q.on("end",()=>{if(q.url==="/go"){s.writeHead(302,{location:"/there"});return s.end()}s.setHeader("set-cookie","a=b");s.setHeader("content-type","text/html");s.end(JSON.stringify({url:q.url,method:q.method,headers:q.headers,body:b}))})}).listen(${port},"127.0.0.1")`;
    const started = await callTool(bb, threadId, "bash", {
      command: `nohup ${process.execPath} -e '${program}' >/dev/null 2>&1 &`,
    });
    expect(started.call.status).toBe("done");
    // The server is on this computer: wait until it answers, rather than for a second.
    await vi.waitFor(
      async () => {
        if (!(await fetch(`http://127.0.0.1:${port}/`)).ok) throw new Error("not yet");
      },
      { timeout: 15_000, interval: 100 },
    );
    const path = `/api/v1/threads/${threadId}/ports/${port}`;

    const page = await as("sawyer", `${path}/some/page?x=1`, {
      headers: { cookie: "session=secret", "x-docode-door": "app", accept: "text/html" },
    });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toMatch(/^sandbox allow-scripts/);
    expect(page.headers.get("content-security-policy")).not.toContain("allow-same-origin");
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    expect(page.headers.get("set-cookie")).toBeNull();
    expect(page.headers.get("content-type")).toBe("text/html");
    const seen = (await page.json()) as { url: string; headers: Record<string, string> };
    expect(seen.url).toBe("/some/page?x=1");
    expect(seen.headers.accept).toBe("text/html");
    expect(seen.headers.host).toBe(`localhost:${port}`);
    for (const name of ["cookie", "authorization", "x-test-user", "x-docode-door"]) {
      expect(seen.headers[name]).toBeUndefined();
    }

    const posted = await as("sawyer", `${path}/submit`, { method: "POST", body: "typed" });
    expect(await posted.json()).toMatchObject({ method: "POST", body: "typed" });
    // A redirect to a path of the machine's server stays under the port's own path.
    const moved = await as("sawyer", `${path}/go`, { redirect: "manual" });
    expect(moved.status).toBe(302);
    expect(moved.headers.get("location")).toBe(`${path}/there`);

    expect((await as("sawyer", `/api/v1/threads/${threadId}/ports/9/`)).status).toBe(502);
    expect((await as("mallory", `${path}/`)).status).toBe(404);
    expect((await as("", `${path}/`)).status).toBe(401);

    // The agent puts the port on the thread's list, and the list says whether it answers.
    const tracked = await callTool(bb, threadId, "machines", { action: "preview", port });
    expect(tracked.call.output).toContain(`Put port ${port} of ${sandbox}`);
    await bb.api("sawyer", "POST", `/api/v1/resources/${threadId}/refresh`, {});
    const preview = (await listed()).find((one) => one.kind === "preview");
    expect(preview).toMatchObject({
      data: { machine: sandbox, port },
      state: { answers: true, status: 200, url: `${path}/` },
    });
  }, 60_000);

  it("lists a directory, finds files by name without what git ignores, and reads text only", async () => {
    const dir = await op<{
      path: string;
      truncated: boolean;
      entries: { name: string; kind: string; size: number }[];
    }>("listDir", { path: "proj" });
    expect(dir.path).toBe(join(home, "proj"));
    expect(dir.truncated).toBe(false);
    expect(dir.entries.map((one) => one.name).slice(0, 2)).toEqual([".git", "src"]);
    expect(dir.entries.find((one) => one.name === "a.txt")).toMatchObject({
      kind: "file",
      size: 8,
    });
    expect((await op<{ entry: unknown }>("stat", { path: "proj/src" })).entry).toMatchObject({
      kind: "directory",
    });
    expect((await op<{ entry: unknown }>("stat", { path: "proj/nope" })).entry).toBeNull();

    const found = await op<{ entries: { path: string; kind: string }[] }>("search", {
      query: "APP",
      path: "proj",
    });
    expect(found.entries).toEqual([{ path: "src/app.ts", kind: "file" }]);
    const all = await op<{ entries: { path: string; kind: string }[] }>("search", {
      query: "",
      path: "proj",
    });
    const names = all.entries.map((one) => one.path);
    expect(names).toEqual(expect.arrayContaining(["a.txt", "src/new.ts", ".gitignore", "src"]));
    expect(names).not.toContain("ignored.log");
    expect(all.entries.find((one) => one.path === "src")).toMatchObject({ kind: "directory" });
    const cut = await op<{ entries: unknown[]; truncated: boolean }>("search", {
      query: "",
      path: "proj",
      limit: 2,
    });
    expect(cut).toMatchObject({ truncated: true, entries: { length: 2 } });

    expect(await op("readFile", { path: "proj/a.txt" })).toEqual({ text: "one\ntwo\n", size: 8 });
    expect(await op("readFile", { path: "proj/bin.dat" })).toEqual({
      text: null,
      size: 3,
      binary: true,
    });
    expect(await op("readFile", { path: "proj/nope" })).toEqual({ text: null });
  }, 60_000);

  it("says what a repository changed, as a summary, as patches, and as whole files", async () => {
    const repository = await bb.api<Resource>("sawyer", "POST", `/api/v1/resources/${threadId}`, {
      kind: "repository",
      title: "proj",
      key: `${sandbox}:${join(home, "proj")}`,
      data: { machine: sandbox, path: join(home, "proj") },
    });
    const git = `/api/v1/git/${threadId}/${repository.id}`;
    const status = await bb.api<{ state: GitState; files: GitFile[]; path: string }>(
      "sawyer",
      "GET",
      `${git}/status`,
    );
    expect(status.state).toMatchObject({ branch: "main", dirty: true, changed: 2, missing: false });
    expect(status.files).toEqual([
      { path: "a.txt", status: "modified", letter: "M", added: 1, removed: 0 },
      { path: "src/new.ts", status: "added", letter: "A", added: 1, removed: 0 },
    ]);

    type Patch = { patch: string; truncated: boolean };
    const head = await bb.api<Patch>("sawyer", "GET", `${git}/diff?against=head`);
    expect(head.truncated).toBe(false);
    expect(head.patch).toContain("diff --git a/a.txt b/a.txt");
    expect(head.patch).toContain("+two");
    expect(head.patch).toContain("+++ b/src/new.ts");
    const one = await bb.api<Patch>("sawyer", "GET", `${git}/diff?path=src/new.ts`);
    expect(one.patch).toContain("+new");
    expect(one.patch).not.toContain("a.txt");
    expect((await bb.api<Patch>("sawyer", "GET", `${git}/diff?against=staged`)).patch).toBe("");

    // Without naming the resource: the thread's only repository.
    const at = (rev: string, path = "a.txt") =>
      bb.api<{ text: string | null; exists: boolean; binary: boolean }>(
        "sawyer",
        "POST",
        "/api/v1/ops/git.fileAt",
        { threadId, path, rev },
      );
    expect(await at("head")).toMatchObject({ text: "one\n", exists: true, binary: false });
    expect(await at("worktree")).toMatchObject({ text: "one\ntwo\n" });
    expect(await at("head", "src/new.ts")).toMatchObject({ text: null, exists: false });
    expect(await at("head", "bin.dat")).toMatchObject({ text: null, exists: true, binary: true });
  }, 60_000);

  it("stops a sandbox its thread left idle, and starts it again with its files at the next use", async () => {
    const minutes = (n: number) => Date.now() + n * 60_000;
    expect(await op("sweep", { now: minutes(5) })).toEqual({ stopped: [], deleted: [] });
    expect(running()).toBe(true);
    expect(await op("sweep", { now: minutes(16) })).toEqual({ stopped: [sandbox], deleted: [] });
    expect(running()).toBe(false);
    // Keeping the thread's list fresh does not start it again.
    await bb.api("sawyer", "POST", `/api/v1/resources/${threadId}/refresh`, {});
    expect(running()).toBe(false);
    expect((await listed()).find((one) => one.kind === "machine")!.state).toMatchObject({
      power: "stopped",
      by: "idle",
    });
    const again = await callTool(bb, threadId, "bash", { command: "cat proj/a.txt" });
    expect(again.call.output).toContain("two");
    expect(running()).toBe(true);
  }, 60_000);

  it("leaves a stopped sandbox stopped when a page looks at its repository, and counts no such look as use", async () => {
    const minutes = (n: number) => Date.now() + n * 60_000;
    const repository = (await listed()).find((one) => one.kind === "repository")!;
    // What a page that follows the repository asks every few seconds, and what a person asks.
    const look = (input: object) =>
      as("sawyer", "/api/v1/ops/git.status", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ threadId, resourceId: repository.id, ...input }),
      });
    const used = async () => (await listed()).find((one) => one.kind === "machine")!.state;

    // Running: the page's look is answered.
    expect(running()).toBe(true);
    const seen = await look({ wake: false });
    expect(seen.status, await seen.clone().text()).toBe(200);
    expect(((await seen.json()) as { state: GitState }).state).toMatchObject({
      branch: "main",
      missing: false,
    });

    // Stopped as idle: the page's look fails and starts nothing, however often it is made.
    expect(await op("sweep", { now: minutes(16) })).toEqual({ stopped: [sandbox], deleted: [] });
    expect(running()).toBe(false);
    for (let again = 0; again < 3; again++) {
      const refused = await look({ wake: false });
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(await refused.text()).toContain("stopped");
    }
    expect(running()).toBe(false);
    expect(await used()).toMatchObject({ power: "stopped", by: "idle" });

    // Asked for by someone (the client's own refresh, an agent): it is started to be looked at.
    const asked = await look({});
    expect(asked.status, await asked.clone().text()).toBe(200);
    expect(running()).toBe(true);
  }, 60_000);

  it("stops a settled thread's sandbox, keeps it while it is used, and deletes it days after", async () => {
    const days = (n: number) => Date.now() + n * 24 * 60 * 60_000;
    const machine = async () => (await listed()).find((one) => one.kind === "machine")!;
    expect(await op("settleThread")).toEqual({ stopped: [sandbox] });
    expect(running()).toBe(false);
    expect((await machine()).state).toMatchObject({
      power: "stopped",
      by: "settle",
      lost: [{ path: join(home, "proj"), uncommitted: 2, unpushed: null }],
    });
    expect(await op("sweep", { now: days(6) })).toEqual({ stopped: [], deleted: [] });

    // Used since: it is started, and is no longer waiting to be deleted.
    expect((await callTool(bb, threadId, "bash", { command: "ls proj" })).call.output).toContain(
      "a.txt",
    );
    expect((await machine()).state).toMatchObject({ power: "running" });
    expect(await op("sweep", { now: days(8) })).toEqual({ stopped: [sandbox], deleted: [] });
    expect(existsSync(home)).toBe(true);

    await callTool(bb, threadId, "bash", { command: "true" });
    expect(await op("settleThread")).toEqual({ stopped: [sandbox] });
    expect(await op("sweep", { now: days(8) })).toEqual({ stopped: [], deleted: [sandbox] });
    expect(existsSync(home)).toBe(false);
    expect((await machine()).state).toMatchObject({
      power: "deleted",
      lost: [{ path: join(home, "proj"), uncommitted: 2 }],
    });
  }, 90_000);
});
