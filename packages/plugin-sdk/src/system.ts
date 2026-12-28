import type { PluginBbSdk } from "@get-bb/plugin-sdk";
type Api = PluginBbSdk["system"];
export type System = Pick<Api, "config" | "version" | "attention"> & {
  /** A chapter of `bb guide`, bb's own manual, or its overview. Only in a server entry. */
  guide(chapter?: string): Promise<ReturnType<PluginBbSdk["guide"]["render"]>>;
  recordTelemetryEvent: Api["experimental_recordTelemetryEvent"];
  onChange(
    listener: (
      event: import("./resources.js").ChangeEvent<"system:changed">,
    ) => void,
    options?: { signal?: AbortSignal },
  ): () => void;
  onPeopleChange(
    listener: (
      event: import("./resources.js").ChangeEvent<"people:changed">,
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
