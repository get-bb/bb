import { guardedFetch } from "@do-code/runtime";
import { justBashSandbox } from "@do-code/sandbox";
import type { Config } from "@do-code/server";
import type { ConnectorTraits, MachineConnector } from "./connector.ts";

/** The connector a computer paired by code comes through. It is named only to find it. */
export const PAIRED = "paired";
/** The setting that means having no machine at all. */
export const NONE = "none";

/** A sandbox the app drives through its provider's API. */
export const DIRECT_SANDBOX: ConnectorTraits & { transport: "direct" } = {
  provision: "api",
  lifecycle: "managed",
  state: "blank",
  transport: "direct",
};
/** A sandbox with the daemon in it. */
export const LINKED_SANDBOX: ConnectorTraits & { provision: "api"; transport: "link" } = {
  provision: "api",
  lifecycle: "managed",
  state: "blank",
  transport: "link",
};
/** Somebody's own computer. */
export const OWN_COMPUTER: ConnectorTraits & { provision: "enrolled"; transport: "link" } = {
  provision: "enrolled",
  lifecycle: "external",
  state: "lived-in",
  transport: "link",
};

/**
 * The connectors the machines plugin provides itself. The built-in shell keeps its files in the
 * database of the thread that uses it, so it needs no other service and is one thread's alone.
 * Machines at a provider come from plugins of their own (`machines-daytona`, say).
 */
export function portableConnectors(config: Config): MachineConnector[] {
  const connectors: MachineConnector[] = [
    {
      id: "just-bash",
      label: "Built-in shell",
      description:
        "A lightweight shell inside the server. It has the usual text tools and curl, but no real programs such as git, a package manager or a compiler.",
      traits: DIRECT_SANDBOX,
      perThread: true,
      realPrograms: false,
      open: (_key, actor) => {
        if (actor === null) return undefined;
        // This shell runs inside the server, so what it fetches leaves from the server's own
        // network. It may reach the public internet, over http or https, and nothing private.
        const fetcher = config.sandboxNetwork
          ? guardedFetch((input, init) => fetch(input, init), config.allowPrivateHosts, {
              allowHttp: true,
            })
          : undefined;
        return justBashSandbox({
          id: actor.name,
          database: actor.sql as never,
          ...(fetcher === undefined ? {} : { fetch: fetcher }),
        });
      },
    },
  ];
  return connectors;
}
