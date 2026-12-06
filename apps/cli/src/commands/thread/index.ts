import { registerContextCommand } from "./context.js";
import { registerSessionStateCommands } from "./session-state.js";
import { Command } from "commander";
import { registerActionsCommands } from "./actions.js";
import { registerBackgroundTaskCommands } from "./background-tasks.js";
import { registerThreadEnvironmentCommands } from "./environments.js";
import { registerCountCommand } from "./count.js";
import { registerInteractionCommands } from "./interactions.js";
import { registerListCommand } from "./list.js";
import { registerOpenCommand } from "./open.js";
import { registerPaneCommand } from "./pane.js";
import { registerOrganizationCommands } from "./organization.js";
import { registerShowCommand } from "./show.js";
import { registerSpawnCommand } from "./spawn.js";
import { registerForkCommand } from "./fork.js";
import { registerTransferCommands } from "./transfer.js";
import { registerWaitCommand } from "./wait.js";
import { registerSubagentCommands } from "./subagents.js";

export function registerThreadCommands(
  program: Command,
  getUrl: () => string,
): void {
  const thread = program.command("thread").description("Manage threads");
  registerWaitCommand(thread, getUrl);
  registerSpawnCommand(thread, getUrl);
  registerForkCommand(thread, getUrl);
  registerListCommand(thread, getUrl);
  registerCountCommand(thread, getUrl);
  registerContextCommand(thread, getUrl);
  registerTransferCommands(thread, getUrl);
  registerSessionStateCommands(thread, getUrl);
  registerShowCommand(thread, getUrl);
  registerOpenCommand(thread, getUrl);
  registerPaneCommand(thread, getUrl);
  registerOrganizationCommands(thread, getUrl);
  registerActionsCommands(thread, getUrl);
  registerSubagentCommands(thread, getUrl);
  registerInteractionCommands(thread, getUrl);
  registerBackgroundTaskCommands(thread, getUrl);
  registerThreadEnvironmentCommands(thread, getUrl);
}
