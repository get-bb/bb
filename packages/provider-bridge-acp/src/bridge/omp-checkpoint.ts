import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  ompMessageCheckpointSchema,
  type OmpMessageCheckpoint,
} from "@bb/domain";
import { z } from "zod";

const entrySchema = z.looseObject({
  type: z.string(),
  id: z.string().min(1),
  parentId: z.string().nullable(),
  activeLeafId: z.string().nullable().optional(),
  message: z
    .looseObject({
      role: z.string(),
      timestamp: z.number().optional(),
      content: z.union([
        z.string(),
        z.array(
          z.looseObject({ type: z.string(), text: z.string().optional() }),
        ),
      ]),
    })
    .optional(),
});
type Entry = z.infer<typeof entrySchema>;

function agentDirectory(env: NodeJS.ProcessEnv): string {
  const home = env.HOME ?? os.homedir();
  const profile = (env.OMP_PROFILE ?? env.PI_PROFILE)?.trim();
  if (profile && profile !== "default") {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/u.test(profile))
      throw new Error("Invalid OMP profile");
    return path.join(home, ".omp", "profiles", profile, "agent");
  }
  const configured = env.PI_CODING_AGENT_DIR ?? env.OMP_AGENT_DIR;
  if (!configured) return path.join(home, ".omp", "agent");
  if (configured.startsWith("~/")) return path.join(home, configured.slice(2));
  if (!path.isAbsolute(configured))
    throw new Error("OMP needs an absolute agent directory to branch");
  return configured;
}

async function findJournal(env: NodeJS.ProcessEnv, handle: string) {
  const agent = agentDirectory(env);
  const handles = await fs
    .readFile(path.join(agent, "acp-session-handles.json"), "utf8")
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "{}";
      throw error;
    });
  const mapping = z.record(z.string(), z.string()).parse(parseLine(handles));
  const id = z.uuid().parse(mapping[z.uuid().parse(handle)] ?? handle);
  const sessions = path.join(agent, "sessions");
  const directories = await fs.readdir(sessions, { withFileTypes: true });
  const matches: string[] = [];
  for (const directory of directories) {
    if (!directory.isDirectory()) continue;
    const dir = path.join(sessions, directory.name);
    for (const file of await fs.readdir(dir, { withFileTypes: true })) {
      if (file.isFile() && file.name.endsWith(`_${id}.jsonl`))
        matches.push(path.join(dir, file.name));
    }
  }
  if (matches.length !== 1)
    throw new Error("Cannot identify a unique local OMP session file");
  return { id, file: matches[0]! };
}

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    throw new Error("Incomplete OMP session journal");
  }
}

function readBranch(body: string, id: string): Entry[] {
  const lines = body.trimEnd().split("\n");
  const first = parseLine(lines[0]!);
  const hasTitle = z
    .object({ type: z.literal("title") })
    .safeParse(first).success;
  const header = z.object({
    type: z.literal("session"),
    id: z.literal(id),
    version: z.literal(3),
  });
  if (!header.safeParse(hasTitle ? parseLine(lines[1]!) : first).success) {
    throw new Error("Unknown OMP journal version or session identity");
  }
  const entries = new Map<string, Entry>();
  let leaf: string | null = null;
  for (let i = hasTitle ? 2 : 1; i < lines.length; i++) {
    const parsed = entrySchema.safeParse(parseLine(lines[i]!));
    if (!parsed.success)
      throw new Error("Unsupported entry in OMP session journal");
    const entry = parsed.data;
    if (entries.has(entry.id)) throw new Error("Duplicate OMP entry id");
    entries.set(entry.id, entry);
    leaf = entry.activeLeafId === undefined ? entry.id : entry.activeLeafId;
  }
  const branch: Entry[] = [];
  while (leaf !== null) {
    const entry = entries.get(leaf);
    if (entry === undefined) throw new Error("Broken OMP session ancestry");
    entries.delete(leaf);
    branch.push(entry);
    leaf = entry.parentId;
  }
  return branch.reverse();
}

function textOf(entry: Entry): string {
  const content = entry.message?.content;
  if (typeof content === "string") return content;
  return (
    content
      ?.filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("") ?? ""
  );
}

