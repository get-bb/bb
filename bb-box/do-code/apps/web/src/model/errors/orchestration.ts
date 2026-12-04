import { OrchestrationDispatchCommandError } from "@do-code/shared/types";
import * as Schema from "effect/Schema";

const isOrchestrationDispatchCommandError = Schema.is(
  OrchestrationDispatchCommandError,
);

export function wasBootstrapThreadDeleted(error: unknown): boolean {
  return (
    isOrchestrationDispatchCommandError(error) &&
    error.bootstrapThreadDisposition === "deleted"
  );
}
