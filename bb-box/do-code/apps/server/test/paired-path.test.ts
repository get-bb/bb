import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Machine } from "@do-code/builtin-plugins/machines/contract.ts";
import { callTool, newThread } from "@do-code/builtin-plugins/test/helpers.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type SandboxServer, sandboxServer } from "./sandbox-server.ts";

const DAEMON = fileURLToPath(new URL("../../daemon/dist/daemon.cjs", import.meta.url));
/** What a service manager starts a program with: the system's directories and no more. */
const BARE_PATH = "/usr/bin:/bin";

/**
 * A person's own computer, with nothing faked but their shell: the built daemon is started
 * the way a service starts it, with a bare PATH, pairs with a real server over HTTP and dials
 * it over a real WebSocket, and the agent's `bash` runs over that link. The shell is a
 * script that does what a profile does (it adds a directory to the PATH) and then is `sh`.
 */
describe.skipIf(process.platform === "win32")(
  "a paired computer whose daemon was started with a bare PATH",
  () => {
    let at: SandboxServer;
    const daemons: ChildProcess[] = [];

    /** A home with a program in a directory of its own, and a shell that may know of it. */
    const computer = (profile: (tools: string) => string) => {
      const home = mkdtempSync(join(tmpdir(), "docode-owner-home-"));
      const tools = join(home, "tools", "bin");
      mkdirSync(tools, { recursive: true });
      writeFileSync(join(tools, "owners-tool"), "#!/bin/sh\necho found the owner\\'s program\n");
      chmodSync(join(tools, "owners-tool"), 0o755);
      const shell = join(home, "shell");
      writeFileSync(shell, `#!/bin/sh\n${profile(tools)}\n`);
      chmodSync(shell, 0o755);
      return { home, tools, shell };
    };

    /** Start the daemon in `home`, confirm its code as a person would, and wait for it to connect. */
    const pair = async (name: string, made: { home: string; shell: string }): Promise<void> => {
      const child = spawn(
        process.execPath,
        [DAEMON, `http://127.0.0.1:${at.port}`, "--name", name],
        {
          env: {
            HOME: made.home,
            PATH: BARE_PATH,
            SHELL: made.shell,
            DOCODE_DAEMON_POLL_MS: "200",
          },
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
        },
      );
      daemons.push(child);
      let printed = "";
      child.stdout!.on("data", (chunk) => (printed += String(chunk)));
      child.stderr!.on("data", (chunk) => (printed += String(chunk)));
      await expect
        .poll(() => /\/pair\?code=[A-Z0-9-]+/.test(printed), { timeout: 20_000 })
        .toBe(true);
      const code = /\/pair\?code=([A-Z0-9-]+)/.exec(printed)![1]!;
      await at.bb.api<Machine>("sawyer", "POST", `/api/v1/machines/pairing/${code}`, {});
      await expect.poll(() => /Connected|connected/.test(printed), { timeout: 20_000 }).toBe(true);
    };

    beforeAll(async () => {
      at = await sandboxServer();
    }, 60_000);
    afterAll(async () => {
      for (const child of daemons) {
        try {
          if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
      await at?.close();
    });

    it("runs the agent's commands with the PATH of its owner's login shell", async () => {
      const made = computer(
        (tools) =>
          `echo "Last login: today"\nPATH="${tools}:$PATH"\nexport PATH\nexec /bin/sh -c "$2"`,
      );
      await pair("attic", made);
      const thread = await newThread(at.bb);
      const ran = await callTool(at.bb, thread.id, "bash", {
        command: 'owners-tool && echo "PATH=$PATH"',
        machine: "attic",
      });
      expect(ran.call.status).toBe("done");
      expect(ran.call.output).toContain("found the owner's program");
      // The shell's directories first, and nothing the daemon was started with lost.
      expect(ran.call.output).toContain(`PATH=${made.tools}:${BARE_PATH}`);
    }, 60_000);

    it("carries on with the PATH it was started with when the shell says nothing", async () => {
      const made = computer(() => "exit 3");
      await pair("cellar", made);
      const thread = await newThread(at.bb);
      const ran = await callTool(at.bb, thread.id, "bash", {
        command: 'command -v owners-tool || echo "not found"; echo "PATH=$PATH"',
        machine: "cellar",
      });
      expect(ran.call.status).toBe("done");
      expect(ran.call.output).toContain("not found");
      expect(ran.call.output).toContain(`PATH=${BARE_PATH}`);
    }, 60_000);

    it("leaves a machine the app made the PATH it was started with", async () => {
      // A sandbox's daemon is started with the server's PATH. Nobody's shell is asked about it.
      const thread = await newThread(at.bb);
      const ran = await callTool(at.bb, thread.id, "bash", { command: 'echo "PATH=$PATH"' });
      expect(ran.call.status).toBe("done");
      expect(ran.call.output).toContain(`PATH=${process.env.PATH}`);
    }, 60_000);
  },
);
