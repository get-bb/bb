import { readBbAppRuntimeFile } from "@bb/config/app-runtime-file";
import { isLoopbackHostname } from "@bb/config/loopback";
import {
  detectLocalServerServicePlatform,
  inspectServerService,
  installServerService,
  ServerServiceUnsupportedError,
  type ServerServiceCommandRunner,
  type ServerServiceInspection,
  type ServerServicePlatform,
} from "@bb/config/server-service";
import type {
  SystemServerServiceInstallResult,
  SystemServerServiceStatus,
} from "@bb/server-contract";
import { ApiError } from "../../errors.js";

const LAUNCHER_STOP_DELAY_MS = 500;

export interface ServerServiceService {
  getStatus(): Promise<SystemServerServiceStatus>;
  install(): Promise<SystemServerServiceInstallResult>;
}

export interface CreateServerServiceServiceArgs {
  dataDir: string;
  detectHost?: () => Promise<ServerServicePlatform>;
  env: NodeJS.ProcessEnv;
  hostDaemonPort: number;
  launcherPid: number;
  run?: ServerServiceCommandRunner;
  serverBindHost: string;
  serverPort: number;
  stopLauncher: (pid: number) => void;
}

function toStatus(
  inspection: ServerServiceInspection,
): SystemServerServiceStatus {
  return {
    serviceFile: inspection.unit?.file ?? null,
    state: inspection.state,
    unsupportedReason: inspection.unsupportedReason,
  };
}

export function createServerServiceService(
  args: CreateServerServiceServiceArgs,
): ServerServiceService {
  const detectHost = args.detectHost ?? detectLocalServerServicePlatform;
  const runner = args.run === undefined ? {} : { run: args.run };
  const inspect = async (): Promise<ServerServiceInspection> =>
    inspectServerService({
      dataDir: args.dataDir,
      env: args.env,
      host: await detectHost(),
      ...runner,
    });

  return {
    async getStatus() {
      return toStatus(await inspect());
    },
    async install() {
      const host = await detectHost();
      try {
        await installServerService({
          dataDir: args.dataDir,
          env: args.env,
          host,
          hostDaemonPort: args.hostDaemonPort,
          ...runner,
          serverBindHost: isLoopbackHostname(args.serverBindHost)
            ? null
            : args.serverBindHost,
          serverPort: args.serverPort,
        });
      } catch (error) {
        if (error instanceof ServerServiceUnsupportedError) {
          throw new ApiError(409, "server_service_unsupported", error.message);
        }
        throw error;
      }
      const runtime = await readBbAppRuntimeFile(args.dataDir);
      const handoff =
        runtime !== null && runtime.pid === args.launcherPid
          ? "restarting"
          : "restart-required";
      if (handoff === "restarting") {
        setTimeout(() => {
          args.stopLauncher(args.launcherPid);
        }, LAUNCHER_STOP_DELAY_MS);
      }
      return { handoff, status: toStatus(await inspect()) };
    },
  };
}
