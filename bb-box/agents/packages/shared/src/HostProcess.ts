import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as NodeDns from "node:dns";
import * as NodeOS from "node:os";
import * as NodeSea from "node:sea";

export const Platform = Context.Reference<NodeJS.Platform>(
  "@bb-box/agents-shared/HostProcess/Platform",
  {
    defaultValue: () => process.platform,
  },
);

export const Architecture = Context.Reference<NodeJS.Architecture>(
  "@bb-box/agents-shared/HostProcess/Architecture",
  {
    defaultValue: () => process.arch,
  },
);

export const Hostname = Context.Reference<string>(
  "@bb-box/agents-shared/HostProcess/Hostname",
  {
    defaultValue: () => NodeOS.hostname(),
  },
);

export const Username = Context.Reference<string | null>(
  "@bb-box/agents-shared/HostProcess/Username",
  {
    defaultValue: () => {
      try {
        return NodeOS.userInfo().username.trim() || null;
      } catch {
        return null;
      }
    },
  },
);

export const HomeDirectory = Context.Reference<string>(
  "@bb-box/agents-shared/HostProcess/HomeDirectory",
  {
    defaultValue: () => NodeOS.homedir(),
  },
);

export const Environment = Context.Reference<NodeJS.ProcessEnv>(
  "@bb-box/agents-shared/HostProcess/Environment",
  {
    defaultValue: () => process.env,
  },
);

export const WorkingDirectory = Context.Reference<string>(
  "@bb-box/agents-shared/HostProcess/WorkingDirectory",
  {
    defaultValue: () => process.cwd(),
  },
);

export const ExecutablePath = Context.Reference<string>(
  "@bb-box/agents-shared/HostProcess/ExecutablePath",
  {
    defaultValue: () => process.execPath,
  },
);

export const Arguments = Context.Reference<ReadonlyArray<string>>(
  "@bb-box/agents-shared/HostProcess/Arguments",
  {
    defaultValue: () => process.argv,
  },
);

/**
 * The command the shell was given, before Node resolved it to the binary:
 * its bare name for a PATH lookup, a relative path or a launcher symlink for an
 * explicit path. `process.argv[0]` and `execPath` are always the resolved binary.
 */
export const InvokedAs = Context.Reference<string>(
  "@bb-box/agents-shared/HostProcess/InvokedAs",
  {
    defaultValue: () => process.argv0,
  },
);

export const IsExecutable = Context.Reference<boolean>(
  "@bb-box/agents-shared/HostProcess/IsExecutable",
  {
    defaultValue: () => NodeSea.isSea(),
  },
);

/**
 * Every IP address this machine answers to: the interface addresses, plus
 * whatever the resolver returns for the machine's own hostname. The latter
 * matters because a hostname can map to an address no interface carries —
 * Debian-style hosts put `127.0.1.1` in `/etc/hosts` — and a program that
 * records "its" address by resolving its hostname (Firefox's profile lock does)
 * will write that one.
 */
export const Addresses = Context.Reference<Effect.Effect<ReadonlySet<string>>>(
  "@bb-box/agents-shared/HostProcess/Addresses",
  {
    defaultValue: () =>
      Effect.gen(function* () {
        const interfaces = Object.values(NodeOS.networkInterfaces())
          .flat()
          .flatMap((entry) => (entry ? [entry.address] : []));
        const resolved = yield* Effect.tryPromise(() =>
          NodeDns.promises.lookup(NodeOS.hostname(), { all: true }),
        ).pipe(
          Effect.map((entries) => entries.map((entry) => entry.address)),
          Effect.orElseSucceed(() => [] as ReadonlyArray<string>),
        );
        return new Set([...interfaces, ...resolved]);
      }),
  },
);

/** Undefined on platforms without POSIX uids (Windows). */
export const UserId = Context.Reference<number | undefined>(
  "@bb-box/agents-shared/HostProcess/UserId",
  {
    defaultValue: () => process.getuid?.(),
  },
);

export const isWindows = Effect.map(
  Platform,
  (platform) => platform === "win32",
);
