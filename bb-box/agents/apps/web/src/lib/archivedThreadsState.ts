import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "~/model/state/shell";

import {
  archivedThreadRowShellsAtom,
  threadRowsKnownAtom,
} from "../state/threadRows";

/** The person's archived threads, from the page's rows (state/threadRows.ts). */
export function useArchivedThreads(): {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly isLoading: boolean;
} {
  return {
    threads: useAtomValue(archivedThreadRowShellsAtom),
    isLoading: !useAtomValue(threadRowsKnownAtom),
  };
}
