import { parentPort, workerData } from "node:worker_threads";
import { Bash, InMemoryFs } from "just-bash/browser";
import { z } from "zod";

const home = "/home/bot";
const capacity = 1024 * 1024;
const entry = z.strictObject({
  path: z
    .string()
    .startsWith(home + "/")
    .max(1024),
  modified: z.number().int(),
  data: z.string().nullable(),
});
const snapshot = z.array(entry).max(512);
const { command, image } = z
  .strictObject({
    command: z.string(),
    image: z.string(),
  })
  .parse(workerData);

const fs = new InMemoryFs(undefined, { maxTotalBytes: 2 * capacity });
await fs.mkdir(home, { recursive: true });
await fs.mkdir("/tmp", { recursive: true });
for (const file of snapshot.parse(JSON.parse(image))) {
  if (fs.resolvePath("/", file.path) !== file.path)
    throw new Error("Invalid memory file path.");
  if (file.data === null) await fs.mkdir(file.path, { recursive: true });
  else
    fs.writeFileSync(file.path, Buffer.from(file.data, "base64"), undefined, {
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
    maxLoopIterations: 1000,
    maxExecutionTimeMs: 3000,
    maxOutputSize: 32768,
    maxLiveBytes: 16 * capacity,
    maxStringLength: 2 * capacity,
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

async function save() {
  if ((await fs.exists(home)) && !(await fs.lstat(home)).isDirectory)
    throw new Error("Cannot replace the memory home with a file.");
  const files: z.infer<typeof entry>[] = [];
  let bytes = 0;
  for (const path of fs
    .getAllPaths()
    .filter((p) => p.startsWith(home + "/"))
    .sort()) {
    const stat = await fs.lstat(path);
    bytes += stat.size + Buffer.byteLength(path);
    if (bytes > capacity || files.length >= 512 || path.length > 1024)
      throw new Error(
        "Memory home is full (1 MiB, 512 entries, 1024 characters per path). No changes saved.",
      );
    if (stat.isSymbolicLink) throw new Error("Memory links are not supported.");
    files.push({
      path,
      modified: stat.isDirectory ? 0 : stat.mtime.getTime(),
      data: stat.isDirectory
        ? null
        : Buffer.from(await fs.readFileBuffer(path)).toString("base64"),
    });
  }
  return JSON.stringify(files);
}

const { stdout, stderr, exitCode } = await bash.exec(command);
const next = exitCode === 0 ? await save() : image;
parentPort?.postMessage({
  stdout,
  stderr,
  exitCode,
  image: next === image ? null : next,
});
