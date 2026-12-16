import type * as Core from "@get-bb/plugin-sdk/internal/graph-types";
import type { NativeEvent } from "./contract.js";
import { core, type CoreService } from "./core.js";

// Services that work today but whose shape may still change in a minor release.

export const EnvironmentProviders: CoreService<
  "environment-providers",
  Core.EnvironmentProviders
> = core("environment-providers", {});
export const MachineProviders: CoreService<
  "machine-providers",
  Core.MachineProviders
> = core("machine-providers", {});
/** Ways to reach this bb server from another device. */
export const ServerAccess: CoreService<"server-access", Core.ServerAccess> =
  core("server-access", {});
/** Helper models for titles, commit messages and voice input. */
export const AiServices: CoreService<
  "ai-services",
  Core.AiServices & Core.AiServiceCalls,
  {
    /** The user's choice, or what is ready, changed. */
    changed: NativeEvent<() => void | Promise<void>>;
  }
> = core("ai-services", { changed: "event" });
export const HostConnections: CoreService<
  "host-connections",
  Core.HostConnections
> = core("host-connections", {});
export const MachineEnvironment: CoreService<
  "machine-environment",
  Core.MachineEnvironment
> = core("machine-environment", {});
export const SystemSettings: CoreService<
  "system-settings",
  Core.SystemSettings
> = core("system-settings", {});
export const Platform: CoreService<"platform", Core.Platform> = core(
  "platform",
  {},
);
export const Sidebar: CoreService<
  "sidebar",
  Core.Sidebar,
  {},
  Core.AppSidebar
> = core("sidebar", {});
export const Dialogs: CoreService<
  "dialogs",
  Core.Dialogs,
  {},
  Core.AppDialogs
> = core("dialogs", {});
export const Lifecycle: CoreService<"lifecycle", Core.Lifecycle> = core(
  "lifecycle",
  {},
);
export const Plugins: CoreService<"plugins", Core.Plugins> = core(
  "plugins",
  {},
);
export const Skills: CoreService<"skills", Core.Skills> = core("skills", {});
export const Theme: CoreService<"theme", Core.Theme> = core("theme", {});
export const ThreadSections: CoreService<
  "thread-sections",
  Core.ThreadSections
> = core("thread-sections", {});
export const Status: CoreService<"status", Core.Status> = core("status", {});
export const PromptHistory: CoreService<"prompt-history", Core.PromptHistory> =
  core("prompt-history", {});
export const DesktopBrowsers: CoreService<
  "desktop-browsers",
  Core.DesktopBrowsers
> = core("desktop-browsers", {});
export const Access: CoreService<"access", Core.Access> = core("access", {});
export const ServerMove: CoreService<"server-move", Core.ServerMove> = core(
  "server-move",
  {},
);
