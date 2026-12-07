import { spawn, spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { Socket } from "node:net";
import { homedir } from "node:os";
import {
  basename,
  delimiter,
  dirname,
  extname,
  isAbsolute,
  join,
} from "node:path";
import { fileURLToPath } from "node:url";
import { whichCommandSync } from "which-command";
import { prepareNodeNetworkCommand } from "./node-network.js";
import { resolveUserShell } from "./user-shell.js";

const NETWORK_KEYS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];
const SHELL_START = "__BB_SHELL_ENV_START__";
const SHELL_END = "__BB_SHELL_ENV_END__";
const PROBE_TIMEOUT_MS = 3000;
const INTERACTIVE_PROBE_LIMIT_MS = 30_000;
const PROBE_OUTPUT_MAX_CHARS = 1024 * 1024;

export interface HostCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

interface HostCommandOptions {
  cwd?: string | URL;
  env?: NodeJS.ProcessEnv;
}

function executable(file: string): boolean {
  try {
    accessSync(
      file,
      process.platform === "win32" ? constants.F_OK : constants.X_OK,
    );
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function envValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  if (process.platform !== "win32") return env[key];
  return env[
    Object.keys(env).find(
      (entry) => entry.toUpperCase() === key.toUpperCase(),
    ) ?? key
  ];
}

function mergePath(...paths: (string | undefined)[]): string {
  const seen = new Set<string>();
  return paths
    .flatMap((value) => (value ?? "").split(delimiter))
    .filter((entry) => {
      if (!entry) return false;
      const key =
        process.platform === "win32"
          ? entry.replace(/[\\/]+$/u, "").toLowerCase()
          : entry;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join(delimiter);
}

function onDiskName(file: string): string {
  if (process.platform !== "win32") return file;
  try {
    const name = basename(file).toLowerCase();
    const entry = readdirSync(dirname(file)).find(
      (candidate) => candidate.toLowerCase() === name,
    );
    return entry === undefined ? file : join(dirname(file), entry);
  } catch {
    return file;
  }
}

interface Probe {
  result: Promise<{ status: number | null; stdout: string }>;
  background(): void;
}

function startProbe(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Probe {
  let background = () => {};
  const result = new Promise<{ status: number | null; stdout: string }>(
    (resolve) => {
      let stdout = "";
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      let child: ReturnType<typeof spawn> | undefined;
      const kill = () => child?.kill("SIGKILL");
      const finish = (status: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        process.off("exit", kill);
        resolve({ status, stdout });
      };
      try {
        child = spawn(command, args, {
          cwd: homedir(),
          env,
          stdio: ["ignore", "pipe", "ignore"],
          detached: process.platform !== "win32",
          windowsHide: true,
        });
      } catch {
        finish(null);
        return;
      }
      process.once("exit", kill);
      timer = setTimeout(() => {
        kill();
        finish(null);
      }, timeoutMs);
      background = () => {
        timer?.unref();
        child?.unref();
        if (child?.stdout instanceof Socket) child.stdout.unref();
      };
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        if (stdout.length < PROBE_OUTPUT_MAX_CHARS) stdout += chunk;
      });
      child.once("error", () => finish(null));
      child.once("close", (code) => finish(code));
    },
  );
  return { result, background: () => background() };
}

function runProbe(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ status: number | null; stdout: string }> {
  return startProbe(command, args, env, PROBE_TIMEOUT_MS).result;
}

const SHELL_COMMAND = `printf '%s\\n' ${SHELL_START}; /usr/bin/env; printf '%s\\n' ${SHELL_END}`;

function parseShellEnvironment(result: {
  status: number | null;
  stdout: string;
}): NodeJS.ProcessEnv | null {
  if (result.status !== 0) return null;
  const start = result.stdout.indexOf(`${SHELL_START}\n`);
  const end = result.stdout.indexOf(`\n${SHELL_END}`, start);
  if (start < 0 || end < 0) return null;
  const values: NodeJS.ProcessEnv = {};
  for (const line of result.stdout
    .slice(start + SHELL_START.length + 1, end)
    .split("\n")) {
    const separator = line.indexOf("=");
    const key = line.slice(0, separator);
    if (key === "PATH" || NETWORK_KEYS.includes(key))
      values[key] = line.slice(separator + 1);
  }
  return values.PATH ? values : null;
}

async function readRegistryEnvironment(
  env: NodeJS.ProcessEnv,
): Promise<NodeJS.ProcessEnv | null> {
  const registry = join(
    envValue(env, "SystemRoot") ?? "C:\\Windows",
    "System32",
    "reg.exe",
  );
  const values: NodeJS.ProcessEnv = { ...env };
  const paths: string[] = [];
  for (const key of [
    "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
    "HKCU\\Environment",
  ]) {
    const result = await runProbe(registry, ["query", key], env);
    if (result.status !== 0) continue;
    for (const match of result.stdout.matchAll(
      /^ {4}(.+?) {4}REG_[A-Z_]+ {4}(.*)$/gmu,
    )) {
      const name = match[1]?.trim();
      if (!name) continue;
      const value = (match[2] ?? "").trim();
      if (name.toUpperCase() === "PATH") paths.push(value);
      else {
        const existing = Object.keys(values).find(
          (key) => key.toUpperCase() === name.toUpperCase(),
        );
        values[existing ?? name] = value;
      }
    }
  }
  const expand = (value: string): string => {
    for (let depth = 0; depth < 10; depth += 1) {
      const expanded = value.replace(
        /%([^%;\\/]+)%/gu,
        (reference, variable: string) =>
          envValue(values, variable) ?? reference,
      );
      if (expanded === value) break;
      value = expanded;
    }
    return value;
  };
  return paths.length === 0
    ? null
    : { PATH: mergePath(...paths.map(expand), envValue(env, "PATH")) };
}

export class HostToolchain {
  private shellEnv: NodeJS.ProcessEnv = {};
  private readonly inheritedPath: string | undefined;
  private readonly misses = new Set<string>();
  private nodePath: string;
  private refreshing: Promise<void> | null = null;
  private interactiveProbe: Probe | null = null;
  private refreshedAt = 0;

  constructor(
    private readonly baseEnv: NodeJS.ProcessEnv = process.env,
    private readonly runtimePath: string = process.execPath,
  ) {
    this.inheritedPath = envValue(baseEnv, "PATH");
    this.nodePath = runtimePath;
  }

  refresh(): Promise<void> {
    if (this.refreshing !== null) return this.refreshing;
    this.misses.clear();
    this.refreshedAt = Date.now();
    this.refreshing = this.readEnvironment().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private applyShellEnv(env: NodeJS.ProcessEnv): void {
    this.shellEnv = env;
    this.misses.clear();
  }

  private async readEnvironment(): Promise<void> {
    if (process.platform === "win32") {
      const env = await readRegistryEnvironment(this.baseEnv);
      if (env !== null) this.applyShellEnv(env);
      return;
    }
    const shell = await resolveUserShell(this.baseEnv);
    const probeEnv: NodeJS.ProcessEnv = { ...this.baseEnv };
    delete probeEnv.ARGV0;
    if (["sh", "dash"].includes(basename(shell))) {
      const env = parseShellEnvironment(
        await runProbe(shell, ["-lc", SHELL_COMMAND], probeEnv),
      );
      if (env !== null) this.applyShellEnv(env);
      return;
    }
    if (this.interactiveProbe === null) {
      const probe = startProbe(
        shell,
        ["-ilc", SHELL_COMMAND],
        probeEnv,
        INTERACTIVE_PROBE_LIMIT_MS,
      );
      this.interactiveProbe = probe;
      void probe.result.then((result) => {
        this.interactiveProbe = null;
        const env = parseShellEnvironment(result);
        if (env !== null) this.applyShellEnv(env);
      });
    }
    const probe = this.interactiveProbe;
    let timer: NodeJS.Timeout | undefined;
    const finished = await Promise.race([
      probe.result.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), PROBE_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    if (!finished) probe.background();
    if (this.shellEnv.PATH !== undefined) return;
    const env = parseShellEnvironment(
      await runProbe(shell, ["-lc", SHELL_COMMAND], probeEnv),
    );
    if (env !== null && this.shellEnv.PATH === undefined)
      this.applyShellEnv(env);
  }

  invalidateFailure(errorOrCode: unknown): void {
    const code =
      typeof errorOrCode === "object" &&
      errorOrCode !== null &&
      "code" in errorOrCode
        ? errorOrCode.code
        : errorOrCode;
    if (code === "ENOENT" || code === 127) void this.refresh();
  }

  private searchPath(env: NodeJS.ProcessEnv): string {
    const inherited = envValue(env, "PATH");
    const home =
      envValue(env, process.platform === "win32" ? "USERPROFILE" : "HOME") ??
      homedir();
    const fallbacks = [
      join(home, ".local", "bin"),
      join(home, ".local", "share", "mise", "shims"),
      join(home, ".asdf", "shims"),
      join(home, ".asdf", "bin"),
      join(home, ".volta", "bin"),
    ];
    if (process.platform === "darwin") fallbacks.push("/opt/homebrew/bin");
    if (process.platform !== "win32")
      fallbacks.push("/usr/local/bin", "/usr/bin", "/bin");
    const [first, second] =
      inherited === undefined || inherited === this.inheritedPath
        ? [this.shellEnv.PATH, inherited]
        : [inherited, this.shellEnv.PATH];
    return mergePath(
      first,
      second,
      executable(this.nodePath) &&
        /^node(?:\.exe)?$/iu.test(basename(this.nodePath))
        ? dirname(this.nodePath)
        : undefined,
      ...fallbacks,
    );
  }

  environment(env: NodeJS.ProcessEnv = this.baseEnv): NodeJS.ProcessEnv {
    const path = this.searchPath(env);
    const result: NodeJS.ProcessEnv = { ...env };
    if (process.platform === "win32") {
      for (const key of Object.keys(result))
        if (key !== "PATH" && key.toUpperCase() === "PATH") delete result[key];
    }
    if (path !== "") result.PATH = path;
    const callerKeys = new Set(
      Object.keys(env)
        .filter((key) => env[key] !== undefined)
        .map((key) => key.toUpperCase()),
    );
    for (const key of NETWORK_KEYS)
      if (
        !callerKeys.has(key.toUpperCase()) &&
        this.shellEnv[key] !== undefined
      )
        result[key] = this.shellEnv[key];
    return result;
  }

  private lookup(command: string, options: HostCommandOptions): string | null {
    const env = this.environment(options.env);
    const cwd =
      options.cwd instanceof URL
        ? fileURLToPath(options.cwd)
        : (options.cwd ?? process.cwd());
    if (command === "bb") {
      for (const candidate of [
        env.BB_CLI_LAUNCHER,
        env.BB_CLI,
        env.BB_CLI_DIR ? join(env.BB_CLI_DIR, "bb") : undefined,
      ]) {
        if (
          candidate?.trim() &&
          isAbsolute(candidate.trim()) &&
          executable(candidate.trim())
        )
          return candidate.trim();
      }
    }
    const extension = extname(command);
    const pathExt = envValue(env, "PATHEXT");
    const path = envValue(env, "PATH") ?? "";
    const lookupOptions = {
      cwd,
      path,
      pathExt: extension
        ? `${extension};${pathExt ?? ".EXE;.COM;.CMD;.BAT"}`
        : pathExt,
    };
    const found =
      command === "bb"
        ? path
            .split(delimiter)
            .filter(isAbsolute)
            .map((directory) =>
              whichCommandSync(join(directory, command), lookupOptions),
            )
            .find(Boolean)
        : whichCommandSync(command, lookupOptions);
    return found ? onDiskName(found) : null;
  }

  resolve(command: string, options: HostCommandOptions = {}): string | null {
    const found = this.lookup(command, options);
    if (found !== null) return found;
    const key = `${command}\0${String(options.cwd ?? "")}\0${envValue(options.env ?? this.baseEnv, "PATH") ?? ""}`;
    const sinceRefresh = Date.now() - this.refreshedAt;
    if (
      !(this.misses.has(key) && sinceRefresh < 30_000) &&
      (this.misses.size === 0 || sinceRefresh >= 1_000)
    )
      void this.refresh();
    this.misses.add(key);
    return null;
  }

  node(options: HostCommandOptions = {}): string {
    if (executable(this.nodePath)) return this.nodePath;
    const stableHomebrew = this.runtimePath.replace(
      /\/Cellar\/([^/]+)\/[^/]+\//u,
      "/opt/$1/",
    );
    const candidates = [
      stableHomebrew,
      process.argv0,
      this.lookup(process.platform === "win32" ? "node.exe" : "node", options),
    ];
    for (const candidate of candidates) {
      if (!candidate || !isAbsolute(candidate) || !executable(candidate))
        continue;
      const probe = spawnSync(
        candidate,
        [
          "-p",
          "JSON.stringify({path:process.execPath,abi:process.versions.modules,electron:!!process.versions.electron})",
        ],
        {
          env: this.environment(options.env),
          cwd: options.cwd,
          encoding: "utf8",
          timeout: PROBE_TIMEOUT_MS,
          killSignal: "SIGKILL",
          windowsHide: true,
        },
      );
      if (probe.status !== 0) continue;
      try {
        const runtime: unknown = JSON.parse(probe.stdout.trim());
        if (
          typeof runtime !== "object" ||
          runtime === null ||
          !("path" in runtime) ||
          typeof runtime.path !== "string" ||
          !("abi" in runtime) ||
          runtime.abi !== process.versions.modules ||
          !("electron" in runtime) ||
          runtime.electron !== Boolean(process.versions.electron)
        )
          continue;
        if (isAbsolute(runtime.path) && executable(runtime.path)) {
          this.nodePath = runtime.path;
          return runtime.path;
        }
      } catch {}
    }
    throw Object.assign(
      new Error(
        "The Node runtime was removed and no replacement was found. Reinstall Node or restart bb with an available runtime.",
      ),
      { code: "ENOENT" },
    );
  }

  bundledNpmCli(command: "npm" | "npx" = "npm"): string {
    const require = createRequire(import.meta.url);
    return join(
      dirname(require.resolve("npm/package.json")),
      "bin",
      `${command}-cli.js`,
    );
  }

  npmCli(
    command: "npm" | "npx" = "npm",
    options: HostCommandOptions = {},
  ): { node: string; cli: string } | null {
    const bin = `${command}-cli.js`;
    const runtime = process.versions.electron ? null : this.node(options);
    const candidates: { node: string; cli: string }[] = [];
    if (runtime !== null)
      for (const cli of [
        join(dirname(runtime), "..", "lib", "node_modules", "npm", "bin", bin),
        join(dirname(runtime), "node_modules", "npm", "bin", bin),
      ])
        candidates.push({ node: runtime, cli });
    const installed = this.resolve(command, options);
    if (installed) {
      try {
        const cli = realpathSync(installed);
        const npmRoot = dirname(dirname(cli));
        const node = [
          join(npmRoot, "..", "..", "..", "bin", "node"),
          join(npmRoot, "..", "..", "node.exe"),
          join(dirname(installed), "node"),
        ].find(executable);
        if (basename(cli) === bin && node !== undefined)
          candidates.push({ node: realpathSync(node), cli });
      } catch {}
    }
    if (runtime !== null) {
      try {
        candidates.push({ node: runtime, cli: this.bundledNpmCli(command) });
      } catch {}
    }
    return candidates.find((candidate) => existsSync(candidate.cli)) ?? null;
  }

  command(
    command: string,
    args: readonly string[] = [],
    options: HostCommandOptions = {},
  ): HostCommand {
    const file =
      command === this.runtimePath
        ? this.node(options)
        : (this.resolve(command, options) ?? command);
    const env = this.environment(options.env);
    if (/(?:^|[\\/])(?:npm|npx)-cli\.js$/u.test(args[0] ?? "")) {
      env.PATH = mergePath(dirname(file), env.PATH);
    }
    const network = prepareNodeNetworkCommand(args, env);
    return { command: file, args: network.args, env: network.env };
  }
}

const toolchainKey = Symbol.for("@bb/process-utils/host-toolchain");
const shared: typeof globalThis & { [toolchainKey]?: HostToolchain } =
  globalThis;
export const hostToolchain = (shared[toolchainKey] ??= new HostToolchain());
