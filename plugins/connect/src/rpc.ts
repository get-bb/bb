import type { Implementation } from "@get-bb/plugin";
import { ConnectListError } from "@bb/connect-client";
import type { Connect } from "./contract.js";
import type { ConnectTunnel } from "./tunnel.js";
import type { ConnectStatus } from "./types.js";
import { MachineCodeError } from "./machine-code.js";
import type { ShareHostResolver } from "./hosts.js";
import type { HostedConnectApi } from "./hosted.js";

async function rethrowErrorCode<T>(
  operation: () => Promise<T>,
  isCoded: (error: unknown) => error is { code: string },
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (isCoded(error)) throw new Error(error.code);
    throw error;
  }
}

export interface RemoteAccessSwitch {
  set(enabled: boolean): Promise<ConnectStatus>;
}

export function connectImplementation(args: {
  tunnel: ConnectTunnel;
  hosted: HostedConnectApi;
  hostResolver: ShareHostResolver;
  remoteAccess: RemoteAccessSwitch;
}): Implementation<typeof Connect> {
  const { tunnel, hosted, hostResolver, remoteAccess } = args;
  const identity = () => {
    const current = tunnel.getIdentity();
    if (current === null) {
      throw new ConnectListError(
        "not_paired",
        "this bb isn't signed in to a bb account — run `bb account login`",
      );
    }
    return current;
  };
  const requirePaired = () => {
    if (tunnel.getIdentity() === null) throw new MachineCodeError("not_paired");
  };
  return {
    async status() {
      return tunnel.refreshStatus();
    },
    async setRemoteAccess(args) {
      return remoteAccess.set(args.enabled);
    },
    async expose(args) {
      const host =
        args.hostId === undefined
          ? await hostResolver.serverHost()
          : await hostResolver.byId(args.hostId);
      return tunnel.expose(args.port, host);
    },
    async unexpose(args) {
      return tunnel.unexpose(
        args.port,
        args.hostId ?? (await hostResolver.serverHostId()),
      );
    },
    async unexposeAll(args) {
      return tunnel.unexposeAll(args.hostId);
    },
    async listShares() {
      return tunnel.listShares();
    },
    async listAccountServers() {
      return rethrowErrorCode(
        () => hosted.listAccountServers(identity()),
        (error) => error instanceof ConnectListError,
      );
    },
    async createDesktopSession() {
      return rethrowErrorCode(
        () => {
          identity();
          return hosted.createDesktopSession();
        },
        (error) => error instanceof ConnectListError,
      );
    },
    async createMachineCode() {
      return rethrowErrorCode(
        () => {
          requirePaired();
          return hosted.createMachineCode(AbortSignal.timeout(10_000));
        },
        (error) => error instanceof MachineCodeError,
      );
    },
    async lookupMachineCode(args) {
      return rethrowErrorCode(
        () => {
          requirePaired();
          return hosted.lookupMachineCode(
            args.code,
            AbortSignal.timeout(10_000),
          );
        },
        (error) => error instanceof MachineCodeError,
      );
    },
    async revokeMachine(args) {
      if (tunnel.getIdentity() === null) throw new Error("not_paired");
      await hosted.revokeMachine(args.machineId);
      return { ok: true };
    },
  };
}
