import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { MarkdownStorage } from "tiptap-markdown";

declare module "@tiptap/core" {
  interface Storage {
    markdown: MarkdownStorage & {
      parser: {
        parse(content: string, options?: { inline?: boolean }): string;
      };
      serializer: { serialize(content: ProseMirrorNode): string };
    };
  }
}
