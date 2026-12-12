import type { PluginBbSdk } from "@get-bb/plugin-sdk";
type Api = PluginBbSdk["system"];
export type System = Pick<Api, "config" | "version" | "attention">;
