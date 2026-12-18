// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import Image from "@tiptap/extension-image";
import { TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import { TaskItem } from "@tiptap/extension-list";
import { Markdown } from "tiptap-markdown";
import {
  MarkdownLink,
  MarkdownStarterKit,
  MarkdownTable,
  TightTaskList,
} from "./editor-extensions";
import { describe, expect, it } from "vitest";
import { loadMarkdownBlocks, saveMarkdownBlocks } from "./markdown-blocks";
import { HtmlBlock, HtmlSource } from "./raw-html";

const VIDEO = `<div style="margin-block: 1rem;">
  <video src="/a.mp4" autoplay loop muted playsinline></video>
</div>`;

const DOCUMENT = `${[
  "# Release notes",
  "Press <kbd>Ctrl</kbd>+<kbd>K</kbd> to open the <strong>command menu</strong>.",
  VIDEO,
  '> <div>\n> <video src="/q.mp4"></video>\n> </div>',
  "- [x] Done\n- [ ] Todo",
  "**Note**\nthis line stays wrapped.",
  "| a | b |\n|---|:-:|\n| one<br>two | <kbd>k</kbd> |",
  "<p>Intro</p><style",
  "## After unclosed HTML",
  "See [the docs][ref] and _underscores_.",
  "<!-- a comment -->",
  "1. one\n1. two",
  "Original body.",
  '[ref]: https://example.com "Title"',
].join("\n\n")}\n`;

function open(markdown: string, display = (source: string) => source) {
  const editor = new Editor({
    extensions: [
      MarkdownStarterKit,
      MarkdownLink.configure({ openOnClick: false, autolink: true }),
      Image,
      TightTaskList,
      TaskItem.configure({ nested: true }),
      MarkdownTable.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      HtmlBlock,
      HtmlSource,
      Markdown.configure({
        html: true,
        tightLists: true,
        bulletListMarker: "-",
        linkify: true,
      }),
    ],
    content: "",
  });
  const blocks = loadMarkdownBlocks(editor, markdown, display, false);
  const serialize = (nodes: Node[]) =>
    editor.storage.markdown.serializer.serialize(
      editor.schema.topNodeType.create(null, nodes),
    );
  const save = () => saveMarkdownBlocks(editor, blocks, serialize);
  return { editor, save, blocks, serialize };
}

function textPosition(editor: Editor, text: string) {
  let position = -1;
  editor.state.doc.descendants((node, pos) => {
    if (position < 0 && node.isText && node.text?.includes(text))
      position = pos + node.text.indexOf(text);
  });
  return position;
}

function topLevelRange(editor: Editor, text: string) {
  let range = { from: 0, to: 0 };
  editor.state.doc.forEach((node, offset) => {
    if (!range.to && node.textContent.includes(text))
      range = { from: offset, to: offset + node.nodeSize };
  });
  return range;
}

describe("markdown blocks", () => {
  it("keeps typing in the paragraph when image previews renew", () => {
    const note = "![map](./map.jpg)\n\nRoute north\n\n![key](./key.jpg)";
    const display = (base: string) => (source: string) =>
      source.replaceAll("](./", "](" + base + "/");
    const { editor, blocks, save, serialize } = open(note, display("/v1"));
    try {
      editor.commands.setTextSelection(textPosition(editor, "north"));
      editor.commands.insertContent("due ");
      const caret = editor.state.selection.toJSON();
      const refreshed = loadMarkdownBlocks(
        editor,
        save(),
        display("/v2"),
        false,
        {
          loaded: blocks,
          serialize,
          refreshMedia: true,
        },
      );
      expect(editor.state.doc.firstChild?.attrs.src).toBe("/v2/map.jpg");
      expect(editor.state.doc.lastChild?.attrs.src).toBe("/v2/key.jpg");
      expect(editor.state.selection.toJSON()).toEqual(caret);

      editor.view.dispatch(editor.state.tr.insertText("east of "));
      expect(saveMarkdownBlocks(editor, refreshed, serialize)).toBe(
        note.replace("north", "due east of north"),
      );
    } finally {
      editor.destroy();
    }
  });

  it("applies a same-size text edit arriving with a preview renewal", () => {
    const note = "![map](./map.jpg)\n\nRoute north";
    const { editor, blocks, serialize } = open(note);
    try {
      loadMarkdownBlocks(
        editor,
        note.replace("north", "south"),
        (source) => source.replace("./map.jpg", "/v2/map.jpg"),
        false,
        { loaded: blocks, serialize, refreshMedia: true },
      );
      expect(editor.state.doc.firstChild?.attrs.src).toBe("/v2/map.jpg");
      expect(editor.state.doc.textContent).toBe("Route south");
    } finally {
      editor.destroy();
    }
  });

  it("saves an unedited document byte for byte", () => {
    const { editor, save } = open(DOCUMENT);
    try {
      expect(save()).toBe(DOCUMENT);
    } finally {
      editor.destroy();
    }
  });

  it.each([
    [
      "the last paragraph",
      (editor: Editor) =>
        editor.commands.insertContentAt(
          textPosition(editor, "Original body."),
          "Edited ",
        ),
      DOCUMENT.replace("Original body.", "Edited Original body."),
    ],
    [
      "the heading",
      (editor: Editor) =>
        editor.commands.insertContentAt(
          textPosition(editor, "Release"),
          "New ",
        ),
      DOCUMENT.replace("# Release notes", "# New Release notes"),
    ],
    [
      "around a deleted task list",
      (editor: Editor) => {
        const { from, to } = topLevelRange(editor, "Done");
        editor.view.dispatch(editor.state.tr.delete(from, to));
      },
      DOCUMENT.replace("- [x] Done\n- [ ] Todo\n\n", ""),
    ],
    [
      "an inserted paragraph",
      (editor: Editor) =>
        editor.view.dispatch(
          editor.state.tr.insert(
            topLevelRange(editor, "Release notes").to,
            editor.schema.nodes.paragraph!.create(
              null,
              editor.schema.text("Inserted."),
            ),
          ),
        ),
      DOCUMENT.replace(
        "# Release notes\n\n",
        "# Release notes\n\nInserted.\n\n",
      ),
    ],
  ])("rewrites only %s", (_name, edit, expected) => {
    const { editor, save } = open(DOCUMENT);
    try {
      edit(editor);
      expect(save()).toBe(expected);
    } finally {
      editor.destroy();
    }
  });

  it("parses each block on its own", () => {
    const { editor } = open(DOCUMENT);
    try {
      const headings: string[] = [];
      editor.state.doc.forEach((node) => {
        if (node.type.name === "heading") headings.push(node.textContent);
      });
      expect(headings).toEqual(["Release notes", "After unclosed HTML"]);
    } finally {
      editor.destroy();
    }
  });

  it.each([
    [
      "only reference definitions",
      "[ref]: https://example.com\n",
      "Z\n\n[ref]: https://example.com\n",
    ],
    [
      "old Mac line endings",
      "Line one\rstill\r\rSecond <div>x</div>\r",
      "ZLine one still\n\nSecond <div>x</div>\r",
    ],
    [
      "a reference title ending in a backslash",
      'See [x][r].\n\n[r]: https://e.com "a\\\\"\n',
      'ZSee [x](https://e.com).\n\n[r]: https://e.com "a\\\\"\n',
    ],
    [
      "an unclosed fence after a reference",
      "Text [l][r].\n\n[r]: https://e.com\n\n```js\nconst a = 1;\n",
      "ZText [l](https://e.com).\n\n[r]: https://e.com\n\n```js\nconst a = 1;\n",
    ],
  ])("keeps a document with %s intact", (_name, markdown, edited) => {
    const { editor, save } = open(markdown);
    try {
      expect(save()).toBe(markdown);
      editor.commands.setTextSelection(1);
      editor.commands.insertContent("Z");
      expect(save()).toBe(edited);
    } finally {
      editor.destroy();
    }
  });
});

describe("Markdown editing round trips", () => {
  it.each([
    ["- all ~1,300 records\n", "- New all ~1,300 records\n"],
    [
      "Visit https://example.com/docs\n",
      "New Visit https://example.com/docs\n",
    ],
    [
      "Visit https://example.com/docs.\n",
      "New Visit https://example.com/docs.\n",
    ],
    [
      "- Visit https://example.com/a_b?q=one&n=2\n",
      "- New Visit https://example.com/a_b?q=one&n=2\n",
    ],
    [
      "Visit https://example.com/~user\n",
      "New Visit https://example.com/~user\n",
    ],
  ])("does not add syntax when editing %s", (source, expected) => {
    const { editor, save } = open(source);
    try {
      editor.view.dispatch(
        editor.state.tr.insertText(
          "New ",
          textPosition(editor, source.includes("Visit") ? "Visit" : "all"),
        ),
      );
      expect(save()).toBe(expected);
      const reopened = open(save());
      try {
        expect(reopened.editor.state.doc.toJSON()).toEqual(
          editor.state.doc.toJSON(),
        );
      } finally {
        reopened.editor.destroy();
      }
    } finally {
      editor.destroy();
    }
  });

  it("uses paragraphs for ordinary Enter after leaving a list", () => {
    const { editor, save } = open("- Item\n");
    try {
      editor.commands.setTextSelection(textPosition(editor, "Item") + 4);
      editor.commands.keyboardShortcut("Enter");
      editor.commands.keyboardShortcut("Enter");
      editor.view.dispatch(editor.state.tr.insertText("Let me know."));
      editor.commands.keyboardShortcut("Enter");
      editor.view.dispatch(editor.state.tr.insertText("Thanks."));
      expect(save()).toBe("- Item\n\nLet me know.\n\nThanks.\n");
      expect(editor.getHTML()).not.toContain("<br");
    } finally {
      editor.destroy();
    }
  });

  it("preserves intentional hard breaks without backslash syntax", () => {
    const { editor, save } = open("- Item\n\nThanks.\n");
    try {
      editor.commands.setTextSelection(textPosition(editor, "Thanks.") + 7);
      editor.commands.setHardBreak();
      editor.commands.setHardBreak();
      editor.view.dispatch(editor.state.tr.insertText("Goodbye."));
      expect(save()).toBe("- Item\n\nThanks.<br><br>Goodbye.\n");
      const reopened = open(save());
      try {
        expect(reopened.editor.state.doc.toJSON()).toEqual(
          editor.state.doc.toJSON(),
        );
      } finally {
        reopened.editor.destroy();
      }
    } finally {
      editor.destroy();
    }
  });

  it.each(["Text\n", "- Text\n", "> Text\n"])(
    "preserves Shift+Enter at the start of %s",
    (source) => {
      const { editor, save } = open(source);
      try {
        editor.commands.setTextSelection(textPosition(editor, "Text"));
        editor.commands.keyboardShortcut("Shift-Enter");
        expect(editor.getHTML()).toContain("<br>Text");
        const reopened = open(save());
        try {
          expect(reopened.editor.state.doc.toJSON()).toEqual(
            editor.state.doc.toJSON(),
          );
        } finally {
          reopened.editor.destroy();
        }
      } finally {
        editor.destroy();
      }
    },
  );

  it.each([
    ["Text\n", "<br>\n"],
    ["- Text\n", "- <br>\n"],
    ["> Text\n", "> <br>\n"],
    ["- [ ] Text\n", "- [ ] <br>\n"],
    ["1. Text\n", "1. <br>\n"],
    ["- First\n\n  Text\n", "- First\n\n  <br>\n"],
    ["- Text\n\n  Next\n", "- <br>\n\n  Next\n"],
    ["> First\n>\n> Text\n", "> First\n>\n> <br>\n"],
    ["> Text\n>\n> Next\n", "> <br>\n>\n> Next\n"],
  ])(
    "preserves a paragraph containing only a hard break in %j",
    (source, expectedSaved) => {
      const { editor, save } = open(source);
      try {
        const start = textPosition(editor, "Text");
        editor.commands.setTextSelection({ from: start, to: start + 4 });
        editor.commands.setHardBreak();
        const saved = save();
        expect(saved).toBe(expectedSaved);
        const reopened = open(saved);
        try {
          expect(reopened.editor.state.doc.toJSON()).toEqual(
            editor.state.doc.toJSON(),
          );
          expect(reopened.editor.getHTML()).not.toContain("data-html-block");
          expect(reopened.editor.getHTML()).not.toContain("data-html-source");
        } finally {
          reopened.editor.destroy();
        }
      } finally {
        editor.destroy();
      }
    },
  );

  it.each([
    "\\~~~deleted~~",
    "Prefix \\~~~deleted~~",
    "~~deleted~~\\~",
    "~~\\~deleted~~",
    "~~deleted\\~~~",
  ])("preserves a literal tilde beside strike delimiters in %s", (line) => {
    const { editor, save } = open(
      `${line}\n\nKeep this paragraph.\n\n## Keep this heading\n\n- Keep this list item\n`,
    );
    try {
      editor.view.dispatch(
        editor.state.tr.insertText("x", textPosition(editor, "deleted") + 1),
      );
      const reopened = open(save());
      try {
        expect(reopened.editor.state.doc.toJSON()).toEqual(
          editor.state.doc.toJSON(),
        );
      } finally {
        reopened.editor.destroy();
      }
    } finally {
      editor.destroy();
    }
  });

  it.each([
    "*literal*",
    "_literal_",
    "~~literal~~",
    "[label](target)",
    "# heading",
    "- item",
    "1. item",
    "\\~literal",
    "&copy;",
    "&lt;kbd&gt;",
    "<script>alert(1)</script>",
  ])("keeps typed %s literal after reopening", (text) => {
    const { editor, save } = open("");
    try {
      editor.view.dispatch(editor.state.tr.insertText(text, 1));
      const reopened = open(save());
      try {
        expect(reopened.editor.state.doc.toJSON()).toEqual(
          editor.state.doc.toJSON(),
        );
      } finally {
        reopened.editor.destroy();
      }
    } finally {
      editor.destroy();
    }
  });

  it("keeps unedited legacy backslash lines intact when editing another paragraph", () => {
    const source =
      "- First item\n\nLet me know what you think.\\\n\\\n\nKeep this paragraph.\n";
    const { editor, save } = open(source);
    try {
      editor.view.dispatch(
        editor.state.tr.insertText("New ", textPosition(editor, "Keep")),
      );
      expect(save()).toBe(
        "- First item\n\nLet me know what you think.\\\n\\\n\nNew Keep this paragraph.\n",
      );
    } finally {
      editor.destroy();
    }
  });
});

describe("Markdown serializer safeguards", () => {
  it.each([
    "- all ~1,300 and ~~removed~~ records\n",
    "Visit [https://example.com](https://example.com)**.** now.\n",
    "Visit [https://example.com](https://example.com)*.* now.\n",
    "Visit [https://example.com](https://example.com)~~.~~ now.\n",
    "Visit [https://example.com](https://example.com)**!** now.\n",
    "Visit **(**[https://example.com](https://example.com) now.\n",
    "Visit *(*[https://example.com](https://example.com) now.\n",
    "Visit ~~(~~[https://example.com](https://example.com) now.\n",
    "Visit [the docs](https://example.com) now.\n",
    'Visit [https://example.com](https://example.com "A title") now.\n',
    "Visit **https://example.com** now.\n",
    "Visit [https://example.com**!**](https://example.com) now.\n",
    "Visit [Label<br>https://example.com](https://example.com) now.\n",
    "Visit [https://example.com<br>Label](https://example.com) now.\n",
    "Visit [https://example.com/a*](https://example.com/a*) now.\n",
    "Visit <https://example.com/?q=&copy;> now.\n",
    "[https://example.com](https://example.com)Suffix\n",
    "Prefix[https://example.com](https://example.com)\n",
    "Visit [https://example.com](https://example.com)~more\n",
    "First  \nsecond\n",
    "First<br><br>second\n",
    "| a | b |\n| --- | --- |\n| First<br>second | ~3 |\n",
  ])("preserves semantics after editing %s", (source) => {
    const { editor, save } = open(source);
    try {
      let first = -1;
      editor.state.doc.descendants((node, pos) => {
        if (first < 0 && node.isText) first = pos;
      });
      editor.view.dispatch(editor.state.tr.insertText("New ", first));
      const reopened = open(save());
      try {
        expect(reopened.editor.state.doc.toJSON()).toEqual(
          editor.state.doc.toJSON(),
        );
      } finally {
        reopened.editor.destroy();
      }
    } finally {
      editor.destroy();
    }
  });
});