function cutBranch(branch: Entry[], point: OmpMessageCheckpoint): Entry[] {
  const matches: {
    first: number;
    last: number;
    time: number;
    anchor: Pick<OmpMessageCheckpoint, "length" | "inputPrefix">;
  }[] = [];
  for (const [first, entry] of branch.entries()) {
    if (entry.type !== "message" || entry.message?.role !== point.role)
      continue;
    const content = entry.message.content;
    const images =
      Array.isArray(content) && point.role === "user"
        ? content.filter((block) => block.type === "image").length
        : 0;
    let text = textOf(entry);
    const anchor =
      point.onDisk &&
      images === 0 &&
      text.includes("[image attachment on disk:")
        ? point.onDisk
        : point;
    if (images !== anchor.images) continue;
    if (!text && anchor.length !== 0) continue;
    let last = first;
    if (point.role === "assistant") {
      while (text.trim().length < point.length && last + 1 < branch.length) {
        const next = branch[last + 1]!;
        if (
          next.type === "message" &&
          (next.message?.role !== "assistant" || !textOf(next))
        )
          break;
        last++;
        if (next.type === "message") text += textOf(next);
      }
    }
    text = text.trim();
    if (
      point.role === "user" &&
      text.length > anchor.length &&
      /<\/(?:system_instructions|system-notice|system-reminder)>\s*$/u.test(
        text.slice(0, text.length - anchor.length),
      )
    ) {
      text = text.slice(text.length - anchor.length);
    }
    if (
      text.length !== anchor.length ||
      createHash("sha256").update(text).digest("hex") !== anchor.digest
    )
      continue;
    const end = branch[last]!;
    const time =
      point.role === "user"
        ? entry.message.timestamp
        : Date.parse(String(end.timestamp));
    matches.push({ first, last, time: time ?? NaN, anchor });
  }
  const candidates =
    matches.length === 1
      ? matches
      : matches.filter(
          (match) => Math.abs(match.time - point.createdAt) < 5000,
        );
  if (candidates.length !== 1)
    throw new Error(
      "OMP could not uniquely match the selected message. No history was changed.",
    );
  const { first, last, anchor } = candidates[0]!;
  if (point.action === "before") return branch.slice(0, first);
  if (point.role === "user") {
    const retained = branch.slice(0, last + 1);
    if (anchor.inputPrefix) {
      const message = retained[last]!.message!;
      const text = textOf(retained[last]!).trim();
      const prefix = text
        .slice(0, text.length - anchor.length + anchor.inputPrefix.length)
        .trimEnd();
      const images =
        typeof message.content === "string"
          ? []
          : message.content
              .filter((block) => block.type === "image")
              .slice(0, anchor.inputPrefix.images);
      if (
        images.length !== anchor.inputPrefix.images ||
        (!prefix && !images.length)
      )
        throw new Error("Cannot restore the selected OMP input group");
      message.content = [
        ...(prefix ? [{ type: "text", text: prefix }] : []),
        ...images,
      ];
    }
    return retained;
  }
  const selected = branch[point.action === "replace" ? first : last]!;
  const message = selected.message!;
  if (
    point.action === "replace" ||
    (Array.isArray(message.content) &&
      message.content.some((block) => block.type === "toolCall"))
  ) {
    const text = point.action === "replace" ? point.text : textOf(selected);
    const {
      responseId: _response,
      contextSnapshot: _context,
      ...rest
    } = message;
    const retained = branch.slice(0, point.action === "replace" ? first : last);
    retained.push({
      ...selected,
      message: {
        ...rest,
        stopReason: "stop",
        content: [{ type: "text", text }],
      },
    });
    return retained;
  }
  return branch.slice(0, last + 1);
}

export async function forkOmpJournal(args: {
  env: NodeJS.ProcessEnv;
  cwd: string;
  sessionId: string;
  checkpoint: string;
}) {
  const point = ompMessageCheckpointSchema.parse(parseLine(args.checkpoint));
  const source = await findJournal(args.env, args.sessionId);
  const before = await fs.stat(source.file);
  const entries = cutBranch(
    readBranch(await fs.readFile(source.file, "utf8"), source.id),
    point,
  );
  if (!entries.some((entry) => entry.type === "message"))
    throw new Error("OMP cannot resume an empty checkpoint");
  const id = randomUUID();
  const timestamp = new Date().toISOString();
  const base = path.join(
    path.dirname(source.file),
    `${timestamp.replace(/[:.]/gu, "-")}_${id}`,
  );
  const file = `${base}.jsonl`;
  const header = {
    type: "session",
    version: 3,
    id,
    timestamp,
    cwd: args.cwd,
    ...(point.action === "through"
      ? { parentSession: source.file, forkTrigger: "fork" }
      : {}),
  };
  const lines = [JSON.stringify(header)];
  for (const entry of entries) {
    delete entry.activeLeafId;
    lines.push(JSON.stringify(entry));
  }
  const scratch = `${base}.tmp`;
  const artifacts = source.file.slice(0, -".jsonl".length);
  const handle = await fs.open(scratch, "wx", 0o600);
  try {
    await handle.writeFile(`${lines.join("\n")}\n`);
    await handle.sync();
    const directory = await fs
      .lstat(artifacts)
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
    if (directory?.isDirectory())
      await fs.cp(artifacts, base, {
        recursive: true,
        force: false,
        errorOnExist: true,
        filter: async (name) => {
          const info = await fs.lstat(name);
          return info.isFile() || info.isDirectory();
        },
      });
    const after = await fs.stat(source.file);
    if (
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs
    )
      throw new Error("OMP history changed while branching");
    await fs.link(scratch, file);
  } catch (error) {
    await fs.rm(base, { recursive: true, force: true });
    throw error;
  } finally {
    await handle.close();
    await fs.unlink(scratch);
  }
  return {
    id,
    async remove() {
      await fs.rm(file, { force: true });
      await fs.rm(base, { recursive: true, force: true });
    },
  };
}
