import { definePlugin } from "@get-bb/plugin/host";
import { mkdir, stat } from "node:fs/promises";
import { experimental_killProcessesWithCwdUnder } from "@get-bb/plugin-sdk/host";
import { PersonalFolders } from "./contract.js";
import {
  assertRemovableWorkspacePath,
  resolveWorkspacePath,
} from "./host/paths.js";
import { removeTree } from "./host/remove-tree.js";

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

export function createPersonalWorkspaceHostEntry() {
  return definePlugin({
    provides: [PersonalFolders],
    apply({ paths, provide }) {
      provide(PersonalFolders, {
        async create(input) {
          const target = resolveWorkspacePath({
            dataDir: paths.dataDir,
            pathKey: input.pathKey,
          });
          await mkdir(target, { recursive: true });
          return { path: target };
        },

        async remove(input) {
          const target =
            input.path === null
              ? resolveWorkspacePath({
                  dataDir: paths.dataDir,
                  pathKey: input.pathKey,
                })
              : assertRemovableWorkspacePath({
                  dataDir: paths.dataDir,
                  path: input.path,
                });
          const existed = await pathExists(target);
          if (existed) {
            await experimental_killProcessesWithCwdUnder({
              directories: [target],
            });
          }
          await removeTree(target);
          return { removed: existed };
        },
      });
    },
  });
}

export default createPersonalWorkspaceHostEntry();
