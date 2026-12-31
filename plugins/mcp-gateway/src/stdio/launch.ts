import { randomBytes } from "node:crypto";
import { setImmediate as callsUnderWaySend } from "node:timers/promises";
import type { StorageApi } from "@get-bb/plugin";
import type { SettingDescriptors } from "@get-bb/plugin/server";
import { z } from "zod";
import type { UpstreamTarget } from "../engine/upstream.js";
import { launchDigest } from "./contract.js";
import type { ProcessExit } from "./contract.js";
import {
  commandLine,
  isAbsolutePath,
  launchSpecSchema,
  launchWarnings,
  normalizeSpec,
} from "./spec.js";
import type { LaunchSpec } from "./spec.js";
import { HostProcessTransport } from "./transport.js";
import type { StdioHost } from "./transport.js";

type Database = ReturnType<StorageApi["sqlite"]>;

export const STDIO_MIGRATIONS = [
  "ALTER TABLE connections ADD COLUMN command TEXT",
  "ALTER TABLE connections ADD COLUMN env_sealed TEXT",
  `CREATE TABLE launch_approvals (
    connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
    host_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    approved_by TEXT NOT NULL,
    approved_at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, host_id)
  ) STRICT`,
];

export interface LaunchSubject {
  id: string;
  slug: string;
  name: string;
}

export class NeedsLaunchApprovalError extends Error {
  constructor(
    readonly connection: LaunchSubject,
    readonly changed: boolean,
  ) {
    super(
      changed
        ? `${connection.name} changed since its command was approved, so bb will not run it until a person approves it again: Settings → MCP connections`
        : `${connection.name} runs a command, and bb runs it only after a person approves it: Settings → MCP connections`,
    );
    this.name = "NeedsLaunchApprovalError";
  }
}

export class LaunchRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LaunchRefusedError";
  }
}

export interface MachineInfo {
  id: string;
  name: string;
  online: boolean;
  permission: string;
}

export interface LaunchApproval {
  hostId: string;
  digest: string;
  approvedBy: string;
  approvedAt: number;
}

export interface LaunchState {
  digest: string;
  approved: boolean;
  approvedBy: string | null;
  approvedAt: number | null;
  running: number;
  startedAt: number | null;
  lastExit: (ProcessExit & { at: number }) | null;
  retryAt: number | null;
}

export interface CommandConnection extends LaunchSubject {
  era: UpstreamTarget["era"];
  command: LaunchSpec;
  env: Record<string, string>;
}

export interface LaunchReview {
  spec: LaunchSpec;
  digest: string;
  machine: string;
  commandLine: string;
  warnings: string[];
}

export interface ReviewInput {
  hostId: string;
  command: string;
  args: string[];
  cwd: string | null;
  env: string[];
}

interface Live {
  hostId: string;
  runtime: Runtime;
  transport: HostProcessTransport;
  started: boolean;
  startedAt: number;
  lastActivity: number;
}

interface Runtime {
  log: string[];
  live: Set<Live>;
  lastExit: (ProcessExit & { at: number }) | null;
  startedAt: number | null;
  crashes: number;
  retryAt: number | null;
  secrets: string[];
}

export interface LaunchService {
  target(connection: CommandConnection): UpstreamTarget;
  review(input: ReviewInput): Promise<LaunchReview>;
  approval(connectionId: string, hostId: string): LaunchApproval | null;
  approve(connectionId: string, approval: LaunchApproval): void;
  revoke(connectionId: string): Promise<void>;
  state(connectionId: string, spec: LaunchSpec): LaunchState;
  logs(connectionId: string): string[];
  stop(connectionId: string): Promise<void>;
  machine(hostId: string): Promise<MachineInfo | null>;
  close(): Promise<void>;
}

export interface LaunchDependencies {
  db: Database;
  host: StdioHost;
  machine(hostId: string): Promise<MachineInfo | null>;
  log(event: string, detail?: Record<string, unknown>): void;
  now?: () => number;
  idleMs?: number;
  maxPerMachine(): number;
  readWaitMs?: number;
}

