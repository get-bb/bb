import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { MarkdownStorage } from "tiptap-markdown";

declare module "@tiptap/core" {
  interface Storage {
    markdown: MarkdownStorage & {
      parser: {
        md: {
          parse(
            src: string,
            env: Record<string, unknown>,
          ): { level: number; nesting: number; map: [number, number] | null }[];
          parseInline(
            src: string,
            env: Record<string, unknown>,
          ): {
            children:
              | {
                  type: string;
                  content: string;
                  attrs: [string, string][] | null;
                }[]
              | null;
          }[];
          linkify: {
            match(
              text: string,
            ): { index: number; lastIndex: number; url: string }[] | null;
          };
          utils: { unescapeAll(text: string): string };
        };
        parse(content: string, options?: { inline?: boolean }): string;
      };
      serializer: { serialize(content: ProseMirrorNode): string };
    };
  }
}
