import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentThreadDetailAtoms,
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "~/model/state/threads";
import type { ThreadId } from "@bb-box/agents-shared/types";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { pageServerAtom } from "./connection";
import { threadRowShellsAtom } from "./threadRows";
import { createThreadShellAtoms } from "./threadShells";
import { threadStateFamily } from "./threadViews";

export const environmentThreadDetails =
  createEnvironmentThreadDetailAtoms(threadStateFamily);
export const environmentThreadShells = createThreadShellAtoms({
  serverAtom: pageServerAtom,
  threadsAtom: threadRowShellsAtom,
});

const EMPTY_THREAD_STATE_ATOM = Atom.make(
  AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE),
).pipe(Atom.withLabel("web-environment-thread:empty"));

export function useEnvironmentThread(
  threadId: ThreadId | null,
): EnvironmentThreadState {
  const result = useAtomValue(
    threadId !== null ? threadStateFamily(threadId) : EMPTY_THREAD_STATE_ATOM,
  );
  const state = Option.getOrElse(
    AsyncResult.value(result),
    () => EMPTY_ENVIRONMENT_THREAD_STATE,
  ) as EnvironmentThreadState;
  return state;
}
