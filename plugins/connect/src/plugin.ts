import {
  Agents,
  Background,
  Cli,
  Hosts,
  People,
  Server,
  Storage,
  System,
  Threads,
  ServerAccess,
} from "@get-bb/plugin";
import { Sharing } from "@get-bb/plugin/bb-only";
import { definePlugin } from "@get-bb/plugin/server";
import {
  createAccountClient,
  watchAccount,
  type AccountServices,
} from "bb-plugin-bb-account/src/client.js";
import { Account, AccountSetup } from "bb-plugin-bb-account/src/contract.js";
import { resolveDefaultConnectBaseUrl } from "@bb/connect-client";
import { registerConnectCli } from "./cli.js";
import { Connect } from "./contract.js";
import { GateMembersSync } from "./gate-members.js";
import { HostedConnectApi } from "./hosted.js";
import { ShareHostResolver } from "./hosts.js";
import {
  CredentialCopy,
  createCredentialCopyStore,
} from "./credential-copy.js";
import { resolveLocalCloudLoopbackUrl } from "./local-loopback.js";
import { connectImplementation, type RemoteAccessSwitch } from "./rpc.js";
import {
  createServerAccessCloud,
  createServerAccessRecheck,
  registerServerAccess,
} from "./server-access.js";
import { ShareRegistry } from "./shares.js";
import { ConnectTunnel } from "./tunnel.js";
import { REMOTE_ACTIVITY_INSTRUCTIONS_MS } from "./types.js";

export interface ConnectPluginOptions {
  accountRetryMinMs?: number;
}

export function createConnectPlugin(options: ConnectPluginOptions = {}) {
  return definePlugin({
    inject: [
      Agents,
      Background,
      Cli,
      Hosts,
      People,
      Server,
      ServerAccess,
      Sharing,
      Storage,
      System,
      Threads,
    ],
    optional: [Account, AccountSetup],
    provides: [Connect],
    settings: {
      remoteAccess: {
        type: "boolean",
        label: "Remote access",
        description:
          "Keep this bb reachable at its getbb.app address while it is signed in to your bb account. Turning it off keeps the account signed in.",
        default: true,
        live: true,
      },
      sendRemoteInstructions: {
        type: "boolean",
        label: "Tell agents about remote access",
        description:
          "When you use BB remotely, tell agents to share servers through Connect. Applies to new agent sessions.",
        default: true,
        live: true,
      },
    },
    apply(ctx) {
      let accountServices: AccountServices | null = null;
      ctx.inject([Account, AccountSetup], (child) => {
        accountServices = {
          account: child.bbAccount,
          setup: child.bbAccountSetup,
        };
        return () => {
          accountServices = null;
        };
      });
      const account = createAccountClient(() => accountServices);
      const hosted = new HostedConnectApi(account);
      const hostResolver = new ShareHostResolver(ctx);
      const getLoopbackBaseUrl = () =>
        resolveLocalCloudLoopbackUrl(
          tunnel.getIdentity()?.serverUrl,
          process.env.BB_DEV_APP_PORT,
        ) ?? ctx.server.loopbackBaseUrl;

      const shares = new ShareRegistry({
        kv: ctx.storage.kv,
        hosts: ctx.hosts,
        hostResolver,
        getLoopbackBaseUrl,
        getIdentity: () => tunnel.getIdentity(),
        log: ctx.log,
        onChange: () => {
          void connect.emit("changed", tunnel.status());
        },
      });
      const recheckServerAccess = createServerAccessRecheck(ctx.serverAccess);
      const members = new GateMembersSync({
        kv: ctx.storage.kv,
        serverId: () => tunnel.getIdentity()?.serverId ?? null,
        members: () => ctx.sharing.tunnelAccounts(),
        send: (next) => hosted.setMembers(next),
        log: ctx.log,
      });
      ctx.effect(() => () => members.stop());
      ctx.on("people/changed", () => void members.sync());
      let wasConnected = false;
      const tunnel = new ConnectTunnel({
        shares,
        readCredential: () => account.connectCredential(),
        confirmRefusedCredential: (credential) =>
          account.confirmRefusedCredential(credential),
        defaultBaseUrl: resolveDefaultConnectBaseUrl(process.env),
        enabled: ctx.settings.remoteAccess,
        getLoopbackBaseUrl,
        getTunnelMarker: () => ctx.server.tunnelMarker,
        log: ctx.log,
        onStatusChange: (status) => {
          void connect.emit("changed", status);
          recheckServerAccess(status);
          const isConnected = status.state === "connected";
          if (isConnected && !wasConnected) void members.sync({ force: true });
          wasConnected = isConnected;
        },
      });
      const remoteAccess: RemoteAccessSwitch = {
        async set(enabled) {
          await ctx.saveSettings({ remoteAccess: enabled });
          tunnel.setEnabled(enabled);
          return tunnel.refreshStatus();
        },
      };
      const connect = ctx.provide(
        Connect,
        connectImplementation({ tunnel, hosted, hostResolver, remoteAccess }),
      );

      ctx.on("hosts/deleted", ({ host }) => shares.pruneHost(host.id));
      ctx.onSettingsChange(() => tunnel.setEnabled(ctx.settings.remoteAccess));

      registerServerAccess(ctx, {
        cloud: createServerAccessCloud(hosted),
        status: () => tunnel.status(),
      });
      registerConnectCli({
        cli: ctx.cli,
        tunnel,
        account,
        hosted,
        hostResolver,
        remoteAccess,
      });

      ctx.on("agents/instructions", () => {
        if (!ctx.settings.sendRemoteInstructions) return null;
        const status = tunnel.status();
        if (!status.paired || !status.enabled || status.url === null) {
          return null;
        }
        const recent =
          status.remoteClients > 0 ||
          (status.lastRemoteActivityAt !== null &&
            Date.now() - status.lastRemoteActivityAt <
              REMOTE_ACTIVITY_INSTRUCTIONS_MS);
        if (!recent) return null;
        return (
          `The user is currently viewing this bb remotely at ${status.url}. ` +
          "Port shares work from a thread on any enrolled host: when you start an HTTP server they should see, run `bb connect expose <port>` from a host thread, or `bb connect expose <port> --host <machine>` from a thread without an environment. " +
          "For `bb connect shares`, `unexpose`, and `unexpose-all`, also pass `--host <machine>` from a thread without an environment. The command returns the public URL for that machine; give it to them as a markdown link because a localhost URL will not work remotely."
        );
      });

      const copy = new CredentialCopy({
        account,
        store: createCredentialCopyStore(ctx.storage.kv),
        log: ctx.log,
      });
      ctx.background.service("tunnel", async ({ signal }) => {
        await tunnel.start();
        await watchAccount(
          {
            account,
            log: ctx.log,
            onAccount: (next) => tunnel.setAccount(next),
            sync: (status) => copy.sync(status),
            ...(options.accountRetryMinMs === undefined
              ? {}
              : { retryMinMs: options.accountRetryMinMs }),
          },
          signal,
        );
        tunnel.stop();
      });
    },
  });
}
