import { registerMachineEnvironmentCommands } from "./machine-environment.js";
import {
  enrollMachine,
  type MachineEnrollmentOptions,
} from "./machine-enrollment.js";
import { Command } from "commander";
import {
  jsonValueSchema,
  MACHINE_KINDS,
  MANUAL_MACHINE_PROVIDER_ID,
  type Host,
  type JsonValue,
  type MachineKind,
} from "@bb/domain";
import { action, CliExitError } from "../action.js";
import type {
  HostEnrollmentCommandResult,
  HostProviderCliInstallResult,
} from "@bb/sdk";
import { createCliBbSdk } from "../client.js";
import { resolveContextThreadId } from "../context-env.js";
import {
  outputJson,
  printJsonResult,
  reportCommandResult,
  reportOperation,
} from "../command-result.js";
import { printRow, timestamp } from "../inspect-output.js";
import { columnWidths, printBorderlessTable } from "../table.js";
import { confirmDestructiveAction } from "./helpers.js";

function enrollmentExpiryNotice(expiresAt: number | null): string {
  if (expiresAt === null) return "This command expires once it is used.";
  return `This command expires at ${new Date(expiresAt).toLocaleTimeString()}.`;
}

interface MachineListCommandOptions {
  json?: boolean;
}

interface MachineEnumerationOptions extends MachineListCommandOptions {
  all?: boolean;
}

interface MachineCreateCommandOptions extends MachineListCommandOptions {
  provider: string;
  wait: boolean;
  key?: string;
  inputs?: string;
}

interface MachineMutationCommandOptions extends MachineListCommandOptions {
  yes?: boolean;
}

interface MachineRemoveCommandOptions extends MachineMutationCommandOptions {
  force?: boolean;
}

interface MachineSetCommandOptions extends MachineListCommandOptions {
  kind?: MachineKind | "detected";
  warnWhenOffline?: "on" | "off" | "default";
}

export function parseMachineKindOption(
  value: string,
): MachineKind | "detected" {
  const kind = value.trim().toLowerCase();
  if (kind === "detected") return kind;
  const match = MACHINE_KINDS.find((candidate) => candidate === kind);
  if (match === undefined) {
    throw new Error(
      `--kind must be one of ${MACHINE_KINDS.join(", ")} or detected, not '${value}'.`,
    );
  }
  return match;
}

export function parseOfflineWarningOption(
  value: string,
): "on" | "off" | "default" {
  const setting = value.trim().toLowerCase();
  switch (setting) {
    case "on":
    case "off":
    case "default":
      return setting;
    default:
      throw new Error(
        `--warn-when-offline must be on, off or default, not '${value}'.`,
      );
  }
}

export function formatMachineSettings(host: Host): string {
  const kind = host.kind ?? "unknown";
  const kindSource = host.kindOverride === null ? "detected" : "set";
  const warning = host.warnWhenOffline ? "on" : "off";
  const warningSource = host.notifyWhenOffline === null ? "default" : "set";
  return `Machine ${host.id}: type ${kind} (${kindSource}), warn when offline ${warning} (${warningSource})`;
}

interface MachineProviderInstallOptions extends MachineListCommandOptions {
  action?: "install" | "update";
}

const MACHINE_LIFECYCLE_TIMEOUT_MS = 15 * 60_000;
const MACHINE_LIFECYCLE_POLL_MS = 500;

