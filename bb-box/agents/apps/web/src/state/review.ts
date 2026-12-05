// agents: the Diff panel's diffs, over the page's panels (`@bb-box/agents-client`'s
// `repository.diffs` and `contents`: the git plugin's `git.diff` and `git.fileAt`).
import type { DiffKind, RepositoryDiff } from "@bb-box/agents-client/panels";
import {
  type AtomCommand,
  type AtomCommandResult,
  createAtomCommandScheduler,
} from "~/model/state/atomCommand";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import { panelQueryFamily } from "./panelQuery";
import { threadPanels } from "./panels";

export type { DiffKind, RepositoryDiff } from "@bb-box/agents-client/panels";

/** The diffs of a place as one read: what is not committed and everything since the base. */
export interface PlaceDiffs {
  /** The place, as the page names it. */
  readonly place: string;
  /** When they were read. */
  readonly at: number;
  readonly diffs: ReadonlyArray<RepositoryDiff>;
}

/** The diffs of a thread's place. */
export const placeDiffsAtom = panelQueryFamily<
  { readonly place: string },
  PlaceDiffs
>({
  label: "agents-diffs",
  staleTimeMs: 5_000,
  run: async (panels, input) => ({
    place: input.place,
    at: Date.now(),
    diffs: await panels.repository.diffs(input.place),
  }),
});

/** The most diffs of one file read at once. */
const FILE_READS = 4;
let reading = 0;
const waiting: Array<() => void> = [];
async function oneOfFew<A>(work: () => Promise<A>): Promise<A> {
  if (reading >= FILE_READS)
    await new Promise<void>((resolve) => waiting.push(resolve));
  else reading++;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else reading--;
  }
}

export interface DiffFileTarget {
  readonly place: string;
  readonly file: { readonly path: string; readonly kind: DiffKind };
  /** What the diff it is part of was, so a new diff reads it again. */
  readonly cacheKey: string;
}

/** The diff of one file of a place, for a diff too long to be sent whole. */
export const diffFilePatchAtom = panelQueryFamily<
  DiffFileTarget,
  RepositoryDiff
>({
  label: "agents-diff-file",
  staleTimeMs: 5 * 60_000,
  run: (panels, input) =>
    oneOfFew(async () => {
      const [diff] = await panels.repository.diffs(input.place, input.file);
      if (diff === undefined)
        throw new Error("Diff no longer available. Refresh the comparison.");
      return diff;
    }),
});

export interface DiffFileContentsInput {
  readonly place: string;
  readonly kind: DiffKind;
  readonly change: "new" | "deleted" | "changed";
  readonly oldPath: string;
  readonly newPath: string;
}

const contentsScheduler = createAtomCommandScheduler();

/** A changed file's text before and after, for a diff of the given kind. */
export const diffFileContents: AtomCommand<
  DiffFileContentsInput,
  { readonly before: string; readonly after: string },
  Error
> = {
  label: "agents-diff-file-contents",
  run: (registry, input) =>
    contentsScheduler.schedule(
      registry,
      {
        mode: "singleFlight",
        key: (value: DiffFileContentsInput) => JSON.stringify(value),
      },
      input,
      async (): Promise<
        AtomCommandResult<{ before: string; after: string }, Error>
      > => {
        try {
          const panels = await threadPanels();
          if (panels === undefined)
            throw new Error("You are signed out. Sign in again.");
          return AsyncResult.success(
            await panels.repository.contents(input.place, input),
          );
        } catch (error) {
          return AsyncResult.failure(
            Cause.fail(
              error instanceof Error ? error : new Error(String(error)),
            ),
          );
        }
      },
    ),
};