const MAX_PROCESSES_LABEL = "Local processes per machine";
export const STDIO_SETTINGS = {
  maxProcesses: {
    type: "number",
    label: MAX_PROCESSES_LABEL,
    description:
      "How many processes of local MCP servers bb runs at once on each machine (1-256). At the limit, bb stops the one idle longest to start another.",
    live: true,
    schema: z.number().int().min(1).max(256),
    default: 16,
  },
} as const satisfies SettingDescriptors;

const LOG_LINES = 300;
const QUICK_EXIT_MS = 30_000;
const STEADY_MS = 60_000;
const CRASHES_BEFORE_BACKOFF = 3;
const BACKOFF_START_MS = 30_000;
const BACKOFF_MAX_MS = 5 * 60_000;

const approvalRowSchema = z.object({
  host_id: z.string(),
  digest: z.string(),
  approved_by: z.string(),
  approved_at: z.number(),
});

export function describeExit(exit: ProcessExit): string {
  if (exit.error !== null) return exit.error;
  if (exit.signal !== null) return `stopped by ${exit.signal}`;
  return `exited with code ${exit.code ?? "unknown"}`;
}

export function machineRefusal(machine: MachineInfo | null): string | null {
  if (machine === null) return "That machine is not enrolled in bb any more.";
  if (!machine.online) {
    return `${machine.name} is offline. bb starts the command when the machine is back.`;
  }
  if (machine.permission !== "full") {
    return `${machine.name} limits permission mode to ${machine.permission}, so bb does not start commands there. Its owner can allow full access in Settings → Machines.`;
  }
  return null;
}

