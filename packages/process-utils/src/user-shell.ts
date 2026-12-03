import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { userInfo } from "node:os";

export interface UserShellSources {
  env: NodeJS.ProcessEnv;
  accountShell: string | null;
  isExecutable: (filePath: string) => Promise<boolean>;
}

const FALLBACK_SHELLS = ["/bin/zsh", "/bin/bash", "/bin/sh"];

export async function selectUserShell(
  sources: UserShellSources,
): Promise<string> {
  const candidates = [
    sources.env.SHELL?.trim(),
    sources.accountShell?.trim(),
    ...FALLBACK_SHELLS,
  ];
  for (const candidate of candidates) {
    if (
      candidate !== undefined &&
      candidate.length > 0 &&
      (await sources.isExecutable(candidate))
    ) {
      return candidate;
    }
  }
  return "/bin/sh";
}

export function readAccountShell(): string | null {
  try {
    return userInfo().shell;
  } catch {
    return null;
  }
}

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveUserShell(env: NodeJS.ProcessEnv): Promise<string> {
  return selectUserShell({
    env,
    accountShell: readAccountShell(),
    isExecutable: isExecutableFile,
  });
}
