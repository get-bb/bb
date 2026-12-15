import type * as Core from "@get-bb/plugin-sdk/internal/graph-types";
import { core } from "./core.js";

// Services that work today but whose shape may still change in a minor release.

export const EnvironmentProviders = core<
  "environment-providers",
  Core.EnvironmentProviders
>("environment-providers", {});
export const MachineProviders = core<
  "machine-providers",
  Core.MachineProviders
>("machine-providers", {});
/** Ways to reach this bb server from another device. */
export const ServerAccess = core<"server-access", Core.ServerAccess>(
  "server-access",
  {},
);
/** Helper models for titles, commit messages and voice input. */
export const AiServices = core<
  "ai-services",
  Core.AiServiceDirectory & Core.AiServiceRegistration
>("ai-services", {});
export const HostConnections = core<"host-connections", Core.HostConnections>(
  "host-connections",
  {},
);
export const MachineEnvironment = core<
  "machine-environment",
  Core.MachineEnvironment
>("machine-environment", {});
export const SystemSettings = core<"system-settings", Core.SystemSettings>(
  "system-settings",
  {},
);
export const Platform = core<"platform", Core.Platform>("platform", {});
export const Sidebar = core<"sidebar", Core.Sidebar, {}, Core.AppSidebar>(
  "sidebar",
  {},
);
export const Dialogs = core<"dialogs", Core.Dialogs, {}, Core.AppDialogs>(
  "dialogs",
  {},
);
export const Lifecycle = core<"lifecycle", Core.Lifecycle>("lifecycle", {});
export const Plugins = core<"plugins", Core.Plugins>("plugins", {});
export const Skills = core<"skills", Core.Skills>("skills", {});
export const Theme = core<"theme", Core.Theme>("theme", {});
export const ThreadSections = core<"thread-sections", Core.ThreadSections>(
  "thread-sections",
  {},
);
export const Status = core<"status", Core.Status>("status", {});
export const PromptHistory = core<"prompt-history", Core.PromptHistory>(
  "prompt-history",
  {},
);
export const DesktopBrowsers = core<"desktop-browsers", Core.DesktopBrowsers>(
  "desktop-browsers",
  {},
);
export const Access = core<"access", Core.Access>("access", {});
export const ServerMove = core<"server-move", Core.ServerMove>(
  "server-move",
  {},
);
