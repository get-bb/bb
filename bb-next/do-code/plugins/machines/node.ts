import { join, resolve } from "node:path";
import { definePlugin } from "@do-code/plugin";
import type { TrustedServerApi } from "@do-code/plugin/trusted";
import { localSandbox } from "@do-code/sandbox/local";
import { readConfig } from "@do-code/server";
import { machines } from "./contract.ts";
import { processConnector, stopProcessSandboxes } from "./process.ts";
import { DIRECT_SANDBOX } from "./providers.ts";

/**
 * The connectors that run on the server's own computer: this computer itself, as it is or as a
 * directory with a daemon in it. Loaded after the machines plugin, by the Node entry.
 */
export const nodeMachinesPlugin = definePlugin({
  manifest: {
    id: "machines-node",
    name: "Machines on this server",
    description: "This computer as a machine.",
    requires: ["machines"],
    core: true,
  },
  server(bb: TrustedServerApi) {
    const config = readConfig(bb.env);
    const root = resolve(
      bb.env.DOCODE_LOCAL_MACHINES ?? join(bb.env.DOCODE_DATA_DIR ?? ".data", "machines"),
    );
    const names = (id: string) =>
      config.sandbox === id || config.sandboxKinds?.includes(id) === true;
    const sandboxes = resolve(
      bb.env.DOCODE_PROCESS_MACHINES ?? join(bb.env.DOCODE_DATA_DIR ?? ".data", "sandboxes"),
    );
    bb.add(
      machines.connector,
      processConnector({
        root: sandboxes,
        ...(bb.env.DOCODE_DAEMON_PATH === undefined
          ? {}
          : { daemonPath: resolve(bb.env.DOCODE_DAEMON_PATH) }),
        named: names("process"),
      }),
    );
    // The daemons are processes of this server's, with nothing to dial once it has closed: they
    // end with the deployment. Only there, and not when a thread or a workspace is unloaded.
    if (bb.realm === "app") bb.onDispose(() => stopProcessSandboxes(sandboxes));
    bb.add(machines.connector, {
      id: "local",
      label: "This server",
      description:
        "The computer the server itself runs on, with whatever is installed there. It runs as the server: can read everyone's data, every thread's and the server's own keys included.",
      traits: DIRECT_SANDBOX,
      realPrograms: true,
      // Offered only where its owner asks for it: it isolates nothing.
      lacks: () =>
        names("local")
          ? undefined
          : "is offered only when DOCODE_SANDBOX or DOCODE_SANDBOX_KINDS names it",
      open: (key) =>
        localSandbox({
          home: join(root, key.replace(/[^A-Za-z0-9_.-]/g, "_")),
          id: `local:${key}`,
        }),
    });
  },
});
