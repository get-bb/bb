import { stat } from "node:fs/promises";
import {
  execHostFile,
  sanitizeInheritedChildProcessEnv,
} from "@bb/process-utils";
import type { HostDaemonOnlineRpcResult } from "@bb/host-daemon-contract";
import { ExpectedCommandDispatchError } from "../command-dispatch-support.js";
import { isFsErrorWithCode } from "../fs-errors.js";

async function resolvePickerPath(stdout: string): Promise<string | null> {
  const selected = stdout.trim();
  if (!selected) return null;
  if (selected === "/") return selected;

  const path = selected.replace(/\/$/, "");
  if (!path.endsWith(":")) return path;

  try {
    if ((await stat(path)).isDirectory()) return path;
  } catch (error) {
    if (!isFsErrorWithCode(error, "ENOENT") || path.endsWith("/:")) throw error;
    const alternative = path.slice(0, -1);
    if ((await stat(alternative)).isDirectory()) return alternative;
  }
  throw new Error("Selection is not a directory");
}

export async function pickHostFolder(): Promise<
  HostDaemonOnlineRpcResult<"host.pick_folder">
> {
  if (process.platform !== "darwin") {
    throw new ExpectedCommandDispatchError(
      "unsupported_platform",
      "Folder picker is only supported on macOS",
    );
  }

  try {
    const result = await execHostFile(
      "osascript",
      [
        "-e",
        'try\nPOSIX path of (choose folder with prompt "Choose a project folder")\non error number -128\nreturn ""\nend try',
      ],
      {
        env: sanitizeInheritedChildProcessEnv({ env: process.env }),
      },
    );
    return { path: await resolvePickerPath(result.stdout) };
  } catch (error) {
    throw new ExpectedCommandDispatchError(
      "folder_picker_failed",
      `Folder picker failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
