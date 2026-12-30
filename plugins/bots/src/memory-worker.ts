import { isUint8Array } from "node:util/types";
import { parentPort, workerData } from "node:worker_threads";
import { Bash, InMemoryFs } from "just-bash/browser";
import { z } from "zod";

const home = "/home/bot";
const capacity = 64 * 1024 * 1024;
const maxEntries = 16384;
const entry = z.strictObject({
  path: z
    .string()
    .startsWith(home + "/")
    .max(1024),
  modified: z.number().int(),
  data: z.custom<Uint8Array>(isUint8Array).nullable(),
});
const { command, files } = z
  .strictObject({
    command: z.string(),
    files: z.array(entry).max(maxEntries),
  })
  .parse(workerData);

const fs = new InMemoryFs(undefined, { maxTotalBytes: 2 * capacity });
await fs.mkdir(home, { recursive: true });
await fs.mkdir("/tmp", { recursive: true });
const previous = new Map(files.map((file) => [file.path, file]));
for (const file of files) {
  if (fs.resolvePath("/", file.path) !== file.path)
    throw new Error("Invalid memory file path.");
  if (file.data === null) await fs.mkdir(file.path, { recursive: true });
  else
    fs.writeFileSync(file.path, file.data, undefined, {
      mtime: new Date(file.modified),
    });
}

const bash = new Bash({
  fs,
  cwd: home,
  env: { HOME: home, USER: "bot" },
  executionLimitProfile: "hardened",
  executionLimits: {
    maxCommandCount: 1000,
    maxLoopIterations: 100000,
    maxExecutionTimeMs: 10000,
    maxOutputSize: 32768,
    maxInputBytes: 2 * capacity,
    maxLiveBytes: 2 * capacity,
    maxStringLength: capacity,
  },
  commands: [
    "echo",
    "cat",
    "printf",
    "ls",
    "mkdir",
    "rmdir",
    "touch",
    "rm",
    "cp",
    "mv",
    "pwd",
    "head",
    "tail",
    "wc",
    "stat",
    "grep",
    "rg",
    "sed",
    "awk",
    "sort",
    "uniq",
    "cut",
    "paste",
    "tr",
    "nl",
    "tee",
    "find",
    "basename",
    "dirname",
    "tree",
    "du",
    "true",
    "false",
    "jq",
    "diff",
    "date",
    "seq",
    "bash",
    "sh",
  ],
});

const changes: z.infer<typeof entry>[] = [];
const { stdout, stderr, exitCode } = await bash.exec(command);
if (exitCode === 0) {
  if ((await fs.exists(home)) && !(await fs.lstat(home)).isDirectory)
    throw new Error("Cannot replace the memory home with a file.");
  let bytes = 0;
  let count = 0;
  for (const path of fs.getAllPaths()) {
    if (!path.startsWith(home + "/")) continue;
    const stat = await fs.lstat(path);
    bytes += stat.size + Buffer.byteLength(path);
    count++;
    if (bytes > capacity || count > maxEntries || path.length > 1024)
      throw new Error(
        "Memory home is full (64 MiB, 16,384 entries, 1024 characters per path). No changes saved.",
      );
    if (stat.isSymbolicLink) throw new Error("Memory links are not supported.");
    const old = previous.get(path);
    previous.delete(path);
    const modified = stat.isDirectory ? 0 : stat.mtime.getTime();
    const data = stat.isDirectory ? null : await fs.readFileBuffer(path);
    if (
      old &&
      old.modified === modified &&
      (data === old.data ||
        (data && old.data && Buffer.compare(data, old.data) === 0))
    )
      continue;
    changes.push({ path, modified, data });
  }
}

parentPort?.postMessage({
  stdout,
  stderr,
  exitCode,
  changes,
  removed: exitCode === 0 ? [...previous.keys()] : [],
});
