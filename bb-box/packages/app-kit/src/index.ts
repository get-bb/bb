/** app-kit for a backend: declare an API, write its catalog, serve it. */
export { catalogOf, defineApi, mutation, query, topic } from "./api.ts";
export { apiOf } from "./api-of.ts";
export type {
  Api,
  ErrorOf,
  EventOf,
  InputOf,
  Operation,
  OperationForApps,
  OperationName,
  OutputOf,
  Permission,
  RawRoute,
  Topic,
  TopicForApps,
  TopicName,
} from "./api.ts";
export {
  AppError,
  appSecret,
  appToken,
  backendCallTimeoutMs,
  call,
  follow,
  followJoins,
  followRemovals,
  members,
  onBackend,
  PlatformStopping,
  publish,
  revoke,
  serve,
} from "./backend.ts";
export { type BackendState, BbError } from "./live.ts";
export type {
  AppCaller,
  Caller,
  CallerOf,
  FollowerOf,
  Handlers,
  Member,
  OpenHandlers,
  RawHandlers,
  ServeOptions,
} from "./backend.ts";
export { addressKey, remoteAddress } from "./address.ts";
export { workspaceItems, type WorkspaceItem } from "./items.ts";
export { s } from "./schema.ts";
export type { Infer, JsonSchema, Schema } from "./schema.ts";
