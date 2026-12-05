import { useAtomValue } from "@effect/atom-react";
import { AuthFilesystemReadScope } from "@bb-box/agents-shared/types";
import {
  resolvePathLinkTarget,
  splitFilePathPosition,
} from "@bb-box/agents-shared/fileLinks";
import {
  normalizeProjectPathForComparison,
  isAbsolutePath,
} from "@bb-box/agents-shared/path";
import { Atom } from "effect/reactivity";

import { useEnvironmentScope } from "../state/session";
import { projectEnvironment, type FileMetadata } from "../state/projects";

const UNKNOWN = Atom.make<FileMetadata | null>(null).pipe(
  Atom.withLabel("file-metadata:none"),
);

/** What the page knows of a path a reply names: a file or a folder, and its size. */
export function useFileMetadata(
  path: string,
  cwd?: string,
): FileMetadata | null {
  const canRead = useEnvironmentScope(AuthFilesystemReadScope);
  const hostPath = splitFilePathPosition(path).path;
  const targetPath = normalizeProjectPathForComparison(
    hostPath.startsWith("~/") || !cwd
      ? hostPath
      : resolvePathLinkTarget(hostPath, cwd),
  );
  const absolute = isAbsolutePath(targetPath) || targetPath.startsWith("~/");
  return useAtomValue(
    canRead && absolute && targetPath.length <= 512
      ? projectEnvironment.fileMetadata(targetPath)
      : UNKNOWN,
  );
}
