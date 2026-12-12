import { outputJson, reportCommandResult } from "../command-result.js";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { open, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Command } from "commander";
import { formatServerDataSize } from "@bb/domain";
import {
  deleteOldServerCopy,
  readServerMovedFile,
  removeServerConnectHoldFile,
  SERVER_CONNECT_HOLD_FILE_NAME,
} from "@bb/server-archive";
import type { ServerMoveStatus } from "@bb/server-contract";
import { action, CliExitError } from "../action.js";
import { createCliBbSdk } from "../client.js";
import { resolveBbCliVersion } from "../version.js";
import { confirmDestructiveAction } from "./helpers.js";
import { resolveMachineHostId } from "./machine.js";
import { registerServerAccessCommands } from "./server-access.js";
import {
  importServerArchive,
  isDefaultDataDir,
  probeMovedServer,
  resolveLocalDataDir,
  unlockServerCopy,
} from "./server-local.js";
import {
  findLocalMachineServiceFile,
  formatMachineServiceRemoval,
  installMachineService,
} from "./server-machine-service.js";
import {
  installServerService,
  readServerServiceStatus,
  uninstallServerService,
} from "./server-service.js";
import {
  blockedStartItems,
  callServerMoveRoute,
  existingDataGuidance,
  followServerMove,
  formatServerMoveFailure,
  formatServerMovedMessage,
  formatServerMoveRecoveryExit,
  missingAddressGuidance,
  printServerMoveCheck,
  printServerMoveCheckItems,
  printServerMoveRecovery,
  printServerMoveStatus,
  printServerMoveStatusResponse,
  SERVER_MOVE_RECOVERY_EXIT_CODE,
  serverMoveAbandonWarning,
} from "./server-move.js";

interface JsonCommandOptions {
  json?: boolean;
}

interface ServerMoveCommandOptions extends JsonCommandOptions {
  to?: string;
  address?: string;
  check?: boolean;
  archiveExistingData?: boolean;
  yes?: boolean;
}

interface ServerMoveCancelCommandOptions extends JsonCommandOptions {
  yes?: boolean;
}

interface ServerExportCommandOptions extends JsonCommandOptions {
  out: string;
}

interface LocalServerCommandOptions extends JsonCommandOptions {
  dataDir?: string;
  yes?: boolean;
}

interface InstallServiceCommandOptions extends LocalServerCommandOptions {
  hostDaemonPort?: string;
  serverBindHost?: string;
  serverPort?: string;
}

function parseServicePort(
  flag: string,
  value: string | undefined,
): number | null {
  if (value === undefined) return null;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new CliExitError(`${flag} must be a port number, got ${value}.`, 2);
  }
  return port;
}

function parseServiceBindHost(value: string | undefined): string | null {
  if (value === undefined) return null;
  if (value !== "127.0.0.1" && value !== "0.0.0.0") {
    throw new CliExitError(
      `--server-bind-host must be 127.0.0.1 or 0.0.0.0, got ${value}.`,
      2,
    );
  }
  return value;
}

interface UnlockCommandOptions extends LocalServerCommandOptions {
  force?: boolean;
}

const SERVER_EXPORT_UNENCRYPTED_WARNING =
  "This export is not encrypted and holds the server's credentials and plugin secrets. Keep it private; bb wrote it with mode 0600.";

function startServerHint(dataDir: string): string {
  return isDefaultDataDir(dataDir)
    ? "npx bb-app or the desktop app"
    : `npx bb-app --data-dir ${dataDir}`;
}

function allowConnectCommand(dataDir: string): string {
  return isDefaultDataDir(dataDir)
    ? "bb server allow-connect"
    : `bb server allow-connect --data-dir ${dataDir}`;
}

const STOPPED_FOLLOWING_MESSAGE =
  "Stopped following; the move continues. Run bb server move status to check on it or bb server move cancel to cancel it.";

function parseAddress(address: string | undefined): string | null {
  if (address === undefined) return null;
  const trimmed = address.trim();
  if (trimmed.length === 0) throw new Error("--address must not be empty.");
  return trimmed;
}

async function assertWritableOutPath(outPath: string): Promise<void> {
  const parent = dirname(outPath);
  const parentStats = await stat(parent).catch(() => null);
  if (parentStats === null || !parentStats.isDirectory()) {
    throw new Error(`Directory ${parent} does not exist.`);
  }
  const existing = await stat(outPath).catch(() => null);
  if (existing?.isDirectory() === true) {
    throw new Error(`${outPath} is a directory.`);
  }
}

