import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { machines } from "@do-code/builtin-plugins/machines/contract.ts";
import { type Bb, deployment } from "@do-code/builtin-plugins/test/helpers.ts";
import { definePlugin, type PluginDefinition, type ServerApi } from "@do-code/plugin";
import { defineTool, Type } from "@do-code/plugin/agent";
import { WebSocketServer } from "ws";

const daemonDir = fileURLToPath(new URL("../../daemon", import.meta.url));

/** Calls one of the machines operations that only the server reaches, as a plugin would. */
export const reach = definePlugin({
  manifest: { id: "machines-under-test" },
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

export type SandboxServer = {
  bb: Bb;
  /** The port the server listens on, on 127.0.0.1. */
  port: number;
  /** Where the `process` connector keeps its sandboxes. */
  root: string;
  /** The sandboxes there are, as the directories the connector made. */
  homes(): string[];
  /** Whether the daemon of the sandbox in `home` is a live process. */
  running(home: string): boolean;
  close(): Promise<void>;
};

/**
 * A deployment whose sandboxes are real daemons in directories of this computer, behind a real
 * HTTP server they dial: requests go to the deployment whatever their host, a daemon's upgrade
 * to its link, and an upgrade on a preview's host to the machine's port, as the Node entry does.
 */
export async function sandboxServer(
  env: Record<string, string> = {},
  plugins: readonly PluginDefinition[] = [reach],
): Promise<SandboxServer> {
  execFileSync(process.execPath, ["build.mjs"], { cwd: daemonDir, stdio: "ignore" });
  const root = mkdtempSync(join(tmpdir(), "docode-sandboxes-"));
  let bb!: Bb;
  const server: Server = createServer((incoming, outgoing) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk as Buffer);
      // Who is asking, as the platform would say it: a test names its member in a header.
      const response = await bb.handle(
        new Request(`http://${incoming.headers.host}${incoming.url}`, {
          method: incoming.method,
          headers: incoming.headers as Record<string, string>,
          ...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) }),
        }),
      );
      const headers: Record<string, string | string[]> = Object.fromEntries(response.headers);
      if (response.headers.getSetCookie().length > 0) {
        headers["set-cookie"] = response.headers.getSetCookie();
      }
      outgoing.writeHead(response.status, headers);
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    })().catch(() => outgoing.writeHead(500).end());
  });
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (incoming, socket, head) => {
    void (async () => {
      const request = new Request(`http://${incoming.headers.host}${incoming.url}`, {
        headers: incoming.headers as Record<string, string>,
      });
      const preview = await bb.previewSocket(request);
      if (preview instanceof Response) {
        socket.write(`HTTP/1.1 ${preview.status} Refused\r\nConnection: close\r\n\r\n`);
        return socket.destroy();
      }
      if (preview !== undefined) {
        new WebSocketServer({
          noServer: true,
          handleProtocols: () => (preview.protocol === "" ? false : preview.protocol),
        }).handleUpgrade(incoming, socket, head, (accepted) => preview.attach(accepted));
        return;
      }
      const admitted = await bb.admitDaemon(request);
      if (admitted === undefined) return socket.destroy();
      sockets.handleUpgrade(incoming, socket, head, (accepted) => {
        void bb.connectComputer(admitted.computerId, accepted as never, admitted.request);
      });
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  bb = await deployment(
    {
      DOCODE_SANDBOX: "process",
      DOCODE_BASE_URL: `http://127.0.0.1:${port}`,
      DOCODE_PROCESS_MACHINES: root,
      DOCODE_DAEMON_PATH: join(daemonDir, "dist", "daemon.cjs"),
      ...env,
    },
    plugins,
  );
  return {
    bb,
    port,
    root,
    homes: () =>
      readdirSync(root)
        .map((name) => join(root, name))
        .filter((path) => statSync(path).isDirectory()),
    running: (home) => {
      try {
        process.kill(Number(readFileSync(`${home}.pid`, "utf8")), 0);
        return true;
      } catch {
        return false;
      }
    },
    async close() {
      // The deployment ends its sandboxes' daemons as it closes, whatever a failed test left
      // running. Their sockets go with them, and the server they dialled can then close.
      await bb?.close();
      for (const socket of sockets.clients) socket.terminate();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
