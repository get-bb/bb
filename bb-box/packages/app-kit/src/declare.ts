/**
 * Declaring an API and writing its catalog, alone: what `@bb-box/app-kit` exports for it, without
 * the backend's side, which takes `BB_APP_TOKEN` and `BB_APP_SECRET` out of the environment as it
 * loads. The platform writes its own catalog (`app.bb.box`) with these.
 */
export { catalogOf, defineApi, mutation, query, topic } from "./api.ts";
export { s } from "./schema.ts";
export type { Infer, JsonSchema, Schema } from "./schema.ts";