async function waitForMachineLifecycle(args: {
  host: Host;
  targetPhase: "active" | "suspended";
  getHost: () => Promise<Host>;
}): Promise<Host> {
  let host = args.host;
  const deadline = Date.now() + MACHINE_LIFECYCLE_TIMEOUT_MS;
  while (host.lifecycle.phase !== args.targetPhase) {
    const message = host.lifecycle.message;
    if (
      message?.startsWith("Machine suspension failed:") ||
      message?.startsWith("Machine resume failed:")
    ) {
      throw new Error(message);
    }
    if (
      host.lifecycle.phase === "removing" ||
      host.lifecycle.phase === "destroyed"
    ) {
      throw new Error(
        host.lifecycle.message ??
          `Machine entered the ${host.lifecycle.phase} phase`,
      );
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out after ${MACHINE_LIFECYCLE_TIMEOUT_MS / 1000} seconds waiting for machine ${host.id} to become ${args.targetPhase}`,
      );
    }
    await new Promise<void>((resolve) =>
      setTimeout(resolve, MACHINE_LIFECYCLE_POLL_MS),
    );
    host = await args.getHost();
  }
  return host;
}

async function waitForEnrollmentCommand(args: {
  host: Host;
  getEnrollmentCommand: (
    hostId: string,
  ) => Promise<HostEnrollmentCommandResult>;
  getHost: (hostId: string) => Promise<Host>;
}): Promise<{ host: Host; enrollment: HostEnrollmentCommandResult }> {
  let host = args.host;
  const deadline = Date.now() + MACHINE_LIFECYCLE_TIMEOUT_MS;
  while (host.lifecycle.phase === "creating") {
    const enrollment = await args.getEnrollmentCommand(host.id);
    if (enrollment !== null) return { host, enrollment };
    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out after ${MACHINE_LIFECYCLE_TIMEOUT_MS / 1000} seconds waiting for the enrollment command of machine ${host.id}`,
      );
    }
    await new Promise<void>((resolve) =>
      setTimeout(resolve, MACHINE_LIFECYCLE_POLL_MS),
    );
    host = await args.getHost(host.id);
  }
  if (host.lifecycle.phase !== "active") {
    throw new Error(
      host.lifecycle.message ??
        `Machine entered the ${host.lifecycle.phase} phase`,
    );
  }
  return { host, enrollment: null };
}

export function providerCliInstallFailure(
  events: HostProviderCliInstallResult,
): string | null {
  const completed = events.find((event) => event.type === "completed");
  if (completed?.type === "completed" && completed.success) return null;
  const errorEvent = events.find((event) => event.type === "error");
  if (errorEvent?.type === "error") return errorEvent.message;
  if (completed?.type === "completed") {
    return completed.signal !== null
      ? `The install was stopped by ${completed.signal}`
      : `The install exited with code ${completed.exitCode ?? "unknown"}`;
  }
  return "The install did not report completion";
}

function parseProviderCliKey(value: string): string {
  const providerId = value.trim();
  if (providerId.length === 0)
    throw new Error("provider ID must not be empty.");
  return providerId;
}

function describeMachines(hosts: readonly Host[]): string {
  if (hosts.length === 0) return "none";
  return hosts.map((host) => `${host.name} (${host.id})`).join(", ");
}

function describeAvailableMachines(hosts: readonly Host[]): string {
  const threadId = resolveContextThreadId();
  const shown = hosts.filter(
    (host) =>
      host.type !== "ephemeral" ||
      (threadId !== undefined && host.ownerThreadId === threadId),
  );
  const hidden = hosts.length - shown.length;
  return hidden === 0
    ? `${describeMachines(shown)}.`
    : `${describeMachines(shown)}. Not listed: ${hidden} ${hidden === 1 ? "sandbox" : "sandboxes"}; run \`bb machine list --all\` to see every machine.`;
}

export type MachineScope = "persistent" | "all";

export function selectMachines(
  hosts: readonly Host[],
  scope: MachineScope,
): Host[] {
  return scope === "all"
    ? [...hosts]
    : hosts.filter((host) => host.type !== "ephemeral");
}

export function resolveMachineId(
  hosts: readonly Host[],
  target: string,
): string {
  const trimmedTarget = target.trim();
  const idMatch = hosts.find((host) => host.id === trimmedTarget);
  if (idMatch) return idMatch.id;

  const nameMatches = hosts.filter((host) => host.name === trimmedTarget);
  if (nameMatches.length === 1) return nameMatches[0].id;
  if (nameMatches.length > 1) {
    throw new Error(
      `Machine name '${trimmedTarget}' is ambiguous. Matches: ${describeMachines(nameMatches)}.`,
    );
  }
  throw new Error(
    `Machine '${trimmedTarget}' was not found. Available machines: ${describeAvailableMachines(hosts)}`,
  );
}

export function resolveMachineTargetOption(args: {
  machine?: string;
  host?: string;
}): string | undefined {
  if (args.machine && args.host) {
    throw new Error("Cannot combine --machine with --host.");
  }
  return args.machine ?? args.host;
}

