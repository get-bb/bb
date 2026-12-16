import * as v from "valibot";
import { defineService, method, local } from "./contract.js";

const id = v.pipe(v.string(), v.nonEmpty());
export const Environments = defineService("environments", {
  location: method({
    id,
    output: v.object({
      id,
      hostId: id,
      projectId: id,
      path: v.nullable(v.string()),
    }),
  }),
});

export const fileInput = v.strictObject({ rootPath: id, path: id });
export const fileContent = v.object({
  content: v.string(),
  contentEncoding: v.picklist(["utf8", "base64"]),
  sizeBytes: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
});
export const Files = defineService("files", {
  read: local<
    (
      hostId: string,
      input: v.InferOutput<typeof fileInput>,
    ) => Promise<v.InferOutput<typeof fileContent>>
  >(),
});

type FileTarget = { path: string; rootPath?: string };
type Filter = {
  path: string;
  query?: string;
  limit?: number;
  includeHidden?: boolean;
  excludeNames?: string[];
};
type Entry = { path: string; name: string };
type Lookup<I, O> = (
  hostId: string,
  input: I,
  signal?: AbortSignal,
) => Promise<O>;
type Edit<I, O = { ok: true; progress: "complete" | "in-progress" }> = (
  hostId: string,
  input: I,
) => Promise<O>;
export type FileSnapshot = v.InferOutput<typeof fileContent> & {
  path: string;
  mimeType?: string;
  modifiedAtMs?: number;
  sha256: string;
};
export type FilePathEntry = Entry & {
  kind: "file" | "directory";
  score: number;
  positions: number[];
  rootPath: string;
};
export type FileWriteResult =
  | { outcome: "written"; sha256: string; sizeBytes: number }
  | { outcome: "conflict"; currentSha256: string | null };

export const FileBrowser = defineService("files/browse", {
  read: local<
    Lookup<
      FileTarget & ({ ref?: never } | { rootPath: string; ref: string }),
      FileSnapshot
    >
  >(),
  list: local<Lookup<Filter, { files: Entry[]; truncated: boolean }>>(),
  listPaths:
    local<
      Lookup<
        Filter & { includeFiles: boolean; includeDirectories: boolean },
        { paths: FilePathEntry[]; truncated: boolean }
      >
    >(),
});
type TreeTarget = FileTarget & { recursive?: boolean };
export const FileEdits = defineService("files/edits", {
  write: local<
    Edit<
      FileTarget & {
        content: string;
        contentEncoding?: "utf8" | "base64";
        createParents?: boolean;
        expectedSha256?: string | null;
        mode?: number;
      },
      FileWriteResult
    >
  >(),
  mkdir: local<Edit<TreeTarget>>(),
  move: local<
    Edit<{ sourcePath: string; destinationPath: string; rootPath?: string }>
  >(),
  remove: local<Edit<TreeTarget>>(),
});
export const FilePreviews = defineService("files/previews", {
  create:
    local<
      Lookup<
        { rootPath: string; ttlMs?: number },
        { baseUrl: string; expiresAtMs: number }
      >
    >(),
});
