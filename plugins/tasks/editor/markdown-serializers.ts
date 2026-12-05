import type { Editor } from "@tiptap/core";
import Link from "@tiptap/extension-link";
import type { Mark, Node as ProseMirrorNode } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import { defaultMarkdownSerializer } from "prosemirror-markdown";
import type { MarkdownMarkSpec, MarkdownNodeSpec } from "tiptap-markdown";

interface MarkdownParserInstance {
  linkify: {
    match(
      text: string,
    ): { index: number; lastIndex: number; url: string }[] | null;
  };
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
  utils: {
    unescapeAll(text: string): string;
  };
}

function markdownIt(editor: Editor): MarkdownParserInstance | null {
  const storage = editor.storage as {
    markdown?: { parser?: { md?: MarkdownParserInstance } };
  };
  return storage.markdown?.parser?.md ?? null;
}

function isBareLink(
  editor: Editor,
  mark: Mark,
  parent: ProseMirrorNode,
  index: number,
): boolean {
  if (index < 0 || index >= parent.childCount) return false;
  const node = parent.child(index);
  if (
    !node.isText ||
    !node.text ||
    node.text !== mark.attrs.href ||
    mark.attrs.title ||
    node.marks.length !== 1 ||
    (parent.maybeChild(index - 1)?.marks.length ?? 0) > 0 ||
    (parent.maybeChild(index + 1)?.marks.length ?? 0) > 0
  ) {
    return false;
  }
  const md = markdownIt(editor);
  if (!md) return false;
  const before = parent.maybeChild(index - 1)?.textContent ?? "";
  const after = parent.maybeChild(index + 1)?.textContent ?? "";
  const matches = md.linkify.match(before + node.text + after);
  if (
    !matches?.some(
      (match) =>
        match.index === before.length &&
        match.lastIndex === before.length + node.text!.length &&
        match.url === mark.attrs.href,
    )
  ) {
    return false;
  }
  const inline = md.parseInline(node.text, {})[0]?.children ?? [];
  return (
    inline.length === 3 &&
    inline[0]!.type === "link_open" &&
    (inline[0]!.attrs?.some(
      ([name, value]) => name === "href" && value === node.text,
    ) ??
      false) &&
    inline[1]!.type === "text" &&
    inline[1]!.content === node.text &&
    inline[2]!.type === "link_close"
  );
}

const bareLinkCache = new WeakMap<
  object,
  WeakMap<ProseMirrorNode, Map<number, boolean>>
>();

function bareLink(
  state: object,
  editor: Editor,
  mark: Mark,
  parent: ProseMirrorNode,
  index: number,
): boolean {
  let byParent = bareLinkCache.get(state);
  if (!byParent) {
    byParent = new WeakMap();
    bareLinkCache.set(state, byParent);
  }
  let byIndex = byParent.get(parent);
  if (!byIndex) {
    byIndex = new Map();
    byParent.set(parent, byIndex);
  }
  const cached = byIndex.get(index);
  if (cached !== undefined) return cached;
  const result = isBareLink(editor, mark, parent, index);
  byIndex.set(index, result);
  return result;
}

const textMarkdown: MarkdownNodeSpec = {
  serialize(state, node, parent, index) {
    const rawText = node.text ?? "";
    const link = node.marks.find((mark) => mark.type.name === "link");
    if (link && bareLink(state, this.editor, link, parent, index)) {
      state.text(rawText, false);
      return;
    }
    const hasStrike = (candidate: ProseMirrorNode | null) =>
      candidate?.marks.some((mark) => mark.type.name === "strike") ?? false;
    const strikeBefore =
      hasStrike(node) || hasStrike(parent.maybeChild(index - 1));
    const strikeAfter =
      hasStrike(node) || hasStrike(parent.maybeChild(index + 1));
    const escape = state.esc.bind(state);
    state.esc = (text, startOfLine) =>
      escape(text, startOfLine).replace(
        /(?:\\~)+/g,
        (run, offset: number, escaped: string) =>
          run.length === 2 &&
          !(offset === 0 && strikeBefore) &&
          !(offset + run.length === escaped.length && strikeAfter)
            ? "~"
            : run,
      );
    try {
      const autolink =
        "inAutolink" in state &&
        Boolean((state as { inAutolink?: unknown }).inAutolink);
      const md = markdownIt(this.editor);
      const text =
        autolink || !md
          ? rawText
          : rawText.replace(
              /&(?:#(?:x[0-9a-f]+|[0-9]+)|[a-z][a-z0-9]+);/gi,
              (entity) =>
                md.utils.unescapeAll(entity) === entity
                  ? entity
                  : "&amp;" + entity.slice(1),
            );
      state.text(text.replace(/</g, "&lt;").replace(/>/g, "&gt;"), !autolink);
    } finally {
      state.esc = escape;
    }
  },
};

const hardBreakMarkdown: MarkdownNodeSpec = {
  serialize(state) {
    state.text("<br>", false);
  },
};

export const MarkdownStarterKit = StarterKit.configure({
  codeBlock: { exitOnArrowUp: false },
  link: false,
  listKeymap: false,
  trailingNode: false,
  underline: false,
}).extend({
  addExtensions() {
    return this.parent!().map((extension) => {
      const markdown =
        extension.name === "text"
          ? textMarkdown
          : extension.name === "hardBreak"
            ? hardBreakMarkdown
            : null;
      return markdown
        ? extension.extend({ addStorage: () => ({ markdown }) })
        : extension;
    });
  },
});

export const MarkdownLink = Link.extend({
  addAttributes() {
    const { title: _title, ...attributes } = this.parent?.() ?? {};
    return attributes;
  },
  addStorage() {
    const link = defaultMarkdownSerializer.marks.link!;
    return {
      markdown: {
        serialize: {
          ...link,
          open(state, mark, parent, index) {
            return bareLink(state, this.editor, mark, parent, index)
              ? ""
              : typeof link.open === "string"
                ? link.open
                : link.open(state, mark, parent, index);
          },
          close(state, mark, parent, index) {
            return bareLink(state, this.editor, mark, parent, index - 1)
              ? ""
              : typeof link.close === "string"
                ? link.close
                : link.close(state, mark, parent, index);
          },
        },
      } satisfies MarkdownMarkSpec,
    };
  },
});
