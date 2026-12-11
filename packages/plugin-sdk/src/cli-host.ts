import { normalizeHostPath, resolveHostPath } from "@bb/domain";
import type {
  PluginAgentToolContext,
  PluginBbSdk,
  PluginCliContext,
} from "./backend-contract.js";

/** The parts of `bb.sdk` the CLI host helpers call. */
export type ExperimentalCliHostSdk = {
  hosts: Pick<PluginBbSdk["hosts"], "list">;
  threads: Pick<PluginBbSdk["threads"], "get">;
  environments: Pick<PluginBbSdk["environments"], "get">;
  files: Pick<PluginBbSdk["files"], "read" | "write">;
};

export interface ExperimentalResolveCliHostArgs {
  sdk: ExperimentalCliHostSdk;
  ctx: PluginCliContext;
  /** The value of the command's explicit machine flag, if the user passed one. */
  host?: string;
  /** The flag named in errors. Defaults to `--host`. */
  flag?: string;
}

export interface ExperimentalResolveCliPathArgs extends ExperimentalResolveCliHostArgs {
  /** The path as the user typed it: absolute, or relative to `ctx.cwd`. */
  path: string;
}

export interface ExperimentalCliPath {
  hostId: string;
  path: string;
}

async function hostByNameOrId(
  sdk: ExperimentalCliHostSdk,
  value: string,
  flag: string,
): Promise<string> {
  const query = value.trim();
  if (query.length === 0)
    throw new Error(`${flag} requires a machine name or id`);
  const hosts = await sdk.hosts.list({});
  const byId = hosts.find((host) => host.id === query);
  if (byId !== undefined) return byId.id;
  const lower = query.toLowerCase();
  const byName = hosts.filter((host) => host.name.toLowerCase() === lower);
  if (byName.length === 1) return byName[0]!.id;
  if (byName.length > 1) {
    throw new Error(
      `${flag} ${query} matches ${byName.length} machines; pass one of their ids: ${byName.map((host) => host.id).join(", ")}`,
    );
  }
  throw new Error(`${flag} ${query} matches no machine`);
}

/**
 * The machine a `bb` command means by "this machine": the explicit flag when
 * the user passed one, else the machine the command runs on
 * (`ctx.experimental_hostId`), else, for CLIs that predate it, the host of the
 * calling thread's environment. Throws when none is known; never falls back to
 * the server's machine.
 */
export async function experimental_resolveCliHost(
  args: ExperimentalResolveCliHostArgs,
): Promise<string> {
  const flag = args.flag ?? "--host";
  if (args.host !== undefined) return hostByNameOrId(args.sdk, args.host, flag);
  if (args.ctx.experimental_hostId !== undefined) {
    return args.ctx.experimental_hostId;
  }
  if (args.ctx.threadId !== undefined) {
    const thread = await args.sdk.threads.get({ threadId: args.ctx.threadId });
    if (thread.environmentId !== null) {
      const environment = await args.sdk.environments.get({
        environmentId: thread.environmentId,
      });
      return environment.hostId;
    }
  }
  throw new Error(
    `Can't tell which machine this bb command runs on (no host daemon answered, or it runs on a machine this bb server doesn't know); pass ${flag} <machine>`,
  );
}

/**
 * Resolves a path argument to `{ hostId, path }`. An absolute path is on the
 * machine `experimental_resolveCliHost` picks. A relative path resolves
 * against the command's working directory, so it is only allowed on the
 * machine the command runs on.
 */
export async function experimental_resolveCliPath(
  args: ExperimentalResolveCliPathArgs,
): Promise<ExperimentalCliPath> {
  const hostId = await experimental_resolveCliHost(args);
  const absolute = normalizeHostPath(args.path);
  if (absolute !== null) return { hostId, path: absolute };
  const flag = args.flag ?? "--host";
  if (args.ctx.cwd === undefined) {
    throw new Error(
      `${args.path} is relative, but this bb command sent no working directory; pass an absolute path`,
    );
  }
  if (args.host !== undefined && hostId !== args.ctx.experimental_hostId) {
    throw new Error(
      `${args.path} is relative, but ${flag} names another machine than the one this command runs on; pass an absolute path`,
    );
  }
  const path = resolveHostPath({ rootPath: args.ctx.cwd, path: args.path });
  if (path === null) throw new Error(`Invalid path: ${args.path}`);
  return { hostId, path };
}

/** Reads a UTF-8 text file named by a path argument (see `experimental_resolveCliPath`). */
export async function experimental_readCliTextFile(
  args: ExperimentalResolveCliPathArgs & { signal?: AbortSignal },
): Promise<ExperimentalCliPath & { content: string }> {
  const target = await experimental_resolveCliPath(args);
  const result = await args.sdk.files.read({
    hostId: target.hostId,
    path: target.path,
    signal: args.signal ?? args.ctx.signal,
  });
  if (result.contentEncoding !== "utf8") {
    throw new Error(`${target.path} is not UTF-8 text`);
  }
  return { ...target, content: result.content };
}

/** Writes a file named by a path argument (see `experimental_resolveCliPath`). */
export async function experimental_writeCliFile(
  args: ExperimentalResolveCliPathArgs & {
    content: string;
    contentEncoding?: "utf8" | "base64";
    createParents?: boolean;
    mode?: number;
  },
): Promise<ExperimentalCliPath> {
  const target = await experimental_resolveCliPath(args);
  await args.sdk.files.write({
    hostId: target.hostId,
    path: target.path,
    content: args.content,
    contentEncoding: args.contentEncoding ?? "utf8",
    createParents: args.createParents ?? true,
    ...(args.mode === undefined ? {} : { mode: args.mode }),
  });
  return target;
}

export interface ExperimentalResolveToolHostArgs {
  sdk: ExperimentalCliHostSdk;
  ctx: Pick<PluginAgentToolContext, "threadId">;
  /** The tool's explicit machine argument (name or id), if the agent passed one. */
  machine?: string;
  /** The argument named in errors. Defaults to `machine`. */
  argument?: string;
}

/**
 * The machine an agent tool acts on: the explicit `machine` argument, else
 * the host of the calling thread's environment, else the host of the
 * thread's only attached work environment. A tool call has no machine of its
 * own, so this throws (naming the argument) instead of guessing.
 */
export async function experimental_resolveToolHost(
  args: ExperimentalResolveToolHostArgs,
): Promise<string> {
  const argument = args.argument ?? "machine";
  if (args.machine !== undefined) {
    return hostByNameOrId(args.sdk, args.machine, argument);
  }
  const thread = await args.sdk.threads.get({ threadId: args.ctx.threadId });
  const environmentIds =
    thread.environmentId !== null
      ? [thread.environmentId]
      : [...new Set(thread.workEnvironmentIds)];
  const hostIds = new Set(
    await Promise.all(
      environmentIds.map(
        async (environmentId) =>
          (await args.sdk.environments.get({ environmentId })).hostId,
      ),
    ),
  );
  if (hostIds.size === 1) return [...hostIds][0]!;
  const hosts = await args.sdk.hosts.list({});
  throw new Error(
    `This thread has no single machine of its own; pass ${argument} (one of: ${hosts.map((host) => host.name).join(", ")})`,
  );
}