type MachineEnvironmentRouting =
  | { environmentId: string; hostId?: never }
  | { environmentId?: never; hostId: string }
  | { environmentId?: never; hostId?: never };

export async function resolveMachineEnvironmentRouting(
  args: { environment?: string; host?: string; machine?: string },
  serverUrl: string,
): Promise<MachineEnvironmentRouting> {
  const machineTarget = resolveMachineTargetOption(args);
  if (machineTarget !== undefined && args.environment !== undefined) {
    throw new Error(
      "Cannot combine --machine or --host with --environment; the environment already selects its machine.",
    );
  }
  if (args.environment !== undefined) {
    return { environmentId: args.environment };
  }
  if (machineTarget !== undefined) {
    return {
      hostId: await resolveMachineHostId({ serverUrl, target: machineTarget }),
    };
  }
  return {};
}

export function formatMachineLastSeen(
  timestamp: number | null,
  now = Date.now(),
): string {
  if (timestamp === null) return "never";
  const elapsedMs = Math.max(0, now - timestamp);
  const minuteMs = 60 * 1000;
  const hourMs = 60 * minuteMs;
  const dayMs = 24 * hourMs;
  if (elapsedMs < minuteMs) return "just now";
  if (elapsedMs < hourMs) return `${Math.floor(elapsedMs / minuteMs)}m ago`;
  if (elapsedMs < dayMs) return `${Math.floor(elapsedMs / hourMs)}h ago`;
  return `${Math.floor(elapsedMs / dayMs)}d ago`;
}

export async function resolveMachineHostId(args: {
  requireConnected?: boolean;
  serverUrl: string;
  target: string;
}): Promise<string> {
  const hosts = await createCliBbSdk(args.serverUrl).hosts.list({
    includeCreating: true,
  });
  const hostId = resolveMachineId(hosts, args.target);
  if (
    args.requireConnected &&
    hosts.find((host) => host.id === hostId)?.status !== "connected"
  ) {
    throw new Error(`Machine '${args.target.trim()}' is disconnected.`);
  }
  return hostId;
}

