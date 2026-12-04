import { chmodSync, existsSync, mkdirSync } from "node:fs";

/** The data directory, private to this user: 0700 for directories, 0600 for files. */
export const privateDir = (dir: string) => {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
};

export const privateFiles = (...files: ReadonlyArray<string>) => {
  for (const file of files) if (existsSync(file)) chmodSync(file, 0o600);
};
