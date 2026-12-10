import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import {
  defineTool,
  type ConversationId,
  type TaskId,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  err,
  FileError,
  ok,
  type ExecutionEnv,
  type Result,
} from "@earendil-works/pi-durable/env";
import { bool, int, nullable, obj, opt, str } from "@earendil-works/pi-schema";
import { wholeCharacters } from "./script-spool.js";
import type { AgentTool } from "./tools.js";
import { DEFAULT_TOOL_PRESENTER } from "./translate.js";

export const SCRIPT_OUTPUT_TOOL_NAME = "script_output";
export const SCRIPT_OUTPUT_FILE = "output.txt";
export const SCRIPT_OUTPUT_PAGE_BYTES = 32_768;
export const SCRIPT_OUTPUT_PAGE_MAX_BYTES = 262_144;
export const SCRIPT_OUTPUT_MAX_BYTES = 16 * 1024 * 1024;
export const SCRIPT_OUTPUTS_KEPT = 20;

const VALID_ID = /^o_[A-Za-z0-9_-]{1,64}$/u;
const SAVED_PATH = /^(o_[A-Za-z0-9_-]{1,64})\/output\.txt$/u;

export interface ScriptOutputPage {
  id: string;
  output: string;
  offset: number;
  nextOffset: number;
  totalBytes: number;
  more: boolean;
  matchedLines: number | null;
}

export interface ScriptOutputReadOptions {
  offset: number;
  maxBytes: number;
  grep?: string;
  ignoreCase?: boolean;
}

export interface ScriptOutputsArgs {
  directory: string;
  maxBytes?: number;
  maxKept?: number;
}

export interface ScriptOutputs {
  envFor(conversationId: ConversationId, taskId: TaskId): ExecutionEnv;
  read(
    conversationId: ConversationId,
    id: string,
    options: ScriptOutputReadOptions,
  ): Promise<ScriptOutputPage | undefined>;
  removeConversation(conversationId: ConversationId): Promise<void>;
  tool: AgentTool;
}

export function scriptOutputId(taskId: TaskId): string {
  return `o_${taskId}`;
}

export function savedOutputIdOf(path: string): string | undefined {
  return SAVED_PATH.exec(path)?.[1];
}

export function noScriptOutputText(
  id: string,
  kept = SCRIPT_OUTPUTS_KEPT,
): string {
  return `This thread has no saved script output ${id}. Only cut outputs from this thread are kept (the last ${kept}), and older ones are dropped.`;
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function inRange(
  name: string,
  value: number | undefined,
  fallback: number,
  most: number,
): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isInteger(value) || value < 0 || value > most) {
    throw new Error(`${name} must be a whole number from 0 to ${most}`);
  }
  return value;
}

function pageBytes(
  bytes: Uint8Array,
  offset: number,
  maxBytes: number,
): { text: string; offset: number; nextOffset: number; more: boolean } {
  const size = bytes.length;
  const from = Math.min(Math.max(0, Math.floor(offset)), size);
  const length = Math.min(Math.max(0, Math.floor(maxBytes)), size - from);
  if (length === 0) {
    return {
      text: "",
      offset: from,
      nextOffset: from,
      more: from < size,
    };
  }
  const slice = bytes.subarray(from, from + length);
  const whole = wholeCharacters(slice, from + length >= size);
  const start = from + (whole.byteOffset - slice.byteOffset);
  const nextOffset = start + whole.length;
  return {
    text: new TextDecoder().decode(whole),
    offset: start,
    nextOffset,
    more: nextOffset < size,
  };
}

function unsupported<T>(operation: string): Promise<Result<T, FileError>> {
  return Promise.resolve(
    err(
      new FileError(
        "not_supported",
        `Script output storage does not support ${operation}`,
      ),
    ),
  );
}