export function registerMachineCommands(
  program: Command,
  getUrl: () => string,
): void {
  const machine = program
    .command("machine")
    .description("Inspect execution machines");

  registerMachineEnvironmentCommands(machine, getUrl);

  machine
    .command("enroll")
    .description("Enroll this machine using a private bootstrap bundle")
    .option("--bootstrap-file <path>", "Read the bootstrap bundle from a file")
    .option(
      "--bootstrap-env <name>",
      "Consume the bootstrap bundle from an environment variable",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (options: MachineEnrollmentOptions & { json?: boolean }) => {
        const result = await enrollMachine(options);
        if (!outputJson(options, result))
          console.log(`Machine ${result.hostId} enrolled`);
      }),
    );

  machine
    .command("join-code", { hidden: true })
    .description("Compatibility notice for removed machine join codes")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async () => {
        throw new CliExitError("bb machine join-code has been removed.", 1, {
          code: "removed_command",
          hint: "Use `bb machine create --provider manual` and run the printed enrollment command.",
        });
      }),
    );

  machine
    .command("create")
    .description("Create a machine using an installed provider")
    .option("--no-wait", "Return the creating host ID immediately")
    .requiredOption("--provider <id>", "Machine provider ID")
    .option(
      "--key <idempotency-key>",
      "Reuse a stable key when retrying creation",
    )
    .option("--inputs <JSON>", "Provider inputs as JSON")
    .option(
      "--json",
      "Print machine-readable JSON output; with --no-wait, include a manual machine's enrollment command",
    )
    .action(
      action(async (opts: MachineCreateCommandOptions) => {
        const machineProviderId = parseProviderCliKey(opts.provider);
        const key = opts.key?.trim();
        if (key === "") throw new Error("Creation key must not be empty.");
        let inputs: JsonValue = null;
        if (opts.inputs !== undefined) {
          try {
            inputs = jsonValueSchema.parse(JSON.parse(opts.inputs));
          } catch {
            throw new Error("--inputs must be valid JSON.");
          }
        }
        const controller = new AbortController();
        const cancel = () => controller.abort();
        process.once("SIGINT", cancel);
        try {
          const sdk = createCliBbSdk(getUrl());
          controller.signal.throwIfAborted();
          let host = await sdk.hosts.experimental_create({
            machineProviderId,
            inputs,
            ...(key === undefined ? {} : { key }),
            wait: false,
            signal: controller.signal,
          });
          if (!opts.wait) {
            if (!opts.json) {
              console.log(host.id);
              return;
            }
            const created =
              host.machineProviderId === MANUAL_MACHINE_PROVIDER_ID
                ? await waitForEnrollmentCommand({
                    host,
                    getEnrollmentCommand: (hostId) =>
                      sdk.hosts.experimental_getEnrollmentCommand({
                        hostId,
                        signal: controller.signal,
                      }),
                    getHost: (hostId) =>
                      sdk.hosts.get({ hostId, signal: controller.signal }),
                  })
                : { host, enrollment: null };
            printJsonResult({
              ...created.host,
              enrollment: created.enrollment,
            });
            return;
          }
          let enrollmentCommandShown = false;
          const reportEnrollmentCommand = async (current: Host) => {
            if (
              enrollmentCommandShown ||
              current.lifecycle.phase !== "creating"
            )
              return;
            const enrollmentCommand =
              await sdk.hosts.experimental_getEnrollmentCommand({
                hostId: current.id,
                signal: controller.signal,
              });
            if (enrollmentCommand !== null) {
              console.error("On macOS or Linux, run:");
              console.error(enrollmentCommand.command);
              console.error("On Windows, run in PowerShell:");
              console.error(enrollmentCommand.windowsCommand);
              console.error(
                enrollmentExpiryNotice(enrollmentCommand.expiresAt),
              );
              enrollmentCommandShown = true;
            }
          };
          await reportEnrollmentCommand(host);
          console.error(`Following machine ${host.id}`);
          host = await waitForMachineLifecycle({
            host,
            targetPhase: "active",
            getHost: async () => {
              const current = await sdk.hosts.get({
                hostId: host.id,
                signal: controller.signal,
              });
              await reportEnrollmentCommand(current);
              return current;
            },
          });
          if (!outputJson(opts, host))
            console.log(`Machine ${host.name} created`);
        } catch (error) {
          if (controller.signal.aborted) {
            throw new CliExitError(
              "Stopped following; creation continues. Use bb machine remove <host-id> to cancel.",
              130,
            );
          }
          throw error;
        } finally {
          process.off("SIGINT", cancel);
        }
      }),
    );

  machine
    .command("providers")
    .description("List installed machine providers")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: MachineListCommandOptions) => {
        const providers =
          await createCliBbSdk(getUrl()).hosts.experimental_listProviders();
        if (outputJson(opts, providers)) return;
        if (providers.length === 0) {
          console.log("No machine providers found");
          return;
        }
        console.log(
          providers
            .map((provider) => `${provider.id}  ${provider.displayName}`)
            .join("\n"),
        );
      }),
    );

  machine
    .command("list")
    .description("List execution machines")
    .option(
      "--all",
      "Include disposable provider sandboxes alongside persistent machines",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: MachineEnumerationOptions) => {
        const sdk = createCliBbSdk(getUrl());
        const hosts = await sdk.hosts.list({
          includeCreating: true,
          ...(opts.all ? {} : { type: "persistent" }),
        });
        if (outputJson(opts, hosts)) return;
        if (hosts.length === 0) {
          console.log("No machines found");
          return;
        }
        const { primaryHostId } = await sdk.system.config();
        printMachineTable(hosts, primaryHostId);
        printMachineRecoveryHints(hosts);
      }),
    );

  machine
    .command("show <id-or-name>")
    .description("Show execution machine details")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (target: string, opts: MachineListCommandOptions) => {
        const sdk = createCliBbSdk(getUrl());
        const hostId = await resolveMachineHostId({
          serverUrl: getUrl(),
          target,
        });
        const host = await sdk.hosts.get({ hostId });
        if (outputJson(opts, host)) return;
        printRow(
          host.name,
          host.id,
          host.status,
          host.lifecycle.phase,
          host.lifecycle.message,
        );
        printRow(
          "Provider:",
          host.machineProviderId ?? "user-enrolled",
          host.type,
          host.route?.displayName,
        );
        printRow("OS:", formatMachineOs(host.os) || "unknown", host.model);
        printRow("Max permission:", host.maxPermissionMode);
        printRow(formatMachineSettings(host));
        printRow(
          "Thread storage:",
          host.threadStorageRootPath ?? "not reported",
        );
        if (host.connectMachineId)
          printRow("Connect ID:", host.connectMachineId);
        if (host.lifecycle.suspendedAt != null)
          printRow("Suspended:", timestamp(host.lifecycle.suspendedAt));
        if (host.lifecycle.pendingLog)
          printRow(
            "Progress:",
            host.lifecycle.pendingLog.trim().split(/\r?\n/u).at(-1),
          );
        if (host.lifecycle.teardown)
          printRow(
            "Cleanup:",
            host.lifecycle.teardown.status,
            "attempt " + host.lifecycle.teardown.attempt,
          );
        printRow(
          "Created: " + timestamp(host.createdAt),
          "Updated: " + timestamp(host.updatedAt),
          "Last seen: " + timestamp(host.lastSeenAt),
        );
        if (host.ownerThreadId) printRow("Owner thread:", host.ownerThreadId);
        if (host.lastRejectedProtocolVersion != null)
          printRow("Rejected protocol:", host.lastRejectedProtocolVersion);
        printMachineRecoveryHints([host]);
      }),
    );

  machine
    .command("reconnect <id-or-name>")
    .description("Reconnect a machine, keeping its host ID")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (target: string, opts: MachineListCommandOptions) => {
        const hostId = await resolveMachineHostId({
          serverUrl: getUrl(),
          target,
        });
        const sdk = createCliBbSdk(getUrl());
        const reconnect = await sdk.hosts.experimental_reconnect({ hostId });
        if (opts.json) {
          outputJson(opts, reconnect);
          return;
        }
        console.log(
          `Machine ${hostId} keeps its host ID. Run this command on the machine within 15 minutes:`,
        );
        console.log("");
        console.log(reconnect.command);
        console.error(`Waiting for machine ${hostId} to reconnect…`);
        const deadline = Date.now() + MACHINE_LIFECYCLE_TIMEOUT_MS;
        for (;;) {
          const host = await sdk.hosts.get({ hostId });
          if (host.status === "connected") break;
          if (Date.now() >= deadline)
            throw new Error(
              `Timed out waiting for machine ${hostId} to reconnect`,
            );
          await new Promise<void>((resolve) =>
            setTimeout(resolve, MACHINE_LIFECYCLE_POLL_MS),
          );
        }
        console.log(`Machine ${hostId} reconnected successfully.`);
      }),
    );

  machine
    .command("rename <id-or-name> <name>")
    .description("Rename an execution machine")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          target: string,
          name: string,
          opts: MachineListCommandOptions,
        ) => {
          const sdk = createCliBbSdk(getUrl());
          const hostId = await resolveMachineHostId({
            serverUrl: getUrl(),
            target,
          });
          const host = await sdk.hosts.update({ hostId, name });
          if (outputJson(opts, host)) return;
          console.log(`Machine ${host.id} renamed to ${host.name}`);
        },
      ),
    );

  machine
    .command("set <id-or-name>")
    .description(
      "Set a machine's type, or whether bb warns while it is offline",
    )
    .option(
      "--kind <kind>",
      "laptop, desktop, server or cloud; detected goes back to the type bb detected",
      parseMachineKindOption,
    )
    .option(
      "--warn-when-offline <setting>",
      "on, off, or default (off for laptops, on for every other type)",
      parseOfflineWarningOption,
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (target: string, opts: MachineSetCommandOptions) => {
        if (opts.kind === undefined && opts.warnWhenOffline === undefined) {
          throw new Error("Give --kind, --warn-when-offline, or both.");
        }
        const sdk = createCliBbSdk(getUrl());
        const hostId = await resolveMachineHostId({
          serverUrl: getUrl(),
          target,
        });
        const host = await sdk.hosts.update({
          hostId,
          ...(opts.kind === undefined
            ? {}
            : { kindOverride: opts.kind === "detected" ? null : opts.kind }),
          ...(opts.warnWhenOffline === undefined
            ? {}
            : {
                notifyWhenOffline:
                  opts.warnWhenOffline === "default"
                    ? null
                    : opts.warnWhenOffline === "on",
              }),
        });
        if (outputJson(opts, host)) return;
        console.log(formatMachineSettings(host));
      }),
    );

  machine
    .command("remove <id-or-name>")
    .description("Revoke and remove an execution machine")
    .option(
      "--force",
      "Finish removing a disconnected machine whose environment cleanup failed, leaving its files on disk",
    )
    .option("--yes", "Skip the confirmation prompt")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (target: string, opts: MachineRemoveCommandOptions) => {
        const sdk = createCliBbSdk(getUrl());
        const hostId = await resolveMachineHostId({
          serverUrl: getUrl(),
          target,
        });
        if (
          !opts.yes &&
          !(await confirmDestructiveAction(
            opts.force
              ? `Remove machine ${hostId} without cleaning up its environments? Files left on its disk are not deleted.`
              : `Remove machine ${hostId}?`,
          ))
        )
          return;
        const result = await sdk.hosts.delete({
          hostId,
          force: opts.force,
        });
        reportOperation(opts, result, {
          complete: `Machine ${hostId} removed`,
          inProgress: `Machine ${hostId} is still being removed; check progress with bb machine show ${hostId}`,
        });
      }),
    );

  machine
    .command("retry-update <id-or-name>")
    .description("Retry a pending daemon protocol update now")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (target: string, opts: MachineListCommandOptions) => {
        const sdk = createCliBbSdk(getUrl());
        const hostId = await resolveMachineHostId({
          serverUrl: getUrl(),
          target,
        });
        const result = await sdk.hosts.retryUpdate({ hostId });
        reportOperation(opts, result, {
          complete: `Machine ${hostId} updated`,
          inProgress: `Machine ${hostId} update retry requested`,
        });
      }),
    );

  machine
    .command("reconcile <id-or-name>")
    .description("Reconcile provider compute with the machine's recorded state")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (target: string, opts: MachineListCommandOptions) => {
        const sdk = createCliBbSdk(getUrl());
        const hostId = await resolveMachineHostId({
          serverUrl: getUrl(),
          target,
        });
        const requested = await sdk.hosts.experimental_reconcile({ hostId });
        const result =
          requested.lifecycle.phase === "suspending"
            ? await waitForMachineLifecycle({
                host: requested,
                targetPhase: "suspended",
                getHost: () => sdk.hosts.get({ hostId }),
              })
            : requested;
        if (!outputJson(opts, result))
          console.log(`Machine ${hostId}: ${result.lifecycle.phase}`);
      }),
    );

  machine
    .command("suspend <id-or-name>")
    .description("Suspend a provider-managed execution machine")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (target: string, opts: MachineListCommandOptions) => {
        const sdk = createCliBbSdk(getUrl());
        const hostId = await resolveMachineHostId({
          serverUrl: getUrl(),
          target,
        });
        const requested = await sdk.hosts.experimental_suspend({ hostId });
        const result = await waitForMachineLifecycle({
          host: requested,
          targetPhase: "suspended",
          getHost: () => sdk.hosts.get({ hostId }),
        });
        if (outputJson(opts, result)) return;
        console.log(`Machine ${hostId} suspended`);
      }),
    );

  machine
    .command("resume <id-or-name>")
    .description("Resume a suspended provider-managed execution machine")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (target: string, opts: MachineListCommandOptions) => {
        const sdk = createCliBbSdk(getUrl());
        const hostId = await resolveMachineHostId({
          serverUrl: getUrl(),
          target,
        });
        const requested = await sdk.hosts.experimental_resume({ hostId });
        const result = await waitForMachineLifecycle({
          host: requested,
          targetPhase: "active",
          getHost: () => sdk.hosts.get({ hostId }),
        });
        if (outputJson(opts, result)) return;
        console.log(`Machine ${hostId} resumed`);
      }),
    );

  machine
    .command("retry-cleanup <id-or-name>")
    .description("Retry a failed provider teardown immediately")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (target: string, opts: MachineListCommandOptions) => {
        const sdk = createCliBbSdk(getUrl());
        const hostId = await resolveMachineHostId({
          serverUrl: getUrl(),
          target,
        });
        const result = await sdk.hosts.experimental_retryCleanup({ hostId });
        reportOperation(opts, result, {
          complete: `Machine ${hostId} removed`,
          inProgress: `Machine ${hostId} is still being removed; check progress with bb machine show ${hostId}`,
        });
      }),
    );

  const providerCli = machine
    .command("provider-cli")
    .description("Inspect and install provider CLIs on a machine");
  providerCli
    .command("status <id-or-name>")
    .description("Show registered provider CLI installation/update status")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (target: string, opts: MachineListCommandOptions) => {
        const sdk = createCliBbSdk(getUrl());
        const hostId = await resolveMachineHostId({
          serverUrl: getUrl(),
          target,
        });
        const result = await sdk.hosts.providerCliStatus({
          hostId,
          refresh: true,
        });
        if (outputJson(opts, result)) return;
        if (!Object.keys(result).length) console.log("No provider CLIs found");
        for (const [id, cli] of Object.entries(result)) {
          printRow(
            id,
            cli.displayName,
            cli.installed
              ? (cli.currentVersion ?? "installed")
              : "not installed",
            cli.versionUnsupported ? "unsupported" : null,
            cli.minimumSupportedVersion &&
              "minimum " + cli.minimumSupportedVersion,
            cli.latestVersion && "latest " + cli.latestVersion,
            cli.needsUpdate ? "update available" : null,
            cli.executablePath,
          );
        }
      }),
    );
  providerCli
    .command("install <id-or-name> <provider>")
    .description("Install or update a registered provider CLI by provider ID")
    .option("--action <action>", "Action: install or update", "install")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          target: string,
          provider: string,
          opts: MachineProviderInstallOptions,
        ) => {
          if (opts.action !== "install" && opts.action !== "update") {
            throw new Error("--action must be install or update.");
          }
          const sdk = createCliBbSdk(getUrl());
          const hostId = await resolveMachineHostId({
            serverUrl: getUrl(),
            target,
          });
          const events = await sdk.hosts.installProviderCli({
            hostId,
            provider: parseProviderCliKey(provider),
            actionKind: opts.action,
          });
          const failure = providerCliInstallFailure(events);
          reportCommandResult(opts, events, {
            text: events.map((event) => JSON.stringify(event)),
            failure:
              failure === null
                ? null
                : {
                    message: failure,
                    code: "provider_cli_install_failed",
                    hint: null,
                  },
          });
        },
      ),
    );
}

