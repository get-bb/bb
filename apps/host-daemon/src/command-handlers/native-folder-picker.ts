import {
  execHostFile,
  sanitizeInheritedChildProcessEnv,
} from "@bb/process-utils";
import type { HostDaemonOnlineRpcResult } from "@bb/host-daemon-contract";
import { ExpectedCommandDispatchError } from "../command-dispatch-support.js";
import {
  DarwinFolderPickerPathError,
  normalizeDarwinFolderPickerPath,
} from "./folder-picker-path.js";

const execFileAsync = execHostFile;

export async function pickHostFolder(): Promise<
  HostDaemonOnlineRpcResult<"host.pick_folder">
> {
  if (process.platform !== "darwin") {
    throw new ExpectedCommandDispatchError(
      "unsupported_platform",
      "Folder picker is only supported on macOS",
    );
  }

  let stdout: string;
  try {
    const result = await execFileAsync(
      "osascript",
      [
        "-e",
        'try\nPOSIX path of (choose folder with prompt "Choose a project folder")\non error number -128\nreturn ""\nend try',
      ],
      {
        env: sanitizeInheritedChildProcessEnv({ env: process.env }),
      },
    );
    stdout = result.stdout;
  } catch (error) {
    throw new ExpectedCommandDispatchError(
      "folder_picker_failed",
      `Folder picker failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  try {
    return { path: normalizeDarwinFolderPickerPath(stdout) };
  } catch (error) {
    if (error instanceof DarwinFolderPickerPathError) {
      throw new ExpectedCommandDispatchError(error.code, error.message);
    }
    throw error;
  }
}
