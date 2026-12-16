const CAFFEINATE_COMMAND = "/usr/bin/caffeinate";
const RESTART_DELAY_MS = 1_000;
const MAX_RESTART_DELAY_MS = 60_000;
const SETTLED_CHILD_MS = 10_000;
const WINDOWS_AWAKE_STATE = 0x80000001;

interface KeepAwakeCommand {
  command: string;
  args: string[];
}

export function keepAwakeCommand(
  platform: NodeJS.Platform,
  pid: number,
): KeepAwakeCommand | null {
  if (platform === "darwin") {
    return { command: CAFFEINATE_COMMAND, args: ["-i", "-w", String(pid)] };
  }
  if (platform === "win32") {
    return {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        [
          "$ErrorActionPreference = 'Stop'",
          "$power = Add-Type -Name KeepAwake -Namespace Bb -PassThru -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint flags);'",
          `if ($power::SetThreadExecutionState(${WINDOWS_AWAKE_STATE}) -eq 0) { exit 1 }`,
          `Wait-Process -Id ${pid}`,
        ].join("; "),
      ],
    };
  }
  return null;
}

interface KeepAwakeChild {
  kill(signal: NodeJS.Signals): boolean;
  once(event: "error" | "exit", listener: () => void): this;
}

export interface KeepAwakeHostDependencies {
  readonly pid: number;
  readonly platform: NodeJS.Platform;
  now?(): number;
  spawn(
    command: string,
    args: readonly string[],
    options: { readonly stdio: "ignore" },
  ): KeepAwakeChild;
}

interface Lease {
  dispose(): Promise<void>;
}
export function createAwakeController(
  signal: AbortSignal,
  deps: KeepAwakeHostDependencies,
) {
  let child: KeepAwakeChild | null = null;
  let desiredEnabled = false;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let restartDelayMs = RESTART_DELAY_MS;
  let workerLease: Lease | null = null;
  const command = keepAwakeCommand(deps.platform, deps.pid);
  const now = deps.now ?? Date.now;

  function clearRestart(): void {
    if (restartTimer === null) return;
    clearTimeout(restartTimer);
    restartTimer = null;
  }

  function stop(): void {
    const active = child;
    child = null;
    active?.kill("SIGTERM");
  }

  function releaseWorkerLease(): void {
    const lease = workerLease;
    workerLease = null;
    void lease?.dispose();
  }

  function scheduleRestart(): void {
    if (restartTimer !== null || !desiredEnabled || signal.aborted) {
      return;
    }
    const delayMs = restartDelayMs;
    restartDelayMs = Math.min(restartDelayMs * 2, MAX_RESTART_DELAY_MS);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      start();
    }, delayMs);
  }

  function start(): void {
    if (
      child !== null ||
      restartTimer !== null ||
      !desiredEnabled ||
      command === null ||
      signal.aborted
    ) {
      return;
    }
    let next: KeepAwakeChild;
    try {
      next = deps.spawn(command.command, command.args, { stdio: "ignore" });
    } catch {
      scheduleRestart();
      return;
    }
    child = next;
    const startedAt = now();
    const clear = (): void => {
      if (child !== next) return;
      child = null;
      if (now() - startedAt >= SETTLED_CHILD_MS) {
        restartDelayMs = RESTART_DELAY_MS;
      }
      scheduleRestart();
    };
    next.once("error", clear);
    next.once("exit", clear);
  }

  function disposeState(): void {
    desiredEnabled = false;
    clearRestart();
    stop();
    releaseWorkerLease();
  }

  function status(): { enabled: boolean; supported: boolean } {
    return { enabled: child !== null, supported: command !== null };
  }

  return {
    dispose: disposeState,
    inspect: () => ({ ...status(), requested: desiredEnabled }),
    setEnabled(input: { enabled: boolean }, call: { retainWorker(): Lease }) {
      if (command === null || !input.enabled) {
        desiredEnabled = false;
        restartDelayMs = RESTART_DELAY_MS;
        clearRestart();
        stop();
        releaseWorkerLease();
        return status();
      }
      workerLease ??= call.retainWorker();
      desiredEnabled = true;
      start();
      return status();
    },
  };
}
