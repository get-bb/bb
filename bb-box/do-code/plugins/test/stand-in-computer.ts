import { join, resolve } from "node:path";
import { definePlugin } from "@do-code/plugin";
import type { TrustedServerApi } from "@do-code/plugin/trusted";
import { localSandbox } from "@do-code/sandbox/testing";
import { machines } from "../machines/contract.ts";
import { DIRECT_SANDBOX } from "../machines/providers.ts";

/** The connector tests name in `DOCODE_SANDBOX`: no deployment has it. */
export const STAND_IN = "stand-in";
/** The same, said to have no real programs: for what holds back where there are none. */
export const STAND_IN_BARE = "stand-in-bare";

/**
 * In tests, a computer reached through Machines (bb box's `apps/machines`), played by a folder
 * on this computer (`DOCODE_LOCAL_MACHINES`, else the deployment's data), worked on as it is
 * through the `Sandbox` seam. Every test deployment has it (`helpers.ts`).
 */
export const standInComputerPlugin = definePlugin({
  manifest: {
    id: "machines-stand-in",
    name: "A stand-in computer",
    description: "A folder on this computer, for tests.",
    requires: ["machines"],
    core: true,
  },
  server(bb: TrustedServerApi) {
    const root = resolve(
      bb.env.DOCODE_LOCAL_MACHINES ?? join(bb.env.DOCODE_DATA_DIR ?? ".data", "machines"),
    );
    const open = (key: string) =>
      localSandbox({
        home: join(root, key.replace(/[^A-Za-z0-9_.-]/g, "_")),
        id: `${STAND_IN}:${key}`,
      });
    bb.add(machines.connector, {
      id: STAND_IN,
      label: "A computer",
      description: "A folder on this computer, standing in for a computer in tests.",
      traits: DIRECT_SANDBOX,
      realPrograms: true,
      open,
    });
    bb.add(machines.connector, {
      id: STAND_IN_BARE,
      label: "A computer with no real programs",
      description: "The stand-in, said to have no git, package manager or compiler.",
      traits: DIRECT_SANDBOX,
      realPrograms: false,
      lacks: () => (bb.env.DOCODE_SANDBOX === STAND_IN_BARE ? undefined : "is for one test"),
      open,
    });
  },
});
