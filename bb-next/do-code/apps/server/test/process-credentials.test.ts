import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Bb, callTool, deployment, newThread } from "@do-code/builtin-plugins/test/helpers.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";

const daemonDir = fileURLToPath(new URL("../../daemon", import.meta.url));

const TOKEN = "deploy-token-7Hq2Lm9Xc4";
const NPMRC = "//registry.npmjs.org/:_authToken=linked-file-token-3Kd8\n";

/**
 * Stored credentials on a sandbox as it is in production: a machine the app started, with the
 * real daemon in it dialling a real socket, so that the environment and the files travel over
 * the link and a command is one of the daemon's own jobs.
 */
describe("stored credentials on a sandbox whose daemon dials in", () => {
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
        const response = await bb.fetch(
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
      DOCODE_CREDENTIALS_FRESH_MS: "0",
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

  it("gives a command its environment and its files over the link, and masks what it prints", async () => {
    const put = (body: object) => bb.api("sawyer", "PUT", "/api/v1/credentials", body);
    await put({
      scope: "personal",
      kind: "env",
      name: "DEPLOY_TOKEN",
      value: TOKEN,
      inject: "always",
    });
    await put({
      scope: "personal",
      kind: "file",
      path: "~/.config/npm/npmrc",
      content: NPMRC,
      inject: "always",
    });

    const thread = await newThread(bb);
    const ran = await callTool(bb, thread.id, "bash", {
      command: 'printf %s "$DEPLOY_TOKEN" | wc -c; echo "token=$DEPLOY_TOKEN"; pwd',
    });
    expect(ran.call.status).toBe("done");
    const lines = String(ran.call.output).trim().split("\n");
    expect(lines[0]!.trim()).toBe(String(TOKEN.length));
    expect(lines[1]).toBe("token=‹DEPLOY_TOKEN›");
    expect(JSON.stringify(ran.state)).not.toContain(TOKEN);

    // The file is in the sandbox's home, which is the one directory the connector made.
    const [home] = readdirSync(root)
      .map((name) => join(root, name))
      .filter((path) => statSync(path).isDirectory());
    const file = join(home!, ".config", "npm", "npmrc");
    expect(readFileSync(file, "utf8")).toBe(NPMRC);
    expect(statSync(file).mode & 0o777).toBe(0o600);

    // In a thread of a team, on a sandbox that is the thread's own, the team's items are
    // there, and a person's own item of the same name takes the team's place.
    const team = await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", {
      name: "Team",
    });
    await put({
      scope: "workspace",
      workspaceId: team.id,
      kind: "env",
      name: "DEPLOY_TOKEN",
      value: "the-teams-own-deploy-token",
      inject: "always",
    });
    await put({
      scope: "workspace",
      workspaceId: team.id,
      kind: "env",
      name: "TEAM_ONLY",
      value: "team-only-value",
      inject: "always",
    });
    const inTeam = await newThread(bb, "sawyer", { workspaceId: team.id });
    const both = await callTool(bb, inTeam.id, "bash", {
      command: 'printf %s "$DEPLOY_TOKEN" | wc -c; printf %s "$TEAM_ONLY" | wc -c',
    });
    expect(String(both.call.output).trim().split(/\s+/)).toEqual([
      String(TOKEN.length),
      String("team-only-value".length),
    ]);

    // A command left running is a job of the daemon's, and has the environment too.
    const left = await callTool(bb, thread.id, "bash", {
      command: 'echo "bg=$DEPLOY_TOKEN"; sleep 1',
      run_in_background: true,
    });
    expect(left.call.output).toContain("bg=‹DEPLOY_TOKEN›");
    expect(JSON.stringify(left.state)).not.toContain(TOKEN);
  }, 60_000);
});
