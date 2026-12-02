/** app-kit for a backend: declare an API, write its catalog, serve it. */
export { catalogOf, defineApi, mutation, query } from "./api.ts";
export type { Api, ErrorOf, InputOf, Operation, OperationName, OutputOf } from "./api.ts";
export { AppError, serve } from "./backend.ts";
export type { Caller, Handlers, ServeOptions } from "./backend.ts";
export { s } from "./schema.ts";
export type { Infer, JsonSchema, Schema } from "./schema.ts";
