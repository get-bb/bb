export const realtime = "@bb/realtime";
export type ConnectionEvent =
  import("./resources.js").ChangeEvent<"realtime:connection">;
export interface Realtime {
  onConnection(
    listener: (event: ConnectionEvent) => void,
    options?: { signal?: AbortSignal },
  ): () => void;
}
