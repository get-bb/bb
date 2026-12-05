import type { ScopedThreadRef } from "@bb-box/agents-shared/types";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "./threadState.ts";
import { parseThreadKey, threadKey } from "./entities.ts";

export function createEnvironmentThreadDetailAtoms<E>(
  threadStateAtom: (
    threadId: ScopedThreadRef["threadId"],
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>,
) {
  const threadStateValueAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) =>
      Option.getOrElse(
        AsyncResult.value(get(threadStateAtom(ref.threadId))),
        () => EMPTY_ENVIRONMENT_THREAD_STATE,
      ),
    ).pipe(
      Atom.setIdleTTL(0),
      Atom.withLabel(`environment-thread-state-value:${key}`),
    );
  });

  const statusAtomFamily = Atom.family((key: string) =>
    Atom.make((get) => get(threadStateValueAtomFamily(key)).status).pipe(
      Atom.setIdleTTL(0),
      Atom.withLabel(`environment-thread-status:${key}`),
    ),
  );

  return {
    statusAtom: (ref: ScopedThreadRef) => statusAtomFamily(threadKey(ref)),
  };
}
