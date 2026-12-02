import { definePlugin } from "@do-code/plugin";
import type { TrustedServerApi } from "@do-code/plugin/trusted";
import { daytonaLink, daytonaSandbox } from "@do-code/sandbox/daytona";
import { type Config, readConfig } from "@do-code/server";
import type { MachineConnector } from "../machines/connector.ts";
import { machines } from "../machines/contract.ts";
import { DIRECT_SANDBOX, LINKED_SANDBOX } from "../machines/providers.ts";
import { type DaytonaConfig, daytonaSettings, readDaytonaConfig } from "./config.ts";

/**
 * Machines from Daytona: a full Linux machine at a provider, reached over HTTPS from either
 * runtime, through its API (`daytona`) or through the daemon started in it (`daytona-link`).
 * The machines plugin keeps the rules for both; this one only makes and drives them.
 */
export const daytonaMachinesPlugin = definePlugin({
  manifest: {
    id: "machines-daytona",
    name: "Machines from Daytona",
    description: "Sandboxes from Daytona, driven through its API or through the daemon in them.",
    requires: ["machines"],
    core: true,
  },
  server(bb: TrustedServerApi) {
    const config = readConfig(bb.env);
    const daytona = readDaytonaConfig(bb.env);
    bb.add(machines.connector, daytonaConnector(config, daytona));
    bb.add(machines.connector, daytonaLinkConnector(config, daytona));
  },
});

/** Daytona driven through its API: commands and files go through Daytona's own calls. */
export function daytonaConnector(config: Config, daytona: DaytonaConfig): MachineConnector {
  return {
    id: "daytona",
    label: "Daytona",
    description:
      "A full Linux machine from Daytona, with real programs. It stops when idle and starts again when needed.",
    traits: DIRECT_SANDBOX,
    realPrograms: true,
    lacks: () => {
      const made = daytonaSettings(daytona);
      return "lacks" in made ? made.lacks : undefined;
    },
    open: (key) => {
      const made = daytonaSettings(daytona);
      if ("lacks" in made) return undefined;
      return daytonaSandbox({ id: key, ...made.settings, network: config.sandboxNetwork });
    },
  };
}

/**
 * Daytona with the daemon in it. Offered only where the deployment names it, beside the direct
 * one: it needs an image with node and curl, and a server the sandbox can reach.
 */
export function daytonaLinkConnector(config: Config, daytona: DaytonaConfig): MachineConnector {
  const named =
    config.sandbox === "daytona-link" || config.sandboxKinds?.includes("daytona-link") === true;
  let made: ReturnType<typeof daytonaLink> | undefined;
  const client = () => {
    const settings = daytonaSettings(daytona);
    if ("lacks" in settings) throw new Error(`Daytona ${settings.lacks}`);
    return (made ??= daytonaLink(settings.settings));
  };
  return {
    id: "daytona-link",
    label: "Daytona sandbox",
    description:
      "A full Linux machine from Daytona, started for whoever asks and reached through the daemon it runs. It stops when idle and starts again when needed.",
    traits: LINKED_SANDBOX,
    lacks: () => {
      const settings = daytonaSettings(daytona);
      if ("lacks" in settings) return settings.lacks;
      if (config.baseUrl === undefined)
        return "needs DOCODE_BASE_URL, the address its daemon dials";
      return named
        ? undefined
        : "is offered only when DOCODE_SANDBOX or DOCODE_SANDBOX_KINDS names it";
    },
    create: (spec) => client().create(spec),
    start: (externalId, boot, lap) => client().start(externalId, boot, lap),
    stop: (externalId) => client().stop(externalId),
    destroy: (externalId) => client().destroy(externalId),
    status: (externalId) => client().status(externalId),
    used: (externalId) => client().used(externalId),
    daemonLog: (externalId) => client().daemonLog(externalId),
  };
}
