import type { ComponentType } from "react";
import * as v from "valibot";
import { defineService, slot } from "./contract.js";

const title = v.pipe(v.string(), v.nonEmpty());
const renderer = v.strictObject({ title, description: v.optional(v.string()) });
const file = v.strictObject({
  title,
  extensions: v.array(v.string()),
  filenames: v.optional(v.array(v.string())),
});
const fence = v.strictObject({
  languages: v.pipe(v.array(v.string()), v.nonEmpty()),
});
type Original = { Original: ComponentType };
type Document = Original & { path: string; overflow: "wrap" | "scroll" };
type Contents = { path: string; content: string };

export type FileProps = Original & {
  path: string;
  source: {
    kind: "workspace" | "host" | "thread-storage";
    threadId: string | null;
    environmentId: string | null;
    projectId: string | null;
    hostId?: string;
  };
  lineRange: { startLineNumber: number; endLineNumber: number } | null;
};
export type CodeProps = Document & {
  content: string;
  highlightedLines: { start: number; end: number } | null;
};
export type DiffProps = Document & {
  patch: string;
  view: "unified" | "split";
  showLineNumbers: boolean;
  fullFileContents: { old: Contents; new: Contents } | null;
};
export type FenceProps = Original & {
  code: string;
  language: string;
  status: "streaming" | "closed" | "unclosed";
  index: number;
  message: {
    id: string;
    threadId: string;
    turnId: string | null;
    projectId: string | null;
  };
};

export const FileOpeners = defineService(
  "files/openers",
  {
    file: Object.freeze({ ...slot<FileProps>(), options: file }),
  },
  { on: "app" },
);
export const CodeRenderers = defineService(
  "files/code",
  {
    code: Object.freeze({ ...slot<CodeProps>(), options: renderer }),
  },
  { on: "app" },
);
export const DiffRenderers = defineService(
  "files/diff",
  {
    diff: Object.freeze({ ...slot<DiffProps>(), options: renderer }),
  },
  { on: "app" },
);
export const FenceRenderers = defineService(
  "threads/fences",
  {
    fence: Object.freeze({ ...slot<FenceProps>(), options: fence }),
  },
  { on: "app" },
);

export function readRenderer(value: unknown) {
  return Object.freeze(v.parse(renderer, value));
}
export function readFile(value: unknown) {
  const options = v.parse(file, value);
  Object.freeze(options.extensions);
  if (options.filenames) Object.freeze(options.filenames);
  return Object.freeze(options);
}
export function readFence(value: unknown) {
  const options = v.parse(fence, value);
  Object.freeze(options.languages);
  return Object.freeze(options);
}
