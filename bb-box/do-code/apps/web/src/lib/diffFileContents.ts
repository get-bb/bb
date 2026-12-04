import type { FileDiffContentsLoader, FileDiffMetadata } from "@pierre/diffs";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "~/model/state/atomCommand";
import type { DiffFileContentsInput, DiffKind } from "~/state/review";

import { resolveFileDiffPath } from "./diffRendering";

interface GitDiffFileContentsSource {
  /** The thread's place, as the page names it. */
  readonly place: string;
  readonly kind: DiffKind;
  readonly cacheKey: string;
}

type GetDiffFileContents<E> = (
  request: DiffFileContentsInput,
) => Promise<
  AtomCommandResult<{ readonly before: string; readonly after: string }, E>
>;

/** What a file's diff says happened to it, as the repository's contents are asked. */
const changeOf = (
  type: FileDiffMetadata["type"],
): DiffFileContentsInput["change"] =>
  type === "new" ? "new" : type === "deleted" ? "deleted" : "changed";

function createDiffFileContentsLoader(
  load: (input: {
    readonly changeType: FileDiffMetadata["type"];
    readonly oldPath: string;
    readonly newPath: string;
  }) => Promise<{ readonly oldContents: string; readonly newContents: string }>,
  cacheKey: string,
): FileDiffContentsLoader {
  return async (fileDiff) => {
    const newPath = resolveFileDiffPath(fileDiff);
    const oldPath = fileDiff.prevName
      ? resolveFileDiffPath({ ...fileDiff, name: fileDiff.prevName })
      : newPath;
    const contents = await load({
      changeType: fileDiff.type,
      oldPath,
      newPath,
    });
    const newFile = {
      name: newPath,
      contents: contents.newContents,
      cacheKey: `${cacheKey}:new:${newPath}`,
    };
    if (fileDiff.type === "rename-pure") {
      return { oldFile: null, newFile };
    }
    return {
      oldFile: {
        name: oldPath,
        contents: contents.oldContents,
        cacheKey: `${cacheKey}:old:${oldPath}`,
      },
      newFile,
    };
  };
}

export function createGitDiffFileContentsLoader<E>(
  getDiffFileContents: GetDiffFileContents<E>,
  source: GitDiffFileContentsSource,
): FileDiffContentsLoader {
  return createDiffFileContentsLoader(
    async ({ changeType, oldPath, newPath }) => {
      const result = await getDiffFileContents({
        place: source.place,
        kind: source.kind,
        change: changeOf(changeType),
        oldPath,
        newPath,
      });
      if (result._tag !== "Success") {
        throw squashAtomCommandFailure(result);
      }
      return {
        oldContents: result.value.before,
        newContents: result.value.after,
      };
    },
    source.cacheKey,
  );
}
