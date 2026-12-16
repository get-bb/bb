import type {
  experimental_PluginServerBridge as Bridge,
  experimental_PluginServerBridgeHost as ServerBridgeHost,
} from "@get-bb/plugin-sdk";
export type { ServerBridgeHost };
export type ServerBridge = Omit<Bridge, "experimental_backgroundScriptStop"> & {
  backgroundScriptStop?: Bridge["experimental_backgroundScriptStop"];
};
export type ServerBridgeFactory = (host: ServerBridgeHost) => ServerBridge;
