import type { Hono } from "hono";
import type { AppDeps } from "../../types.js";
import { registerThreadActionRoutes } from "./actions.js";
import { registerThreadBackgroundTaskRoutes } from "./background-tasks.js";
import { registerThreadBaseRoutes } from "./base.js";
import { registerThreadDataRoutes } from "./data.js";
import { registerThreadTransferRoutes } from "./transfer.js";
import { registerThreadInteractionRoutes } from "./interactions.js";
import { registerThreadEnvironmentRoutes } from "./environments.js";
import { registerThreadTabRoutes } from "./tabs.js";

export function registerThreadRoutes(app: Hono, deps: AppDeps): void {
  registerThreadBaseRoutes(app, deps);
  registerThreadActionRoutes(app, deps);
  registerThreadBackgroundTaskRoutes(app, deps);
  registerThreadDataRoutes(app, deps);
  registerThreadTransferRoutes(app, deps);
  registerThreadInteractionRoutes(app, deps, plugins);
  registerThreadEnvironmentRoutes(app, deps);
  registerThreadTabRoutes(app, deps);
}
