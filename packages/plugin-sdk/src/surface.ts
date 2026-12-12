import type { BbNavigate } from "@get-bb/plugin-sdk";

export interface Navigation {
  toThread: BbNavigate["toThread"];
  toProject: BbNavigate["toProject"];
  toPluginPanel(
    path: string,
    options?: { subPath?: string; replace?: boolean; search?: string },
  ): void;
  openUrl: BbNavigate["openUrl"];
  toSettings: BbNavigate["experimental_toSettings"];
  toPluginManagement: BbNavigate["experimental_toPluginManagement"];
  threadHref: BbNavigate["experimental_threadHref"];
  settingsHref: BbNavigate["experimental_settingsHref"];
}
