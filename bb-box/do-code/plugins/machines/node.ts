import { join, resolve } from "node:path";
import { definePlugin } from "@do-code/plugin";
import type { TrustedServerApi } from "@do-code/plugin/trusted";
import { readConfig } from "@do-code/server";
import { machines } from "./contract.ts";
import { processConnector, stopProcessSandboxes } from "./process.ts";

/**
 * The connector that runs on the server's own computer: a directory with a daemon in it. Loaded
 * after the machines plugin, by the Node entry.
 */
export const nodeMachinesPlugin = definePlugin({
  manifest: {
    id: "machines-node",
    name: "Machines on this server",
    description: "Directories on this computer as machines.",
    requires: ["machines"],
    core: true,
  },
  server(bb: TrustedServerApi) {
    const config = readConfig(bb.env);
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
  },
});