export function createLaunchService(deps: LaunchDependencies): LaunchService {
  const now = deps.now ?? Date.now;
  const idleMs = deps.idleMs ?? 10 * 60_000;
  const runtimes = new Map<string, Runtime>();
  const held = new Set<Live>();

  const runtimeOf = (connectionId: string): Runtime => {
    let runtime = runtimes.get(connectionId);
    if (runtime === undefined) {
      runtime = {
        log: [],
        live: new Set(),
        lastExit: null,
        startedAt: null,
        crashes: 0,
        retryAt: null,
        secrets: [],
      };
      runtimes.set(connectionId, runtime);
    }
    return runtime;
  };

  const scrub = (runtime: Runtime, line: string): string => {
    let text = line;
    for (const secret of runtime.secrets)
      text = text.split(secret).join("[hidden]");
    return text;
  };

  const append = (runtime: Runtime, lines: readonly string[]): void => {
    const at = new Date(now()).toISOString();
    for (const line of lines) runtime.log.push(`${at} ${scrub(runtime, line)}`);
    if (runtime.log.length > LOG_LINES) {
      runtime.log.splice(0, runtime.log.length - LOG_LINES);
    }
  };

  const select = deps.db.prepare(
    "SELECT host_id, digest, approved_by, approved_at FROM launch_approvals WHERE connection_id = ? AND host_id = ?",
  );
  const upsert = deps.db.prepare(
    `INSERT INTO launch_approvals (connection_id, host_id, digest, approved_by, approved_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (connection_id, host_id) DO UPDATE SET digest = excluded.digest, approved_by = excluded.approved_by, approved_at = excluded.approved_at`,
  );
  const removeAll = deps.db.prepare(
    "DELETE FROM launch_approvals WHERE connection_id = ?",
  );

  const approval = (
    connectionId: string,
    hostId: string,
  ): LaunchApproval | null => {
    const row: unknown = select.get(connectionId, hostId);
    if (row === undefined) return null;
    const parsed = approvalRowSchema.parse(row);
    return {
      hostId: parsed.host_id,
      digest: parsed.digest,
      approvedBy: parsed.approved_by,
      approvedAt: parsed.approved_at,
    };
  };

  const stop = async (connectionId: string): Promise<void> => {
    const runtime = runtimes.get(connectionId);
    if (runtime === undefined) return;
    await Promise.all(
      [...runtime.live].map((live) =>
        live.transport.close().catch(() => undefined),
      ),
    );
  };

  const reaper = setInterval(
    () => {
      const cutoff = now() - idleMs;
      for (const runtime of runtimes.values()) {
        for (const live of runtime.live) {
          if (live.transport.idleSince(live.lastActivity) < cutoff) {
            append(runtime, ["[bb] stopping: idle"]);
            void live.transport.close().catch(() => undefined);
          }
        }
      }
    },
    Math.min(60_000, idleMs),
  );
  reaper.unref();

  const makeRoom = (
    hostId: string,
    machine: string,
    connection: string,
  ): Live[] => {
    const limit = deps.maxPerMachine();
    const here = [...held].filter((live) => live.hostId === hostId);
    const excess = here.length - limit + 1;
    if (excess <= 0) return [];
    const idle = here
      .filter(
        (live) =>
          live.started &&
          Number.isFinite(live.transport.idleSince(live.lastActivity)),
      )
      .sort((a, b) => a.lastActivity - b.lastActivity);
    if (idle.length < excess) {
      throw new LaunchRefusedError(
        `${machine} already runs ${here.length} local MCP processes (limit ${limit}), and too few are idle to make room for ${connection}. Try again later, or raise "${MAX_PROCESSES_LABEL}" (maxProcesses) in Settings → MCP connections.`,
      );
    }
    const stopped = idle.slice(0, excess);
    for (const live of stopped) {
      held.delete(live);
      append(live.runtime, [
        "[bb] stopping: idle, and the machine is at its process limit",
      ]);
    }
    return stopped;
  };

  const open = async (
    connection: CommandConnection,
    digest: string,
  ): Promise<HostProcessTransport> => {
    const spec = connection.command;
    const approved = approval(connection.id, spec.hostId);
    if (approved === null || approved.digest !== digest) {
      throw new NeedsLaunchApprovalError(
        { id: connection.id, slug: connection.slug, name: connection.name },
        approved !== null,
      );
    }
    const missing = spec.env.filter(
      (name) => !Object.hasOwn(connection.env, name),
    );
    if (missing.length > 0) {
      throw new LaunchRefusedError(
        `${connection.name} needs a value for ${missing.join(", ")} before it can run: Settings → MCP connections`,
      );
    }
    const machine = await deps.machine(spec.hostId);
    await callsUnderWaySend();
    const refusal = machineRefusal(machine);
    if (refusal !== null || machine === null) {
      throw new LaunchRefusedError(refusal ?? "That machine is not enrolled.");
    }
    const runtime = runtimeOf(connection.id);
    if (runtime.retryAt !== null && runtime.retryAt > now()) {
      const seconds = Math.ceil((runtime.retryAt - now()) / 1000);
      throw new LaunchRefusedError(
        `${connection.name} keeps exiting soon after it starts (${runtime.lastExit === null ? "no exit recorded" : describeExit(runtime.lastExit)}); bb tries again in ${seconds} s. Its log is under Settings → MCP connections.`,
      );
    }
    const stopped = makeRoom(spec.hostId, machine.name, connection.name);
    const env = Object.fromEntries(
      spec.env.flatMap((name) => {
        const value = connection.env[name];
        return value === undefined ? [] : [[name, value]];
      }),
    );
    runtime.secrets = Object.values(env).filter((value) => value.length >= 4);
    const session = randomBytes(12).toString("base64url");
    const startedAt = now();
    const transport = new HostProcessTransport(deps.host, {
      hostId: spec.hostId,
      session,
      digest,
      env,
      launch: {
        command: spec.command,
        args: spec.args,
        cwd: spec.cwd,
        env: spec.env,
      },
      ...(deps.readWaitMs === undefined ? {} : { readWaitMs: deps.readWaitMs }),
      events: {
        started(pid) {
          live.started = true;
          runtime.live.add(live);
          runtime.startedAt = now();
          append(runtime, [`[bb] started ${commandLine(spec)} (pid ${pid})`]);
          deps.log("stdio-started", { slug: connection.slug, pid });
        },
        stderr(lines) {
          append(runtime, lines);
        },
        exited(exit, stoppedByBb) {
          runtime.live.delete(live);
          held.delete(live);
          const at = now();
          runtime.lastExit = { ...exit, at };
          append(runtime, [
            stoppedByBb ? "[bb] stopped by bb" : `[bb] ${describeExit(exit)}`,
          ]);
          deps.log("stdio-exited", {
            slug: connection.slug,
            code: exit.code,
            signal: exit.signal,
            stoppedByBb,
          });
          if (stoppedByBb) return;
          const lived = at - live.startedAt;
          if (lived >= STEADY_MS) {
            runtime.crashes = 0;
            runtime.retryAt = null;
          } else if (lived < QUICK_EXIT_MS) {
            runtime.crashes += 1;
            if (runtime.crashes >= CRASHES_BEFORE_BACKOFF) {
              const wait = Math.min(
                BACKOFF_MAX_MS,
                BACKOFF_START_MS *
                  2 ** (runtime.crashes - CRASHES_BEFORE_BACKOFF),
              );
              runtime.retryAt = at + wait;
            }
          }
        },
        activity() {
          live.lastActivity = now();
        },
      },
    });
    const live: Live = {
      hostId: spec.hostId,
      runtime,
      transport,
      started: false,
      startedAt,
      lastActivity: startedAt,
    };
    held.add(live);
    await Promise.all(
      stopped.map((other) => other.transport.close().catch(() => undefined)),
    );
    return transport;
  };

  return {
    target(connection) {
      const spec = normalizeSpec(connection.command);
      const digest = launchDigest(spec);
      return {
        id: connection.id,
        slug: connection.slug,
        name: connection.name,
        url: "",
        headers: {},
        era: connection.era,
        process: {
          key: JSON.stringify([digest, Object.entries(connection.env).sort()]),
          open: () => open({ ...connection, command: spec }, digest),
          running: () => (runtimes.get(connection.id)?.live.size ?? 0) > 0,
        },
      };
    },
    async review(input) {
      const machine = await deps.machine(input.hostId);
      const refusal = machineRefusal(machine);
      if (refusal !== null || machine === null) {
        throw new LaunchRefusedError(
          refusal ?? "That machine is not enrolled.",
        );
      }
      if (input.cwd !== null && !isAbsolutePath(input.cwd)) {
        throw new LaunchRefusedError("Use an absolute working directory.");
      }
      const resolved = await deps.host.resolve(
        input.hostId,
        { command: input.command.trim(), cwd: input.cwd },
        { timeoutMs: 15_000 },
      );
      if (resolved.path === null) {
        throw new LaunchRefusedError(
          `${input.command.trim()} was not found on ${machine.name}. Install it there first, or give its full path.`,
        );
      }
      if (input.cwd !== null && !resolved.cwdExists) {
        throw new LaunchRefusedError(
          `The working directory ${input.cwd} does not exist on ${machine.name}.`,
        );
      }
      const spec = normalizeSpec(
        launchSpecSchema.parse({
          hostId: input.hostId,
          command: resolved.path,
          args: input.args,
          cwd: input.cwd,
          env: input.env,
        }),
      );
      return {
        spec,
        digest: launchDigest(spec),
        machine: machine.name,
        commandLine: commandLine(spec),
        warnings: launchWarnings(spec),
      };
    },
    approval,
    approve(connectionId, value) {
      upsert.run(
        connectionId,
        value.hostId,
        value.digest,
        value.approvedBy,
        value.approvedAt,
      );
      const runtime = runtimeOf(connectionId);
      runtime.crashes = 0;
      runtime.retryAt = null;
    },
    async revoke(connectionId) {
      removeAll.run(connectionId);
      await stop(connectionId);
    },
    state(connectionId, spec) {
      const digest = launchDigest(spec);
      const row = approval(connectionId, spec.hostId);
      const runtime = runtimes.get(connectionId);
      return {
        digest,
        approved: row !== null && row.digest === digest,
        approvedBy: row?.approvedBy ?? null,
        approvedAt: row?.approvedAt ?? null,
        running: runtime?.live.size ?? 0,
        startedAt: runtime?.startedAt ?? null,
        lastExit: runtime?.lastExit ?? null,
        retryAt:
          runtime?.retryAt !== null &&
          runtime?.retryAt !== undefined &&
          runtime.retryAt > now()
            ? runtime.retryAt
            : null,
      };
    },
    logs: (connectionId) => [...(runtimes.get(connectionId)?.log ?? [])],
    stop,
    machine: (hostId) => deps.machine(hostId),
    async close() {
      clearInterval(reaper);
      await Promise.all([...runtimes.keys()].map((id) => stop(id)));
    },
  };
}
