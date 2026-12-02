/** app-kit for a backend: declare an API, write its catalog, serve it. */
export { catalogOf, defineApi, mutation, query, topic } from "./api.ts";
export type {
  Api,
  ErrorOf,
  EventOf,
  InputOf,
  Operation,
  OperationName,
  OutputOf,
  RawRoute,
  Topic,
  TopicName,
} from "./api.ts";
export { AppError, appToken, followRemovals, members, publish, revoke, serve } from "./backend.ts";
export type {
  Caller,
  Handlers,
  Member,
  OpenHandlers,
  RawHandlers,
  ServeOptions,
} from "./backend.ts";
export { s } from "./schema.ts";
export type { Infer, JsonSchema, Schema } from "./schema.ts";
