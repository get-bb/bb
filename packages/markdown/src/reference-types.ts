import type { MarkdownLineRange } from "./local-file-link.js";

export type MarkdownReference =
  | { kind: "url"; url: string }
  | {
      kind: "file";
      path: string;
      lineRange: MarkdownLineRange | null;
      machine: string | null;
    }
  | { kind: "thread"; threadId: string; messageSeq: number | null }
  | { kind: "project"; projectId: string };

export type MarkdownReferenceSyntax =
  | "code"
  | "image"
  | "link"
  | "text"
  | "url";

export interface MarkdownReferenceLabel {
  end: number;
  inQuote: boolean;
  label: string;
  reference: MarkdownReference;
  start: number;
  syntax: MarkdownReferenceSyntax;
}
