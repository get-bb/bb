/**
 * Do Code with the Machines app beside it, for tests whose threads run commands: they run on the
 * server's own computer, whose home is a temporary folder (Machines starts its daemon with the
 * platform's `HOME`). The prober fixture (apps/machines/test) stands in for Computers settings.
 */
import {
  appsDir,
  type Person,
  type Running,
  tempDir,
} from "../../../platform/test/platform.ts";
import {
  machinesApp,
  online,
  proberApp,
  Via,
} from "../../machines/test/helpers.ts";
import { doCodeApp } from "./backend.ts";

/** The apps, and `env` with a temporary home for the server's computer. */
export const withComputer = (env: Record<string, string>) => ({
  apps: appsDir(doCodeApp, machinesApp, proberApp),
  env: { HOME: tempDir("home"), ...env },
});

/**
 * The server's computer once it is connected, as its owner sees it; shared with every member
 * when `shared`, for a test where a member runs a command.
 */
export async function serversComputer(
  platform: Running,
  owner: Person,
  workspace: string,
  shared = false,
) {
  const via = new Via(platform, owner, workspace);
  // Enrolled as Machines starts: given as long as a start may take on a loaded machine.
  const server = await online(via, (one) => one.server, false, 120_000);
  if (shared) await via.ok("update", { machine: server.id, shared: true });
  return server;
}
