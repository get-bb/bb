import { readFile, stat } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import {
  experimental_hostToolchain as toolchain,
  experimental_spawnHostProcess as spawn,
} from "@get-bb/plugin-sdk/process";
import {
  createChangeJournal,
  type ChangeJournal,
} from "./src/change-journal.js";
import { createCommandStore, type CommandStore } from "./src/command-store.js";
import { createFilePuts, type FilePuts } from "./src/file-put.js";
import { findProjectSkills } from "./src/host-skills.js";
import { machineHostContract, MAX_READ_CHARS } from "./src/machine-contract.js";

function resolvePath(path: string): string {
  if (path === "~") {
    return homedir();
  }
  if (path.startsWith("~/")) {
    return join(homedir(), path.slice(2));
  }
  return isAbsolute(path) ? path : resolve(homedir(), path);
}

const commandStores = new Map<string, CommandStore>();
const changeJournals = new Map<string, ChangeJournal>();
const filePuts = new Map<string, FilePuts>();

function commandsIn(dataDir: string): CommandStore {
  let store = commandStores.get(dataDir);
  if (store === undefined) {
    store = createCommandStore({
      directory: join(dataDir, "commands"),
      nodePath: () => toolchain.node(),
      spawn: (command, args, options) => spawn(command, args, options),
    });
    commandStores.set(dataDir, store);
  }
  return store;
}

function changesIn(dataDir: string): ChangeJournal {
  let journal = changeJournals.get(dataDir);
  if (journal === undefined) {
    journal = createChangeJournal({ directory: join(dataDir, "changes") });
    changeJournals.set(dataDir, journal);
  }
  return journal;
}

function putsIn(dataDir: string): FilePuts {
  let puts = filePuts.get(dataDir);
  if (puts === undefined) {
    puts = createFilePuts({ directory: join(dataDir, "puts") });
    filePuts.set(dataDir, puts);
  }
  return puts;
}

export default experimental_defineHostEntry({
  contract: machineHostContract,
  handlers: {
    describe: () => ({
      hostname: hostname(),
      platform: process.platform,
      homeDirectory: homedir(),
    }),

    commandStart: (input, context) =>
      commandsIn(context.experimental_paths.dataDir).start({
        id: input.id,
        command: input.command,
        cwd: resolvePath(input.cwd ?? "~"),
        timeoutMs: input.timeoutMs,
      }),

    commandRead: (input, context) =>
      commandsIn(context.experimental_paths.dataDir).read(
        input,
        context.signal,
      ),

    commandKill: (input, context) =>
      commandsIn(context.experimental_paths.dataDir).kill(input),

    read: async (input) => {
      const path = resolvePath(input.path);
      try {
        const content = await readFile(path, "utf8");
        return {
          status: "read" as const,
          path,
          content: content.slice(0, MAX_READ_CHARS),
          truncated: content.length > MAX_READ_CHARS,
          bytes: (await stat(path)).size,
        };
      } catch (error) {
        return {
          status: "failed" as const,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    projectSkills: (input) => findProjectSkills(resolvePath(input.directory)),

    write: (input, context) =>
      changesIn(context.experimental_paths.dataDir).write({
        id: input.id,
        path: resolvePath(input.path),
        content: input.content,
      }),

    putFile: (input, context) =>
      putsIn(context.experimental_paths.dataDir).put({
        ...input,
        path: resolvePath(input.path),
      }),

    edit: (input, context) =>
      changesIn(context.experimental_paths.dataDir).edit({
        id: input.id,
        path: resolvePath(input.path),
        oldText: input.oldText,
        newText: input.newText,
      }),
  },
});
