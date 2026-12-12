import type { Environment } from "@bb/domain";
import type { LiveFileRoot } from "@/hooks/useResolvedLiveFileTarget";
import type {
  AppFileExternalOpenIntent,
  AppFilePreviewIntent,
} from "@/lib/app-navigation-host";

interface ResolveThreadWorkspaceOpenPathArgs {
  canOpenWorkspace: boolean;
  environment: Environment | null | undefined;
  hasWorkspaceOpenTargets: boolean;
}

interface BuildOpenFileExternallyHandlerArgs {
  root: LiveFileRoot | null;
  canOpenFileExternally: boolean;
  openFileExternally: (intent: AppFileExternalOpenIntent) => boolean;
  openFilePreview: (intent: AppFilePreviewIntent) => boolean;
  lineNumber: number | null;
}

export function buildOpenFileExternallyHandler(
  args: BuildOpenFileExternallyHandlerArgs,
): ((path: string, confirmedFile: boolean) => void) | undefined {
  const { root, lineNumber } = args;
  if (root === null || !args.canOpenFileExternally) {
    return undefined;
  }
  return (path, confirmedFile) => {
    args.openFileExternally({
      target: { ...root, path },
      location:
        lineNumber === null
          ? null
          : { kind: "line", line: lineNumber, column: null },
      ...(confirmedFile ? { openFilePreview: args.openFilePreview } : {}),
    });
  };
}

export function resolveThreadWorkspaceOpenPath(
  args: ResolveThreadWorkspaceOpenPathArgs,
): string | null {
  if (!args.canOpenWorkspace || !args.hasWorkspaceOpenTargets) {
    return null;
  }

  return args.environment?.path ?? null;
}