export function createScriptOutputs(args: ScriptOutputsArgs): ScriptOutputs {
  const maxBytes = args.maxBytes ?? SCRIPT_OUTPUT_MAX_BYTES;
  const maxKept = args.maxKept ?? SCRIPT_OUTPUTS_KEPT;

  const conversationDir = (conversationId: ConversationId): string =>
    join(args.directory, `c_${conversationId}`);

  const filePath = (conversationId: ConversationId, id: string): string =>
    join(conversationDir(conversationId), `${id}.txt`);

  async function prune(
    conversationId: ConversationId,
    keepFile: string,
  ): Promise<void> {
    const dir = conversationDir(conversationId);
    const names = (await readdir(dir).catch(() => [])).filter((name) =>
      name.endsWith(".txt"),
    );
    if (names.length <= maxKept) {
      return;
    }
    const dated = await Promise.all(
      names.map(async (name) => {
        const info = await stat(join(dir, name)).catch(() => null);
        return { name, mtimeMs: info?.mtimeMs ?? 0 };
      }),
    );
    dated.sort((a, b) => {
      if (a.name === keepFile) {
        return -1;
      }
      if (b.name === keepFile) {
        return 1;
      }
      return b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name);
    });
    await Promise.all(
      dated
        .slice(maxKept)
        .map((entry) => rm(join(dir, entry.name), { force: true })),
    );
  }

  async function save(
    conversationId: ConversationId,
    id: string,
    content: string | Uint8Array,
  ): Promise<void> {
    const encoded =
      typeof content === "string" ? new TextEncoder().encode(content) : content;
    const kept =
      encoded.length <= maxBytes
        ? encoded
        : wholeCharacters(encoded.subarray(0, maxBytes), false);
    const dir = conversationDir(conversationId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const target = filePath(conversationId, id);
    const temp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    await writeFile(temp, kept, { mode: 0o600 });
    await rename(temp, target);
    await prune(conversationId, `${id}.txt`);
  }

  function envFor(
    conversationId: ConversationId,
    taskId: TaskId,
  ): ExecutionEnv {
    const id = scriptOutputId(taskId);
    return {
      id: "bb-script-outputs",
      cwd: "",
      createTempDir: async (_prefix, context: Context) => {
        if (context.abortSignal?.aborted === true) {
          return err(new FileError("aborted", "Operation aborted"));
        }
        return ok(id);
      },
      writeFile: async (path, content, context: Context) => {
        if (context.abortSignal?.aborted === true) {
          return err(new FileError("aborted", "Operation aborted", path));
        }
        const savedId = savedOutputIdOf(path);
        if (savedId === undefined) {
          return err(
            new FileError(
              "not_supported",
              "Only script text output is kept",
              path,
            ),
          );
        }
        try {
          await save(conversationId, savedId, content);
          return ok(undefined);
        } catch (error) {
          return err(
            new FileError(
              "unknown",
              error instanceof Error ? error.message : String(error),
              path,
              error instanceof Error ? error : undefined,
            ),
          );
        }
      },
      absolutePath: () => unsupported("absolutePath"),
      joinPath: () => unsupported("joinPath"),
      readTextFile: () => unsupported("readTextFile"),
      openTextLineReader: () => unsupported("openTextLineReader"),
      readTextLines: () => unsupported("readTextLines"),
      readBinaryFile: () => unsupported("readBinaryFile"),
      openBinaryReader: () => unsupported("openBinaryReader"),
      appendFile: () => unsupported("appendFile"),
      truncateFile: () => unsupported("truncateFile"),
      flushFile: () => unsupported("flushFile"),
      flushDir: () => unsupported("flushDir"),
      renameFile: () => unsupported("renameFile"),
      fileInfo: () => unsupported("fileInfo"),
      listDir: () => unsupported("listDir"),
      openDirReader: () => unsupported("openDirReader"),
      watch: () => unsupported("watch"),
      canonicalPath: () => unsupported("canonicalPath"),
      exists: () => unsupported("exists"),
      createDir: () => unsupported("createDir"),
      remove: () => unsupported("remove"),
      createTempFile: () => unsupported("createTempFile"),
      exec: () =>
        Promise.resolve(
          err(
            Object.assign(
              new Error("Script output storage cannot run commands"),
              { code: "shell_unavailable" as const },
            ),
          ),
        ),
      cleanup: async () => undefined,
    };
  }

  async function read(
    conversationId: ConversationId,
    id: string,
    options: ScriptOutputReadOptions,
  ): Promise<ScriptOutputPage | undefined> {
    if (!VALID_ID.test(id)) {
      return undefined;
    }
    const target = filePath(conversationId, id);
    if (options.grep !== undefined) {
      if (options.grep.length === 0) {
        throw new Error("grep must not be empty");
      }
      let matcher: RegExp;
      try {
        matcher = new RegExp(
          options.grep,
          options.ignoreCase === true ? "iu" : "u",
        );
      } catch (error) {
        throw new Error(
          `Invalid grep pattern: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      let raw: string;
      try {
        raw = await readFile(target, "utf8");
      } catch (error) {
        if (isMissing(error)) {
          return undefined;
        }
        throw error;
      }
      const lines = raw.split("\n");
      if (lines.at(-1) === "") {
        lines.pop();
      }
      const matches: string[] = [];
      for (let index = 0; index < lines.length; index += 1) {
        const line = (lines[index] ?? "").replace(/\r$/u, "");
        if (matcher.test(line)) {
          matches.push(`${index + 1}: ${line}`);
        }
      }
      const encoded = new TextEncoder().encode(matches.join("\n"));
      const page = pageBytes(encoded, options.offset, options.maxBytes);
      return {
        id,
        output: page.text,
        offset: page.offset,
        nextOffset: page.nextOffset,
        totalBytes: encoded.length,
        more: page.more,
        matchedLines: matches.length,
      };
    }

    let size: number;
    try {
      size = (await stat(target)).size;
    } catch (error) {
      if (isMissing(error)) {
        return undefined;
      }
      throw error;
    }
    const from = Math.min(Math.max(0, Math.floor(options.offset)), size);
    const length = Math.min(
      Math.max(0, Math.floor(options.maxBytes)),
      size - from,
    );
    if (length === 0) {
      return {
        id,
        output: "",
        offset: from,
        nextOffset: from,
        totalBytes: size,
        more: from < size,
        matchedLines: null,
      };
    }
    const handle = await open(target, "r");
    try {
      const buffer = new Uint8Array(length);
      const { bytesRead } = await handle.read(buffer, 0, length, from);
      const slice = buffer.subarray(0, bytesRead);
      const whole = wholeCharacters(slice, from + bytesRead >= size);
      const start = from + (whole.byteOffset - slice.byteOffset);
      const nextOffset = start + whole.length;
      return {
        id,
        output: new TextDecoder().decode(whole),
        offset: start,
        nextOffset,
        totalBytes: size,
        more: nextOffset < size,
        matchedLines: null,
      };
    } finally {
      await handle.close();
    }
  }

  async function removeConversation(
    conversationId: ConversationId,
  ): Promise<void> {
    await rm(conversationDir(conversationId), { recursive: true, force: true });
  }

  const parameters = obj({
    id: str({
      description:
        "The saved output's id, like o_42, from a cut script result.",
    }),
    offset: opt(
      int({
        description:
          "Byte to read from; 0 when absent. Pass the next_offset of the page before to read on.",
      }),
    ),
    max_bytes: opt(
      int({
        description: `The most bytes to return. Default ${SCRIPT_OUTPUT_PAGE_BYTES}, at most ${SCRIPT_OUTPUT_PAGE_MAX_BYTES}.`,
      }),
    ),
    grep: opt(
      str({
        description:
          "Optional JavaScript regular expression. When set, returns only matching lines prefixed with 1-based line numbers.",
      }),
    ),
    ignore_case: opt(
      bool({
        description:
          "When true, grep matches case-insensitively. Default false.",
      }),
    ),
  });

  const toolRegistration = defineTool<typeof parameters>({
    name: SCRIPT_OUTPUT_TOOL_NAME,
    description:
      "Read or search the full output of a script whose result was cut at the token limit, one page at a time by byte offset. Pass the id named in the cut output (like o_42), and optionally grep to return only matching lines with line numbers. Nothing is remembered between calls: pass next_offset to read on.",
    parameters,
    replay: "safe",
    structuredOutputSchema: obj({
      id: str(),
      output: str(),
      offset: int(),
      next_offset: int(),
      total_bytes: int(),
      more: bool(),
      matched_lines: nullable(int()),
    }),
    execute: async (input, api) => {
      const found = await read(api.conversationId, input.id, {
        offset: inRange("offset", input.offset, 0, Number.MAX_SAFE_INTEGER),
        maxBytes: inRange(
          "max_bytes",
          input.max_bytes,
          SCRIPT_OUTPUT_PAGE_BYTES,
          SCRIPT_OUTPUT_PAGE_MAX_BYTES,
        ),
        ...(input.grep === undefined ? {} : { grep: input.grep }),
        ...(input.ignore_case === undefined
          ? {}
          : { ignoreCase: input.ignore_case }),
      });
      if (found === undefined) {
        throw new Error(noScriptOutputText(input.id, maxKept));
      }
      const page = {
        id: found.id,
        output: found.output,
        offset: found.offset,
        next_offset: found.nextOffset,
        total_bytes: found.totalBytes,
        more: found.more,
        matched_lines: found.matchedLines,
      };
      const text =
        page.matched_lines === 0
          ? `No lines in ${page.id} matched /${input.grep}/${input.ignore_case === true ? "i" : ""}.`
          : page.matched_lines !== null
            ? `${page.id}: ${page.matched_lines} matching ${page.matched_lines === 1 ? "line" : "lines"}, bytes ${page.offset} to ${page.next_offset} of ${page.total_bytes}${page.more ? " (more follows)" : ""}:\n${page.output}`
            : `${page.id}: bytes ${page.offset} to ${page.next_offset} of ${page.total_bytes}${page.more ? " (more follows)" : ""}:\n${page.output}`;
      return {
        output: [{ type: "text", text }],
        structuredOutput: page,
        details: {
          id: page.id,
          offset: page.offset,
          next_offset: page.next_offset,
          total_bytes: page.total_bytes,
          matched_lines: page.matched_lines,
        },
      };
    },
  });

  return {
    envFor,
    read,
    removeConversation,
    tool: {
      tool: toolRegistration as ToolRegistration,
      presenter: DEFAULT_TOOL_PRESENTER,
    },
  };
}
