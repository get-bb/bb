import type {
  AtomCommand,
  AtomCommandOptions,
  AtomCommandResult,
} from "~/model/state/atomCommand";
import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
} from "@bb-box/agents-shared/types";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import { readEnvironmentScope } from "./session";
import { useAtomCommand } from "./use-atom-command";

export const ORCHESTRATION_OPERATE_DENIED_MESSAGE =
  "This connection cannot change threads or projects.";

export function useOrchestrationCommand<W, A, E>(
  command: AtomCommand<W, A, E>,
  options?: string | AtomCommandOptions,
): (
  value: W,
) => Promise<AtomCommandResult<A, E | EnvironmentAuthorizationError>> {
  const run = useAtomCommand(command, options);
  return async (
    value: W,
  ): Promise<AtomCommandResult<A, E | EnvironmentAuthorizationError>> => {
    if (!readEnvironmentScope(AuthOrchestrationOperateScope)) {
      return AsyncResult.failure(
        Cause.fail(
          new EnvironmentAuthorizationError({
            requiredScope: AuthOrchestrationOperateScope,
            message: ORCHESTRATION_OPERATE_DENIED_MESSAGE,
          }),
        ),
      );
    }
    return run(value);
  };
}
