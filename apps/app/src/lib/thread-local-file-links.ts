import type {
  ExperimentalFileLocation,
  ExperimentalFileOpenOptions,
} from "@get-bb/plugin-sdk";
import type { ThreadTimelineLocalFileLink } from "@/components/thread/timeline";
import type { FilePreviewLineRange } from "@bb/client-core";
import { areHostPathsEqual, getRelativeHostPath } from "@bb/domain";
import type { WorkspaceOpenTargetId } from "@bb/host-daemon-contract";
import {
  normalizeAbsoluteFilePath,
  resolveAbsoluteFilePath,
} from "@bb/shared-ui/lib/absolute-file-path";
import { isRoutePath } from "./route-paths";

const THREAD_LOCAL_FILE_LINK_UNAVAILABLE_DESCRIPTION =
  "Thread file links are only available when the thread has an environment.";
const THREAD_LOCAL_FILE_LINK_INVALID_PATH_DESCRIPTION =
  "Thread file links must use absolute file paths.";

interface ResolveThreadLocalFileLinkArgs {
  fileOpenTargetIds: readonly WorkspaceOpenTargetId[];
  hostId: string | null;
  link: ThreadTimelineLocalFileLink;
  threadStorage: { rootPath: string; threadId: string } | null;
  workspace: {
    environmentId: string;
    experimental_ref?: string;
    rootPath: string;
  } | null;
}

export type ThreadLocalFileLinkResolution =
  | { kind: "app-route" }
  | { kind: "error"; description: string }
  | {
      kind: "open-in-target";
      lineRange: FilePreviewLineRange | null;
      path: string;
      targetId: WorkspaceOpenTargetId;
    }
  | { kind: "preview"; options: ExperimentalFileOpenOptions };

export interface ThreadFileReference {
  hostId: string;
  path: string;
  lineRange: FilePreviewLineRange | null;
}

export function toFileOpenLocation(
  lineRange: FilePreviewLineRange | null,
): ExperimentalFileLocation | null {
  return lineRange === null
    ? null
    : {
        kind: "range",
        startLine: lineRange.startLineNumber,
        endLine: lineRange.endLineNumber,
      };
}

function relativePathWithinRoot(path: string, rootPath: string): string | null {
  if (areHostPathsEqual(path, rootPath)) return null;
  const relativePath = getRelativeHostPath({ rootPath, candidatePath: path });
  return relativePath === null || relativePath === "" ? null : relativePath;
}

export type ThreadLocalFilePath =
  | { source: "workspace"; path: string }
  | { source: "thread-storage"; path: string }
  | { source: "host"; path: string };

export function resolveThreadLocalFilePath({
  path,
  threadStorage,
  workspace,
}: {
  path: string;
  threadStorage: { rootPath: string } | null;
  workspace: { rootPath: string } | null;
}): ThreadLocalFilePath {
  const workspacePath =
    workspace === null
      ? null
      : relativePathWithinRoot(path, workspace.rootPath);
  if (workspacePath !== null) {
    return { source: "workspace", path: workspacePath };
  }
  const storagePath =
    threadStorage === null
      ? null
      : relativePathWithinRoot(path, threadStorage.rootPath);
  if (storagePath !== null) {
    return { source: "thread-storage", path: storagePath };
  }
  return { source: "host", path };
}

export function resolveThreadLocalFileLink({
  fileOpenTargetIds,
  hostId,
  link,
  threadStorage,
  workspace,
}: ResolveThreadLocalFileLinkArgs): ThreadLocalFileLinkResolution {
  if (isRoutePath({ path: link.path })) {
    return { kind: "app-route" };
  }

  const path = normalizeAbsoluteFilePath({ path: link.path });
  if (!path) {
    return {
      description: THREAD_LOCAL_FILE_LINK_INVALID_PATH_DESCRIPTION,
      kind: "error",
    };
  }

  if (
    link.openTargetId !== null &&
    fileOpenTargetIds.includes(link.openTargetId)
  ) {
    return {
      kind: "open-in-target",
      lineRange: link.lineRange,
      path,
      targetId: link.openTargetId,
    };
  }

  const location = toFileOpenLocation(link.lineRange);
  const local = resolveThreadLocalFilePath({ path, threadStorage, workspace });
  if (local.source === "workspace" && workspace !== null) {
    return {
      kind: "preview",
      options: {
        target: {
          kind: "workspace",
          environmentId: workspace.environmentId,
          path: local.path,
          ...(workspace.experimental_ref === undefined
            ? {}
            : { experimental_ref: workspace.experimental_ref }),
        },
        location,
      },
    };
  }
  if (local.source === "thread-storage" && threadStorage !== null) {
    return {
      kind: "preview",
      options: {
        target: {
          kind: "thread-storage",
          threadId: threadStorage.threadId,
          path: local.path,
        },
        location,
      },
    };
  }

  if (hostId === null) {
    return {
      description: THREAD_LOCAL_FILE_LINK_UNAVAILABLE_DESCRIPTION,
      kind: "error",
    };
  }

  return {
    kind: "preview",
    options: { target: { kind: "host", hostId, path }, location },
  };
}

export function resolveThreadLocalFileReference(
  args: ResolveThreadLocalFileLinkArgs,
): ThreadFileReference | null {
  const resolution = resolveThreadLocalFileLink(args);
  if (resolution.kind === "app-route" || resolution.kind === "error") {
    return null;
  }
  const path = normalizeAbsoluteFilePath({ path: args.link.path });
  if (args.hostId === null || !path) return null;
  return { hostId: args.hostId, path, lineRange: args.link.lineRange };
}

export function buildThreadFileReference({
  hostId,
  path,
  rootPath,
  lineRange,
}: {
  hostId: string | null;
  path: string;
  rootPath: string | null;
  lineRange: FilePreviewLineRange | null;
}): ThreadFileReference | null {
  if (hostId === null) return null;
  const absolutePath = resolveAbsoluteFilePath({ path, rootPath });
  return absolutePath === null
    ? null
    : { hostId, path: absolutePath, lineRange };
}
