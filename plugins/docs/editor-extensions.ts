import { getHTMLFromFragment, type Editor, type Storage } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import { Table, TableCell, TableHeader } from "@tiptap/extension-table";
import { TaskList } from "@tiptap/extension-list";
import {
  Fragment,
  type Mark,
  type Node as ProseMirrorNode,
} from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import { defaultMarkdownSerializer } from "prosemirror-markdown";
import type { MarkdownMarkSpec, MarkdownNodeSpec } from "tiptap-markdown";

type MarkdownParserInstance = Storage["markdown"]["parser"]["md"];

function markdownIt(editor: Editor): MarkdownParserInstance | null {
  const storage: Partial<Storage> = editor.storage;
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

export const MarkdownImage = Image.extend({
  addAttributes() {
    const {
      width: _width,
      height: _height,
      ...attributes
    } = this.parent?.() ?? {};
    return attributes;
  },
});

export const MarkdownTableCell = TableCell.extend({
  addAttributes() {
    const { align: _align, ...attributes } = this.parent?.() ?? {};
    return attributes;
  },
});

export const MarkdownTableHeader = TableHeader.extend({
  addAttributes() {
    const { align: _align, ...attributes } = this.parent?.() ?? {};
    return attributes;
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

export const TightTaskList = TaskList.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      tight: {
        default: true,
        parseHTML: (element) =>
          element.getAttribute("data-tight") === "true" ||
          !element.querySelector("p"),
        renderHTML: (attributes) => ({
          "data-tight": attributes.tight ? "true" : null,
        }),
      },
    };
  },
});

interface TableMarkdownState {
  out: string;
  inTable: boolean;
  write(value: string): void;
  ensureNewLine(): void;
  closeBlock(node: ProseMirrorNode): void;
  render(node: ProseMirrorNode, parent: ProseMirrorNode, index: number): void;
  renderInline(node: ProseMirrorNode): void;
}

function tableChildren(node: ProseMirrorNode): readonly ProseMirrorNode[] {
  return node.content.content;
}

function hasMergedCell(node: ProseMirrorNode): boolean {
  return node.attrs.colspan > 1 || node.attrs.rowspan > 1;
}

function isMarkdownTable(node: ProseMirrorNode): boolean {
  const [header, ...body] = tableChildren(node);
  if (!header) return false;
  if (
    tableChildren(header).some(
      (cell) =>
        cell.type.name !== "tableHeader" ||
        hasMergedCell(cell) ||
        cell.childCount > 1,
    )
  ) {
    return false;
  }
  return !body.some((row) =>
    tableChildren(row).some(
      (cell) =>
        cell.type.name === "tableHeader" ||
        hasMergedCell(cell) ||
        cell.childCount > 1,
    ),
  );
}

function renderTableCell(
  state: TableMarkdownState,
  cell: ProseMirrorNode,
): void {
  const content = cell.firstChild;
  if (!content) return;
  const start = state.out.length;
  if (content.type.name === "image") state.render(content, cell, 0);
  else if (content.childCount > 0) state.renderInline(content);
  state.out =
    state.out.slice(0, start) + state.out.slice(start).replaceAll("|", "\\|");
}

export const MarkdownTable = Table.extend({
  addStorage() {
    return {
      markdown: {
        serialize(state: TableMarkdownState, node: ProseMirrorNode) {
          if (!isMarkdownTable(node)) {
            state.write(
              getHTMLFromFragment(Fragment.from(node), node.type.schema),
            );
            state.closeBlock(node);
            return;
          }

          state.inTable = true;
          node.forEach((row, _offset, rowIndex) => {
            state.write("| ");
            row.forEach((cell, _cellOffset, cellIndex) => {
              if (cellIndex > 0) state.write(" | ");
              renderTableCell(state, cell);
            });
            state.write(" |");
            state.ensureNewLine();
            if (rowIndex === 0) {
              state.write(
                `| ${Array.from({ length: row.childCount }, () => "---").join(" | ")} |`,
              );
              state.ensureNewLine();
            }
          });
          state.closeBlock(node);
          state.inTable = false;
        },
        parse: {},
      },
    };
  },
});
