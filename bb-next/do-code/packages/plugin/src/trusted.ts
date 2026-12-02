import type { Harness } from "@earendil-works/pi-durable"
import type { ServerApi } from "./server-api.ts"

/** The app database as a trusted plugin sees it: accounts, workspaces, members and directories. */
export interface TrustedDatabase {
  run(sql: string, ...params: (null | number | string | Uint8Array)[]): Promise<void>
  get<T extends object>(
    sql: string,
    ...params: (null | number | string | Uint8Array)[]
  ): Promise<T | undefined>
  all<T extends object>(
    sql: string,
    ...params: (null | number | string | Uint8Array)[]
  ): Promise<T[]>
  batch(
    statements: readonly {
      sql: string
      params?: readonly (null | number | string | Uint8Array)[]
    }[],
  ): Promise<void>
}

/** The actor a copy of a part runs in, as far as a trusted plugin may use it. */
export interface TrustedActor {
  readonly name: string
  readonly sql: import("@earendil-works/pi-durable/storage/sqlite").SqliteDatabase
  /** The actor's own files, by key. Absent where the place was given none. */
  readonly blobs?: {
    put(key: string, data: Uint8Array, metadata?: { contentType?: string }): Promise<void>
    list(prefix: string): Promise<{ key: string; size: number; contentType?: string }[]>
    get(
      key: string,
    ): Promise<
      { key: string; size: number; contentType?: string; bytes(): Promise<Uint8Array> } | undefined
    >
  }
}

/**
 * What only a trusted plugin has: one that runs inside the deployment's own process because the
 * operator and the installer are the same party. None of this can be handed to an isolate as a
 * capability, so a plugin that imports this entry cannot be installed in a shared cloud.
 */
export interface TrustedServerApi extends ServerApi {
  /** The deployment's app database. Null inside an actor, which reaches it through the gateway. */
  readonly db: TrustedDatabase | null
  /** The pi-durable harness of the thread or workspace this copy runs in. Null in the gateway. */
  harness(): Promise<Harness> | null
  /**
   * The actor this copy runs in: its name, its own database and its blobs. Null in the gateway.
   * For what keeps its files with one actor, such as the built-in shell.
   */
  readonly actor: TrustedActor | null
  /**
   * Load another plugin into the place this copy runs in, or unload one loaded that way. For
   * the plugin that brings in plugins from elsewhere, such as a repository's folder.
   */
  readonly plugins: {
    load(definition: import("./manifest.ts").PluginDefinition): Promise<void>
    unload(pluginId: string): Promise<void>
    loaded(): string[]
  }
  /** The deployment's settings, as its environment gave them. */
  readonly env: Readonly<Record<string, string | undefined>>
  /**
   * The links to people's own computers: one actor per paired computer, named by the computer's
   * id, holding its daemon's socket. Null in a deployment that has none.
   */
  readonly computers: { get(name: string): { fetch(request: Request): Promise<Response> } } | null
}

export type TrustedServerPart = (bb: TrustedServerApi) => void | Promise<void>
