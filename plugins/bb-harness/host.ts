import { createReadStream } from "node:fs";
import { open, readFile, stat } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { definePlugin } from "@get-bb/plugin/host";
import {
  hostToolchain as toolchain,
  spawnHostProcess as spawn,
} from "@get-bb/plugin/process";
import {
  createChangeJournal,
  type ChangeJournal,
} from "./src/change-journal.js";
import { createCommandStore, type CommandStore } from "./src/command-store.js";
import { createFilePuts, type FilePuts } from "./src/file-put.js";
import { createFileQueue } from "./src/file-queue.js";
import { findProjectSkills } from "./src/host-skills.js";
import {
  MachineHost,
  MAX_READ_CHARS,
  PICTURE_FILE_MAX_BYTES,
} from "./src/machine-contract.js";
import { pictureType } from "./src/picture-type.js";
import { preparePicture, type ImageLimits } from "./src/pictures.js";

function resolvePath(path: string): string {
  if (path === "~") {
    return homedir();
  }
  if (path.startsWith("~/")) {
    return join(homedir(), path.slice(2));
  }
  return isAbsolute(path) ? path : resolve(homedir(), path);
}

const HEAD_BYTES = 16;
const LARGE_PICTURE_HEAD_BYTES = 64 * 1024;

async function readHead(
  path: string,
  length = HEAD_BYTES,
): Promise<Uint8Array> {
  const file = await open(path, "r");
  try {
    const head = new Uint8Array(length);
    const { bytesRead } = await file.read(head, 0, length, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

async function readText(path: string, offset: number, signal: AbortSignal) {
  const chunks: AsyncIterable<string> = createReadStream(path, {
    encoding: "utf8",
    signal,
  });
  const end = offset + MAX_READ_CHARS;
  let chars = 0;
  let content = "";
  for await (const chunk of chunks) {
    if (chars < end && chars + chunk.length > offset) {
      content += chunk.slice(Math.max(0, offset - chars), end - chars);
    }
    chars += chunk.length;
    if (chars > end) break;
  }
  return {
    status: "read" as const,
    path,
    content,
    truncated: chars > end,
    bytes: (await stat(path)).size,
  };
}

async function readPicture(path: string, limits: ImageLimits | null) {
  const size = (await stat(path)).size;
  const tooLarge = size > PICTURE_FILE_MAX_BYTES;
  const bytes = new Uint8Array(
    tooLarge
      ? await readHead(path, LARGE_PICTURE_HEAD_BYTES)
      : await readFile(path),
  );
  const prepared = preparePicture(bytes, tooLarge ? null : limits);
  if (prepared === null) {
    throw new Error(`${path} changed while it was read`);
  }
  return {
    status: "picture" as const,
    path,
    bytes: size,
    mimeType: prepared.mimeType,
    width: prepared.width,
    height: prepared.height,
    shown:
      prepared.shown === null
        ? null
        : {
            data: Buffer.from(prepared.shown.bytes).toString("base64"),
            mimeType: prepared.shown.mimeType,
            width: prepared.shown.width,
            height: prepared.shown.height,
          },
    refusal:
      tooLarge && limits !== null
        ? `It is ${(size / 1_000_000).toFixed(1)} MB, more than the ${PICTURE_FILE_MAX_BYTES / 1024 / 1024} MB a picture file may be to be made smaller on the machine.`
        : prepared.refusal,
  };
}

const files = createFileQueue();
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
    journal = createChangeJournal({
      directory: join(dataDir, "changes"),
      files,
    });
    changeJournals.set(dataDir, journal);
  }
  return journal;
}

function putsIn(dataDir: string): FilePuts {
  let puts = filePuts.get(dataDir);
  if (puts === undefined) {
    puts = createFilePuts({ directory: join(dataDir, "puts"), files });
    filePuts.set(dataDir, puts);
  }
  return puts;
}

export default definePlugin({
  provides: [MachineHost],
  apply(ctx) {
    const { dataDir } = ctx.paths;
    ctx.provide(MachineHost, {
      describe: () => ({
        hostname: hostname(),
        platform: process.platform,
        homeDirectory: homedir(),
      }),

      commandStart: (input) =>
        commandsIn(dataDir).start({
          id: input.id,
          command: input.command,
          cwd: resolvePath(input.cwd ?? "~"),
          env: input.env,
          timeoutMs: input.timeoutMs,
        }),

      commandRead: (input, { signal }) =>
        commandsIn(dataDir).read(input, signal),

      commandKill: (input) => commandsIn(dataDir).kill(input),

      read: async (input, { signal }) => {
        const path = resolvePath(input.path);
        try {
          const head = await readHead(path);
          if (pictureType(head) !== null) {
            return await readPicture(path, input.picture ?? null);
          }
          return await readText(path, input.offset ?? 0, signal);
        } catch (error) {
          return {
            status: "failed" as const,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      },

      projectSkills: (input) => findProjectSkills(resolvePath(input.directory)),

      write: (input) =>
        changesIn(dataDir).write({
          id: input.id,
          path: resolvePath(input.path),
          content: input.content,
        }),

      putFile: (input) =>
        putsIn(dataDir).put({
          ...input,
          path: resolvePath(input.path),
        }),

      edit: (input) =>
        changesIn(dataDir).edit({
          id: input.id,
          path: resolvePath(input.path),
          oldText: input.oldText,
          newText: input.newText,
        }),
    });
  },
});
