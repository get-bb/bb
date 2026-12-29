import type {
  StandardSchemaV1,
  StandardSchemaV1InferInput,
  StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk";
export type Channel<S extends StandardSchemaV1> = {
  readonly name: string;
  readonly schema: S;
};
export interface AppRealtime {
  on<S extends StandardSchemaV1>(
    channel: Channel<S>,
    listener: (value: StandardSchemaV1InferOutput<NoInfer<S>>) => void,
    options?: { signal?: AbortSignal },
  ): () => void;
}

type ConnectionEvent =
  import("../resources.js").ChangeEvent<"realtime:connection">;
export interface Realtime {
  publish<S extends StandardSchemaV1>(
    channel: Channel<S>,
    input: StandardSchemaV1InferInput<NoInfer<S>>,
  ): Promise<void>;
  onConnection(
    listener: (event: ConnectionEvent) => void,
    options?: { signal?: AbortSignal },
  ): () => void;
}
