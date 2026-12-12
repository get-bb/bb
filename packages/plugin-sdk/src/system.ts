import type { PluginBbSdk } from "@get-bb/plugin-sdk";
type Api = PluginBbSdk["system"];
export type System = Pick<Api, "config" | "version" | "attention"> & {
  onChange(
    listener: (
      event: import("./resources.js").ChangeEvent<"system:changed">,
    ) => void,
    options?: { signal?: AbortSignal },
  ): () => void;
  onConfigChange(
    listener: (
      event: import("./resources.js").ChangeEvent<"system:config-changed">,
    ) => void,
    options?: { signal?: AbortSignal },
  ): () => void;
};

export interface AppSystem {
  observe(): import("./client.js").Observable<
    import("./resources.js").ResourceSnapshot<
      Awaited<ReturnType<Api["config"]>>
    >
  >;
}
