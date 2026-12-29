import { appendFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

const readdir = fs.readdir.bind(fs);

export const STUCK_FOLDER_NAME = "stuck";
export const STUCK_FOLDER_PIPE = "pipe";

Object.assign(fs, {
  readdir: async (
    directory: string,
    options: Parameters<typeof readdir>[1],
  ) => {
    const log = process.env.FOLDER_READS_LOG;
    if (log !== undefined) {
      appendFileSync(log, `${process.pid} ${directory}\n`);
    }
    if (path.basename(directory) === STUCK_FOLDER_NAME) {
      const pipe = await fs.open(path.join(directory, STUCK_FOLDER_PIPE), "r");
      await pipe.close();
    }
    return readdir(directory, options);
  },
});