export function formatMachineOs(os: Host["os"]): string {
  if (os === null) return "";
  return [os.name ?? os.id ?? os.family, os.version]
    .filter((part) => part !== null)
    .join(" ");
}

function printMachineTable(hosts: Host[], serverHostId: string | null): void {
  const now = Date.now();
  const rows = hosts.map((host) => [
    host.name,
    host.id === serverHostId ? "server" : "",
    host.id,
    host.type,
    host.kind ?? "",
    formatMachineOs(host.os),
    host.status,
    host.route?.displayName ?? "",
    host.machineProviderId ?? "user-enrolled",
    formatMachineLastSeen(host.lastSeenAt, now),
  ]);
  printBorderlessTable(
    {
      head: [
        "Name",
        "Role",
        "ID",
        "Type",
        "Kind",
        "OS",
        "Status",
        "Route",
        "Provider",
        "Last seen",
      ],
      colWidths: columnWidths(rows, [4, 4, 2, 4, 4, 2, 6, 5, 8, 9]),
      trimTrailingWhitespace: true,
    },
    rows,
  );
}

function printMachineRecoveryHints(hosts: readonly Host[]): void {
  for (const host of hosts) {
    const teardown = host.lifecycle.teardown;
    if (teardown?.needsRecovery !== true) continue;
    const blocker = teardown.blockedByEnvironmentId;
    console.log(
      blocker === null
        ? `\n${host.name} (${host.id}): ${host.lifecycle.message ?? "Needs recovery."} Inspect the machine, then run bb machine retry-cleanup ${host.id}.`
        : `\n${host.name} (${host.id}): waiting on environment ${blocker}, whose cleanup needs recovery. Inspect its folder, then run bb environment cleanup ${blocker} --recover.`,
    );
  }
}
