import type { PluginBbSdk } from "@get-bb/plugin-sdk";
type Api = PluginBbSdk["system"];
export type System = Pick<Api, "config" | "version" | "attention">;

export interface AppSystem {
  observe(): import("./client.js").Observable<
    import("./resources.js").ResourceSnapshot<
      Awaited<ReturnType<Api["config"]>>
    >
  >;
}
