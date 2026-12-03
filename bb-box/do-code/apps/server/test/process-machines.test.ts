import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Machine } from "@do-code/builtin-plugins/machines/contract.ts";
import { type Bb, callTool, deployment, newThread } from "@do-code/builtin-plugins/test/helpers.ts";
import type { Resource } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";

const daemonDir = fileURLToPath(new URL("../../daemon", import.meta.url));

/**
 * The whole way to a sandbox with the daemon in it, with nothing faked: the app makes a
 * machine through the `process` connector, the real daemon is started as a child process,
 * dials this server over a real WebSocket, enrolls with its token, and the agent's tools run
 * over that link.
 */
describe("a sandbox whose daemon dials in", () => {
  let bb: Bb;
  let server: Server;
  let root: string;
  const sockets = new WebSocketServer({ noServer: true });
  let address: string;

  beforeAll(async () => {
    // The daemon as people get it: one built file.
    execFileSync(process.execPath, ["build.mjs"], { cwd: daemonDir, stdio: "ignore" });
    root = mkdtempSync(join(tmpdir(), "docode-sandboxes-"));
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
        if (admitted === undefined) {
          socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
          return socket.destroy();
        }
        sockets.handleUpgrade(incoming, socket, head, (accepted) => {
          void bb.connectComputer(admitted.computerId, accepted as never, admitted.request);
        });
      })();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    bb = await deployment({
      DOCODE_SANDBOX: "process",
      DOCODE_BASE_URL: address,
      DOCODE_PROCESS_MACHINES: root,
      DOCODE_DAEMON_PATH: join(daemonDir, "dist", "daemon.cjs"),
      DOCODE_THREAD_MACHINES: "2",
    });
  }, 120_000);

  afterAll(async () => {
    // The deployment ends its sandboxes' daemons as it closes, whatever a failed test left
    // running. Their sockets go with them, and the server they dialled can then close.
    await bb?.close();
    for (const socket of sockets.clients) socket.terminate();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  /** The sandboxes there are, as the directories the connector made. */
  const homes = () =>
    readdirSync(root)
      .map((name) => join(root, name))
      .filter((path) => statSync(path).isDirectory());
  const running = (home: string): boolean => {
    try {
      process.kill(Number(readFileSync(`${home}.pid`, "utf8")), 0);
      return true;
    } catch {
      return false;
    }
  };
  const owned = async (threadId: string) =>
    (
      await bb.api<{ resources: Resource[] }>("sawyer", "GET", `/api/v1/resources/${threadId}`)
    ).resources.filter((one) => one.kind === "machine");

  let first: string;
  let sandbox: string;

  it("starts a thread a sandbox of its own at its first command, and runs the command over the link", async () => {
    first = (await newThread(bb)).id;
    const said = vi.spyOn(console, "log").mockImplementation(() => {});
    const ran = await callTool(bb, first, "bash", { command: "echo hi > f.txt && cat f.txt" });
    const lines = said.mock.calls.map((call) => String(call[0]));
    said.mockRestore();
    expect(ran.call.status).toBe("done");
    expect(ran.call.output).toContain("hi");
    // The start left one line in the log saying how long each of its steps took, and the
    // thread one about its own part.
    const line = lines.find((one) => one.startsWith("[machines] sandbox start "));
    const start = JSON.parse(line!.slice("[machines] sandbox start ".length));
    expect(start).toMatchObject({ how: "create", connector: "process", ok: true });
    expect(Object.keys(start.ms)).toEqual(["prepare", "record", "token", "save", "dial"]);
    expect(start.total).toBeGreaterThanOrEqual(start.ms.dial);
    expect(lines.filter((one) => one.startsWith("[machines] sandbox for a thread "))).toHaveLength(
      1,
    );

    // The file is in the sandbox's own directory, where only its daemon could have put it.
    expect(homes()).toHaveLength(1);
    expect(readFileSync(join(homes()[0]!, "f.txt"), "utf8")).toBe("hi\n");
    // The daemon enrolled: it holds a token of its own, and the one it was started with is spent.
    const kept = JSON.parse(readFileSync(join(homes()[0]!, ".do-code", "daemon.json"), "utf8"));
    expect(kept.token).toMatch(/^docodec_/);

    const [machine] = await owned(first);
    expect(machine).toMatchObject({ ownership: "owned", kind: "machine" });
    sandbox = machine!.title;
    const listed = await callTool(bb, first, "machines", { action: "list" });
    expect(listed.call.output).toContain(`- ${sandbox} (Sandbox on this server)`);
    expect(listed.call.output).toContain("Up. This thread's own.");
    // It is the thread's and not the workspace's: nobody finds it among the workspace's machines.
    const { machines } = await bb.api<{ machines: Machine[] }>("sawyer", "GET", "/api/v1/machines");
    expect(machines).toEqual([]);
  }, 60_000);

  it("keeps a thread's sandbox from every other thread", async () => {
    const second = (await newThread(bb)).id;
    const tried = await callTool(bb, second, "bash", { command: "cat f.txt", machine: sandbox });
    expect(tried.call.status).toBe("error");
    expect(tried.call.output).toContain(`There is no machine called "${sandbox}"`);
    const used = await callTool(bb, second, "machines", { action: "use", name: sandbox });
    expect(used.call.output).toContain("that this thread may use");
    expect(homes()).toHaveLength(1);
  }, 60_000);

  it("stops a sandbox that is released and starts it again, with its files, at the next call", async () => {
    const home = homes()[0]!;
    const before = JSON.parse(readFileSync(join(home, ".do-code", "daemon.json"), "utf8")).token;
    const released = await callTool(bb, first, "machines", { action: "release", name: sandbox });
    expect(released.call.output).toContain(`Stopped ${sandbox}`);
    expect(running(home)).toBe(false);

    const said = vi.spyOn(console, "log").mockImplementation(() => {});
    const again = await callTool(bb, first, "bash", { command: "cat f.txt" });
    const lines = said.mock.calls.map((call) => String(call[0]));
    said.mockRestore();
    expect(again.call.status).toBe("done");
    expect(again.call.output).toContain("hi");
    expect(running(home)).toBe(true);
    // Waking it is a start as well, and is timed as one.
    const line = lines.find((one) => one.startsWith("[machines] sandbox start "));
    const woke = JSON.parse(line!.slice("[machines] sandbox start ".length));
    expect(woke).toMatchObject({ how: "wake", connector: "process", ok: true });
    expect(Object.keys(woke.ms)).toEqual(["online", "status", "token", "start", "dial"]);
    // The daemon that came back enrolled afresh: the token from before admits nobody.
    const after = JSON.parse(readFileSync(join(home, ".do-code", "daemon.json"), "utf8")).token;
    expect(after).not.toBe(before);
    const stale = await bb.admitDaemon(
      new Request("http://docode.test/api/computers/connect", {
        headers: { authorization: `Bearer ${before}` },
      }),
    );
    expect(stale).toBeUndefined();
  }, 60_000);

  it("refuses a token it did not make, and the daemon started with one exits with an error", async () => {
    const refused = await bb.request(null, "POST", "/api/computers/enroll", {
      token: "docodee_made-up",
      platform: "linux",
      home: "/",
    });
    expect(refused.status).toBe(403);
    const home = mkdtempSync(join(tmpdir(), "docode-refused-"));
    // Not spawnSync: the server it dials is this process, which has to be free to answer.
    const daemon = spawn(
      process.execPath,
      [join(daemonDir, "dist", "daemon.cjs"), "--enroll", "docodee_made-up", address],
      { env: { PATH: process.env.PATH ?? "", HOME: home }, stdio: ["ignore", "pipe", "inherit"] },
    );
    let stdout = "";
    daemon.stdout.on("data", (chunk) => (stdout += String(chunk)));
    const ended = { status: await new Promise<number | null>((done) => daemon.on("exit", done)) };
    expect(ended.status).toBe(1);
    expect(stdout).toContain("That token is not valid");
    expect(existsSync(join(home, ".do-code", "daemon.json"))).toBe(false);
  }, 60_000);

  it("lets the agent add a second sandbox, and says so when a thread has as many as it may", async () => {
    const added = await callTool(bb, first, "machines", { action: "add", name: "scratch" });
    expect(added.call.output).toContain("Started scratch, a sandbox of this thread's own");
    expect(homes()).toHaveLength(2);
    expect(await owned(first)).toHaveLength(2);

    const refused = await callTool(bb, first, "machines", { action: "add" });
    expect(refused.call.output).toContain("2 is the most a thread may have");
    expect(homes()).toHaveLength(2);

    const removed = await callTool(bb, first, "machines", { action: "remove", name: "scratch" });
    expect(removed.call.output).toContain("Deleted scratch");
    expect(homes()).toHaveLength(1);
    expect(await owned(first)).toHaveLength(1);
  }, 60_000);

  it("stops the daemon and removes the directory when the thread is archived and cleaned up", async () => {
    const home = homes()[0]!;
    const cleaned = await bb.request("sawyer", "POST", `/api/v1/resources/${first}/cleanup`);
    expect(cleaned.status).toBe(200);
    expect(existsSync(home)).toBe(false);
    expect(running(home)).toBe(false);
    expect(await owned(first)).toEqual([]);
  }, 60_000);
});