async function writeExportFile(args: {
  body: ReadableStream<Uint8Array>;
  outPath: string;
  expectedSha256: string;
}): Promise<number> {
  const { outPath } = args;
  const tempPath = join(
    dirname(outPath),
    `.${basename(outPath)}.${randomBytes(6).toString("hex")}.tmp`,
  );
  const hash = createHash("sha256");
  async function* chunks(): AsyncGenerator<Uint8Array> {
    const reader = args.body.getReader();
    try {
      for (;;) {
        const result = await reader.read();
        if (result.done) return;
        hash.update(result.value);
        yield result.value;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }
  const file = await open(tempPath, "wx", 0o600).catch(async (error) => {
    await args.body.cancel().catch(() => undefined);
    throw error;
  });
  try {
    const destination = file.createWriteStream();
    const closed = new Promise<void>((resolve) =>
      destination.once("close", resolve),
    );
    try {
      await pipeline(chunks, destination);
    } finally {
      await closed;
    }
    if (hash.digest("hex") !== args.expectedSha256) {
      throw new Error(
        `The downloaded export does not match the SHA-256 digest the server sent, so ${outPath} was not written. Try the export again.`,
      );
    }
    await rename(tempPath, outPath);
  } catch (error) {
    await file.close();
    await rm(tempPath, { force: true });
    throw error;
  }
  return (await stat(outPath)).size;
}

async function withSigint<T>(
  run: (signal: AbortSignal) => Promise<T>,
  stoppedMessage: string,
): Promise<T> {
  const controller = new AbortController();
  const cancel = (): void => controller.abort();
  process.once("SIGINT", cancel);
  try {
    return await run(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) {
      throw new CliExitError(stoppedMessage, 130);
    }
    throw error;
  } finally {
    process.off("SIGINT", cancel);
  }
}

async function runServerMove(
  getUrl: () => string,
  opts: ServerMoveCommandOptions,
): Promise<void> {
  if (opts.to === undefined || opts.to.trim().length === 0) {
    throw new Error(
      "Pass --to <machine> with the ID or name of the machine that should run the server. Run bb server move status to check on a move in progress.",
    );
  }
  const serverUrl = parseAddress(opts.address);
  const sdk = createCliBbSdk(getUrl());
  const targetHostId = await resolveMachineHostId({
    serverUrl: getUrl(),
    target: opts.to,
  });
  const check = await callServerMoveRoute(() =>
    sdk.experimental_server.checkMove({ targetHostId, serverUrl }),
  );
  const stopAtCheck = (message: string): never => {
    outputJson(opts, check);
    throw new CliExitError(message, 1);
  };
  if (!opts.json) printServerMoveCheck(check);
  if (check.requiresServerUrl && serverUrl === null) {
    stopAtCheck(missingAddressGuidance(check));
  }
  if (!check.canMove) {
    stopAtCheck(
      `The server can't move to ${check.targetHostName} yet. Resolve the blockers above and try again.`,
    );
  }
  if (opts.check) {
    if (!outputJson(opts, check)) {
      console.log(`The server can move to ${check.targetHostName}.`);
      if (check.existingTargetServerData !== null) {
        console.log(existingDataGuidance(check));
      }
    }
    return;
  }
  if (check.existingTargetServerData !== null && !opts.archiveExistingData) {
    stopAtCheck(existingDataGuidance(check));
  }
  if (
    !opts.yes &&
    !(await confirmDestructiveAction(
      `Stop all running work and move the bb server to ${check.targetHostName}?`,
    ))
  ) {
    return;
  }
  let started: ServerMoveStatus;
  try {
    started = await callServerMoveRoute(() =>
      sdk.experimental_server.startMove({
        targetHostId,
        serverUrl,
        stopRunningWork: true,
        archiveExistingTargetServerData: opts.archiveExistingData === true,
      }),
    );
  } catch (error) {
    const items = blockedStartItems(error);
    if (items !== null && !opts.json) printServerMoveCheckItems(items);
    throw error;
  }
  const outcome = await withSigint(
    (signal) =>
      followServerMove({
        sdk,
        initial: started,
        signal,
        report: (line) => console.error(line),
      }),
    STOPPED_FOLLOWING_MESSAGE,
  );
  reportCommandResult(opts, outcome.status, {
    text: () => {
      if (outcome.kind === "recovery") printServerMoveRecovery(outcome.status);
      else if (outcome.kind !== "ended") {
        console.log(formatServerMovedMessage(outcome.status));
      }
    },
    failure:
      outcome.kind === "recovery"
        ? {
            message: formatServerMoveRecoveryExit(outcome.status),
            code: "server_move_recovery_required",
            hint: null,
            exitCode: SERVER_MOVE_RECOVERY_EXIT_CODE,
          }
        : outcome.kind === "ended"
          ? {
              message: formatServerMoveFailure(outcome.status),
              code: "server_move_failed",
              hint: null,
            }
          : null,
  });
}

export function registerServerCommands(
  program: Command,
  getUrl: () => string,
): void {
  const server = program
    .command("server")
    .description(
      "Manage how devices reach the bb server, and move, export, or import it",
    );
  registerServerAccessCommands(server, getUrl);

  const move = server
    .command("move")
    .description("Move the bb server to another machine (experimental)")
    .option("--to <machine>", "Machine ID or name that should run the server")
    .option(
      "--address <url>",
      "Address machines and apps use to reach the new server (direct-address setups)",
    )
    .option("--check", "Print the checklist without moving")
    .option(
      "--archive-existing-data",
      "Move existing bb server data on the target aside before the move",
    )
    .option("--yes", "Skip the confirmation prompt")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: ServerMoveCommandOptions) =>
        runServerMove(getUrl, opts),
      ),
    );

  move
    .command("status")
    .description("Show the server move in progress or the last completed move")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: JsonCommandOptions) => {
        const response =
          await createCliBbSdk(getUrl()).experimental_server.moveStatus();
        if (!outputJson(opts, response)) {
          printServerMoveStatusResponse(response);
        }
        if (response.move?.state === "recovery_required") {
          throw new CliExitError(
            formatServerMoveRecoveryExit(response.move),
            SERVER_MOVE_RECOVERY_EXIT_CODE,
          );
        }
      }),
    );

  move
    .command("cancel")
    .description(
      "Cancel the server move before the switch starts, or abandon a move that needs recovery",
    )
    .option(
      "--yes",
      "Skip the confirmation before abandoning a move that needs recovery",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: ServerMoveCancelCommandOptions) => {
        const sdk = createCliBbSdk(getUrl());
        const { move: current } = await sdk.experimental_server.moveStatus();
        if (current?.state === "recovery_required") {
          for (const line of serverMoveAbandonWarning(current)) {
            console.error(line);
          }
          if (
            !opts.yes &&
            !(await confirmDestructiveAction(
              `Abandon the server move to ${current.targetHostName}?`,
            ))
          ) {
            return;
          }
        }
        const status = await sdk.experimental_server.cancelMove();
        reportCommandResult(opts, status, {
          text: () => {
            if (status.state !== "cancelled") {
              printServerMoveStatus(status);
              return;
            }
            console.log(
              status.error?.step === "switch"
                ? `Abandoned the server move to ${status.targetHostName}. The server stays on this computer.`
                : `Cancelled the server move to ${status.targetHostName}. The server stays where it is.`,
            );
          },
          failure: null,
        });
      }),
    );

  server
    .command("export")
    .description("Export the bb server's data to an archive")
    .requiredOption("--out <file>", "Write the archive to this file")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: ServerExportCommandOptions) => {
        const outPath = resolve(opts.out);
        await assertWritableOutPath(outPath);
        const exported = await withSigint(async (signal) => {
          const response = await callServerMoveRoute(() =>
            createCliBbSdk(getUrl()).experimental_server.export({ signal }),
          );
          const sizeBytes = await writeExportFile({
            body: response.body,
            outPath,
            expectedSha256: response.sha256,
          });
          return { sizeBytes, sha256: response.sha256 };
        }, "Stopped the export.");
        const result = {
          path: outPath,
          sizeBytes: exported.sizeBytes,
          sha256: exported.sha256,
          warning: SERVER_EXPORT_UNENCRYPTED_WARNING,
        };
        if (outputJson(opts, result)) return;
        console.log(
          `Exported the bb server to ${outPath} (${formatServerDataSize(exported.sizeBytes)})`,
        );
        console.error(SERVER_EXPORT_UNENCRYPTED_WARNING);
      }),
    );

  server
    .command("import <file>")
    .description(
      "Install an export into a local data directory (does not call a server)",
    )
    .option(
      "--data-dir <dir>",
      "Data directory to import into (default: BB_DATA_DIR or ~/.bb)",
    )
    .option("--yes", "Skip the confirmation prompt")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (file: string, opts: LocalServerCommandOptions) => {
        const dataDir = resolveLocalDataDir(opts.dataDir);
        const result = await importServerArchive({
          archivePath: resolve(file),
          dataDir,
          confirm: (message) =>
            opts.yes
              ? Promise.resolve(true)
              : confirmDestructiveAction(message),
          now: () => Date.now(),
          cliVersion: resolveBbCliVersion(),
        });
        if (result === null) return;
        if (outputJson(opts, result)) return;
        if (result.rolledBackInterruptedImport) {
          console.log(`Rolled back an interrupted import in ${dataDir}.`);
        }
        console.log(
          `Imported the bb server into ${dataDir} (${String(result.importedEntries.length)} files from ${result.sourceDataDir}, exported by bb ${result.bbVersion}).`,
        );
        console.log("");
        console.log(
          "Stop the original bb server before you start this one. Two servers holding the same bb connect credential take each other's tunnel.",
        );
        console.log(
          `bb connect stays off in this copy until you run ${allowConnectCommand(dataDir)}.`,
        );
        console.log(`Then start it with ${startServerHint(dataDir)}.`);
      }),
    );

  server
    .command("unlock")
    .description(
      "Let an old server copy left by a move start again (does not call a server)",
    )
    .option(
      "--data-dir <dir>",
      "Data directory of the old server copy (default: BB_DATA_DIR or ~/.bb)",
    )
    .option(
      "--force",
      "Unlock even when the new server still answers at its address",
    )
    .option("--yes", "Skip the confirmation prompt")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: UnlockCommandOptions) => {
        const dataDir = resolveLocalDataDir(opts.dataDir);
        const lock = await readServerMovedFile(dataDir);
        if (lock === null) {
          const result = { dataDir, unlocked: false, removedConfigKeys: [] };
          if (!outputJson(opts, result)) {
            console.log(`${dataDir} is not locked by a server move.`);
          }
          return;
        }
        if (lock.oldCopyEntries.length === 0) {
          throw new Error(
            `The old server copy in ${dataDir} was deleted, so there is nothing to unlock. Unlocking would start an empty bb server.`,
          );
        }
        const serviceFile = await findLocalMachineServiceFile(dataDir);
        if (serviceFile !== null) {
          throw new Error(
            `A background service (${serviceFile}) runs this computer as a machine from ${dataDir}. Unlocking would start a second host daemon on the same data. Remove the service first: ${formatMachineServiceRemoval(serviceFile)}`,
          );
        }
        if (!opts.force) {
          const probe = await probeMovedServer({ dataDir, lock });
          if (probe.kind === "running") {
            throw new Error(
              `The server at ${lock.serverUrl} is running. Unlocking now would run two servers with the same data and bb connect credential. Stop it first, or pass --force.`,
            );
          }
          if (probe.kind === "unconfirmed") {
            console.error(
              `Couldn't confirm whether the server at ${lock.serverUrl} is running (HTTP ${String(probe.status)}). Make sure it is stopped before this old copy starts.`,
            );
          }
        }
        console.error(
          `This bb server moved to ${lock.toHostName} (${lock.serverUrl}) on ${new Date(lock.movedAt).toLocaleString()}.`,
        );
        console.error(
          `Unlocking starts this old copy again. Everything since the move is lost here: threads, settings, and plugin data changed on ${lock.toHostName} stay there.`,
        );
        console.error(
          `Stop the bb server on ${lock.toHostName} first. Two servers holding the same bb connect credential take each other's tunnel.`,
        );
        if (
          !opts.yes &&
          !(await confirmDestructiveAction(
            `Unlock the old bb server copy in ${dataDir}?`,
          ))
        ) {
          return;
        }
        const removedConfigKeys = await unlockServerCopy(dataDir);
        if (outputJson(opts, { dataDir, unlocked: true, removedConfigKeys }))
          return;
        if (removedConfigKeys.length > 0) {
          console.log(
            `Removed the new server's address from ${join(dataDir, "config.json")} (${removedConfigKeys.join(", ")}).`,
          );
        }
        console.log(
          `Unlocked ${dataDir}. bb on this computer starts the old server again within a few seconds; if bb isn't running, start it with ${startServerHint(dataDir)}.`,
        );
      }),
    );

  server
    .command("install-machine-service")
    .description(
      "Keep this computer connected as a machine with a background service after its server moved away",
    )
    .option(
      "--data-dir <dir>",
      "Data directory the server moved away from (default: BB_DATA_DIR or ~/.bb)",
    )
    .option("--yes", "Skip the confirmation prompt")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: LocalServerCommandOptions) => {
        const result = await installMachineService({
          confirm: (message) =>
            opts.yes
              ? Promise.resolve(true)
              : confirmDestructiveAction(message),
          dataDir: resolveLocalDataDir(opts.dataDir),
          installerOutput: opts.json ? "stderr" : "stdout",
          report: (line) => console.error(line),
        });
        if (result === null) return;
        if (outputJson(opts, result)) return;
        console.log(
          `This computer now stays connected to ${result.toHostName} as a machine, even when bb is closed. The service updates bb whenever the server does.`,
        );
      }),
    );

  server
    .command("install-service")
    .description(
      "Run this bb server as a background service that starts at login or boot and restarts if it stops",
    )
    .option(
      "--data-dir <dir>",
      "Data directory of the bb server (default: BB_DATA_DIR or ~/.bb)",
    )
    .option(
      "--server-port <port>",
      "Port the service's server listens on (default: the running bb's port, else bb's configured port)",
    )
    .option(
      "--server-bind-host <host>",
      "Listener host: 127.0.0.1 (default) or 0.0.0.0",
    )
    .option(
      "--host-daemon-port <port>",
      "Port the service's host daemon listens on (default: BB_HOST_DAEMON_PORT, else bb's default)",
    )
    .option("--yes", "Skip the confirmation prompt")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: InstallServiceCommandOptions) => {
        const result = await installServerService({
          confirm: (message) =>
            opts.yes
              ? Promise.resolve(true)
              : confirmDestructiveAction(message),
          dataDir: resolveLocalDataDir(opts.dataDir),
          env: process.env,
          report: (line) => console.error(line),
          serverBindHost: parseServiceBindHost(opts.serverBindHost),
          hostDaemonPort:
            opts.hostDaemonPort === undefined
              ? parseServicePort(
                  "BB_HOST_DAEMON_PORT",
                  process.env.BB_HOST_DAEMON_PORT,
                )
              : parseServicePort("--host-daemon-port", opts.hostDaemonPort),
          serverPort: parseServicePort("--server-port", opts.serverPort),
        });
        if (result === null) return;
        const lines = result.started
          ? [
              `bb now runs as a background service at ${result.serverUrl}. It starts when you log in${process.platform === "linux" ? " (or when this machine boots)" : ""} and restarts if it stops.`,
            ]
          : [];
        if (result.lingerEnabled === false) {
          lines.push(
            "bb could not turn on lingering for your user, so the service starts at your first login after a reboot instead of at boot. Run: sudo loginctl enable-linger $USER",
          );
        }
        reportCommandResult(opts, result, {
          text: lines,
          failure: result.started
            ? null
            : {
                code: "server_service_not_answering",
                hint: `See ${result.logFile}.`,
                message:
                  "Installed the background service, but bb did not answer within 2 minutes.",
              },
        });
      }),
    );

  server
    .command("uninstall-service")
    .description(
      "Stop and remove the background service that runs this bb server",
    )
    .option(
      "--data-dir <dir>",
      "Data directory of the bb server (default: BB_DATA_DIR or ~/.bb)",
    )
    .option("--yes", "Skip the confirmation prompt")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: LocalServerCommandOptions) => {
        const result = await uninstallServerService({
          confirm: (message) =>
            opts.yes
              ? Promise.resolve(true)
              : confirmDestructiveAction(message),
          dataDir: resolveLocalDataDir(opts.dataDir),
          env: process.env,
          report: (line) => console.error(line),
        });
        if (result === null) return;
        if (outputJson(opts, result)) return;
        console.log(
          result.removed
            ? `Removed the background service ${result.serviceFile ?? ""}. bb stopped; open the desktop app or run bb-app to start it again.`
            : `${result.dataDir} has no background service.`,
        );
      }),
    );

  server
    .command("service-status")
    .description("Show whether a background service runs this bb server")
    .option(
      "--data-dir <dir>",
      "Data directory of the bb server (default: BB_DATA_DIR or ~/.bb)",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: LocalServerCommandOptions) => {
        const status = await readServerServiceStatus({
          dataDir: resolveLocalDataDir(opts.dataDir),
          env: process.env,
        });
        if (outputJson(opts, status)) return;
        if (!status.installed) {
          console.log(
            status.unsupportedReason ??
              `No background service runs bb for ${status.dataDir}. Install one with bb server install-service.`,
          );
          return;
        }
        console.log(`service  ${status.serviceFile ?? ""}`);
        console.log(`state    ${status.state ?? "unknown"}`);
        console.log(
          `server   ${status.serverUrl ?? "not running"}${status.serverUrl !== null && !status.serverAnswering ? " (not answering)" : ""}`,
        );
        console.log(`log      ${status.logFile}`);
      }),
    );

  server
    .command("allow-connect")
    .description(
      "Let bb account and bb connect start from an imported server copy (does not call a server)",
    )
    .option(
      "--data-dir <dir>",
      "Data directory of the imported server (default: BB_DATA_DIR or ~/.bb)",
    )
    .option("--yes", "Skip the confirmation prompt")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: LocalServerCommandOptions) => {
        const dataDir = resolveLocalDataDir(opts.dataDir);
        if (!existsSync(join(dataDir, SERVER_CONNECT_HOLD_FILE_NAME))) {
          if (!outputJson(opts, { dataDir, connectHoldRemoved: false })) {
            console.log(`${dataDir} has no bb connect hold.`);
          }
          return;
        }
        console.error(
          "Stop the original bb server first. Two servers holding the same bb account credential take each other's tunnel and spend the same hosted quota.",
        );
        if (
          !opts.yes &&
          !(await confirmDestructiveAction(
            `Let bb account and bb connect start from the imported bb server in ${dataDir}?`,
          ))
        ) {
          return;
        }
        const connectHoldRemoved = await removeServerConnectHoldFile(dataDir);
        if (outputJson(opts, { dataDir, connectHoldRemoved })) return;
        console.log(
          `Removed the bb connect hold from ${dataDir}. bb account and bb connect start the next time this server starts; restart bb if it's already running.`,
        );
      }),
    );

  const sweeps = server
    .command("sweeps")
    .description(
      "List background sweep items that keep failing, including those that need recovery",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: JsonCommandOptions) => {
        const response =
          await createCliBbSdk(getUrl()).experimental_server.sweepFailures();
        if (outputJson(opts, response)) return;
        if (response.failures.length === 0) {
          console.log("No sweep items are failing.");
          return;
        }
        for (const failure of response.failures) {
          const next = new Date(failure.retryAt).toISOString();
          const state = failure.needsRecovery
            ? `needs recovery, retrying hourly (next at ${next})`
            : `retrying at ${next}`;
          console.log(
            `${failure.sweep} ${failure.itemKey}: ${state} after ${String(failure.attempts)} attempts - ${failure.lastError}`,
          );
        }
        if (response.failures.some((failure) => failure.needsRecovery)) {
          console.log(
            "Fix the cause, then run bb server sweeps retry to run the items that need recovery on the next sweep with a fresh retry budget.",
          );
        }
      }),
    );

  sweeps
    .command("retry")
    .description(
      "Give every sweep item that needs recovery a fresh retry budget; they run on the next sweep",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: JsonCommandOptions) => {
        const response =
          await createCliBbSdk(
            getUrl(),
          ).experimental_server.retrySweepFailures();
        if (outputJson(opts, response)) return;
        console.log(
          response.retried === 0
            ? "No sweep items need recovery."
            : `${String(response.retried)} sweep item(s) will run on the next sweep.`,
        );
      }),
    );

  server
    .command("delete-old-copy")
    .description(
      "Delete the old server copy left by a move (does not call a server)",
    )
    .option(
      "--data-dir <dir>",
      "Data directory of the old server copy (default: BB_DATA_DIR or ~/.bb)",
    )
    .option("--yes", "Skip the confirmation prompt")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: LocalServerCommandOptions) => {
        const dataDir = resolveLocalDataDir(opts.dataDir);
        const lock = await readServerMovedFile(dataDir);
        if (lock === null || lock.oldCopyEntries.length === 0) {
          const result = { dataDir, deleted: false, deletedEntries: [] };
          if (!outputJson(opts, result)) {
            console.log(
              lock === null
                ? `No old server copy here: ${dataDir} is not locked by a server move.`
                : `The old server copy in ${dataDir} was already deleted.`,
            );
          }
          return;
        }
        if (
          !opts.yes &&
          !(await confirmDestructiveAction(
            `Delete the old bb server copy in ${dataDir} (${String(lock.oldCopyEntries.length)} entries)? The server now runs on ${lock.toHostName}; this cannot be undone.`,
          ))
        ) {
          return;
        }
        const result = await deleteOldServerCopy(dataDir, lock);
        if (outputJson(opts, result)) return;
        console.log(
          `Deleted the old bb server copy from ${dataDir} (${String(result.deletedEntries.length)} entries). This computer keeps running as a regular machine.`,
        );
      }),
    );
}
