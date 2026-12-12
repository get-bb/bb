import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { Observable } from "./client.js";
import type { ResourceSnapshot } from "./resources.js";
export interface Sidebar {
  bootstrap: PluginBbSdk["projects"]["sidebarBootstrap"];
  page: PluginBbSdk["threads"]["sidebarPage"];
}
export interface Dialogs {
  pickFolder: PluginBbSdk["hosts"]["pickFolder"];
}
export interface AppDialogs {
  pickFolder(
    input: Omit<Parameters<Dialogs["pickFolder"]>[0], "clientHostId">,
  ): ReturnType<Dialogs["pickFolder"]>;
}
export interface AppSidebar {
  observe(): Observable<
    ResourceSnapshot<Awaited<ReturnType<Sidebar["bootstrap"]>>>
  >;
}
