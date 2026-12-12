import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { Observable } from "./client.js";
import type { ResourceSnapshot } from "./resources.js";
export type Preferences = PluginBbSdk["system"]["uiPreferences"];
export interface AppPreferences {
  observe(): Observable<
    ResourceSnapshot<Awaited<ReturnType<Preferences["list"]>>>
  >;
}
