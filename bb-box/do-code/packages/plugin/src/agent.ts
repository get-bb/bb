/**
 * The agent side of the plugin API is pi-durable's own vocabulary, so a package that exports a
 * pi-durable extension is a plugin as it stands. Nothing here is Do Code's invention: these
 * are re-exports, and a change upstream shows at compile time instead of drifting.
 */
// pi-ai no longer re-exports TypeBox: its tools take any JSON Schema, and TypeBox's schemas are
// that. TypeBox stays the schema builder plugins are written with.
export { Type } from "typebox";
export type { Static, TSchema } from "typebox";
export {
  AssistantEntry,
  CompactionTask,
  defineDoc,
  defineDocFamily,
  defineEntry,
  defineExtension,
  defineTask,
  defineTool,
  GenerationTask,
  hook,
  section,
  ToolResultEntry,
  ToolTask,
  UserEntry,
  wrapSection,
  wrapTool,
} from "@earendil-works/pi-durable";
export type {
  Agent,
  CompactionHooks,
  Extension,
  GenerationHooks,
  HookApi,
  HookRegistration,
  PromptInput,
  PromptSection,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolPark,
  ToolHooks,
  ToolRegistration,
  Tx,
  Wrap,
} from "@earendil-works/pi-durable";
