import { spawn, spawnSync } from "node:child_process";
import type { Pty, PtyOptions } from "./terminals.ts";

/**
 * A real tty without a native module, so that the daemon stays one file. Python's `pty` forks
 * the shell on a new tty and this relays: standard input to the tty, the tty to standard
 * output, and window sizes arriving on descriptor 3 as "cols rows" lines to the tty's own
 * size, which the kernel tells the foreground program about. It ends as the shell ended.
 */
const HELPER = `
import os, pty, sys, signal, struct, fcntl, termios, select, time
cols, rows = int(sys.argv[1]), int(sys.argv[2])
argv = sys.argv[3:]
def size(fd, c, r):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
pid, master = pty.fork()
if pid == 0:
    try:
        size(0, cols, rows)
    except Exception:
        pass
    os.execvp(argv[0], argv)
def end(*_):
    for sig, wait in ((signal.SIGHUP, 0.5), (signal.SIGKILL, 2)):
        try:
            os.killpg(pid, sig)
        except Exception:
            pass
        until = time.time() + wait
        while time.time() < until:
            try:
                if os.waitpid(pid, os.WNOHANG)[0] != 0:
                    os._exit(129)
            except Exception:
                os._exit(129)
            time.sleep(0.02)
    os._exit(129)
signal.signal(signal.SIGTERM, end)
signal.signal(signal.SIGHUP, end)
watch = [0, master, 3]
pending = b""
while True:
    try:
        ready = select.select(watch, [], [])[0]
    except InterruptedError:
        continue
    if master in ready:
        try:
            data = os.read(master, 65536)
        except OSError:
            data = b""
        if not data:
            break
        os.write(1, data)
    # A size before what is typed: the daemon sends a resize ahead of the keys that follow
    # it, and a program they start (\`stty size\`, a full-screen one) has to find the new size.
    if 3 in ready:
        data = os.read(3, 4096)
        if not data:
            watch.remove(3)
        pending += data
        while b"\\n" in pending:
            line, pending = pending.split(b"\\n", 1)
            try:
                c, r = line.split()
                size(master, int(c), int(r))
            except Exception:
                pass
    if 0 in ready:
        data = os.read(0, 65536)
        if not data:
            end()
        while data:
            data = data[os.write(master, data):]
status = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
if status < 0:
    signal.signal(-status, signal.SIG_DFL)
    os.kill(os.getpid(), -status)
    time.sleep(1)
sys.exit(status)
`;

export type PtyBacking = "python" | "script" | "none";

let found: PtyBacking | undefined;
/**
 * What a terminal can be built on here. `python`: full, with resizing. `script`: a tty whose
 * size is set once, when it opens, and cannot be changed after. `none`: Windows, or neither.
 */
export function ptyBacking(): PtyBacking {
  if (found !== undefined) return found;
  if (process.platform === "win32") return (found = "none");
  const has = (command: string, args: string[]) =>
    spawnSync(command, args, { stdio: "ignore", timeout: 10_000 }).status === 0;
  if (
    has("python3", [
      "-c",
      "import pty, termios, fcntl, select; import os; os.waitstatus_to_exitcode",
    ])
  ) {
    return (found = "python");
  }
  return (found = has("sh", ["-c", "command -v script"]) ? "script" : "none");
}

const quote = (word: string) => `'${word.replace(/'/g, `'\\''`)}'`;

/** Start a shell on a tty of its own. */
export function nodePty(options: PtyOptions & { home: string }): Pty {
  const backing = ptyBacking();
  if (backing === "none")
    throw new Error("This computer cannot open a terminal.");
  const shell = options.shell ?? process.env.SHELL ?? "bash";
  const size = [String(options.cols), String(options.rows)];
  const [command, args] =
    backing === "python"
      ? ["python3", ["-c", HELPER, ...size, shell]]
      : ((() => {
          const inner = `stty cols ${size[0]} rows ${size[1]} 2>/dev/null; exec ${quote(shell)}`;
          return process.platform === "darwin"
            ? ["script", ["-q", "/dev/null", "sh", "-c", inner]]
            : ["script", ["-qfc", inner, "/dev/null"]];
        })() as [string, string[]]);
  const child = spawn(command as string, args as string[], {
    cwd: options.cwd ?? options.home,
    env: {
      ...process.env,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      ...options.env,
    },
    stdio: ["pipe", "pipe", "ignore", "pipe"],
  });
  const control = child.stdio[3] as import("node:stream").Writable | null;
  for (const stream of [child.stdin, control]) stream?.on("error", () => {});
  let ended = false;
  return {
    write(bytes) {
      if (!ended) child.stdin!.write(bytes);
    },
    resize(cols, rows) {
      if (!ended && backing === "python") control?.write(`${cols} ${rows}\n`);
    },
    kill() {
      if (!ended) child.kill("SIGHUP");
    },
    onData(listener) {
      child.stdout!.on("data", (chunk: Buffer) =>
        listener(new Uint8Array(chunk)),
      );
    },
    onExit(listener) {
      const done = (code: number | null, signal: string | null) => {
        if (ended) return;
        ended = true;
        listener({ code, signal });
      };
      // `close` and not `exit`: what it printed last has been read by then.
      child.on("close", done);
      child.on("error", () => done(127, null));
    },
  };
}
