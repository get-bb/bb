import {
  config,
  describeMarkdownChildren,
  expectPiecesMatchWholeDocument,
  expectStreamedFixtureMatchesWholeDocument,
  renderPieces,
  renderWholeDocument,
  seededRandom,
  wholeDocumentRemarkPlugins,
} from "./markdown-incremental-pieces-test-helpers";
import {
  Fragment,
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import type { Root } from "mdast";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { STREAMING_MARKDOWN_FIXTURES } from "@/test/fixtures/streaming-markdown";
import {
  repairStreamingMarkdownTail,
  resolveStreamingMarkdown,
  splitStreamingMarkdown,
} from "@/components/thread/timeline/streaming-markdown-split";
import {
  createMarkdownPieceCache,
  findMarkdownPieceCandidates,
  resolveMarkdownPieces,
  type MarkdownPieceRenderConfig,
} from "./markdown-incremental-pieces";
import { MARKDOWN_HTML_SUPPORT, MarkdownHtml } from "./markdown-html";
import { normalizeMathFences } from "./markdown-math-fences";

function remarkRecordParsedSource(recorded: string[]) {
  return (_tree: Root, file: { value: unknown }): void => {
    recorded.push(String(file.value));
  };
}

function createRecordingConfig(recorded: string[]): MarkdownPieceRenderConfig {
  return {
    ...config,
    remarkPlugins: [
      ...config.remarkPlugins,
      [remarkRecordParsedSource, recorded],
    ],
  };
}

function parsedLength(recorded: readonly string[]): number {
  return recorded.reduce((total, source) => total + source.length, 0);
}

function findMarkdownElement(
  node: ReactNode,
  type: unknown,
): ReactElement<{ children?: ReactNode; node?: object }> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findMarkdownElement(child, type);
      if (found !== null) {
        return found;
      }
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode; node?: object }>(node)) {
    return null;
  }
  return node.type === type
    ? node
    : findMarkdownElement(node.props.children, type);
}

function MarkdownLinkComponent({ children }: { children?: ReactNode }) {
  return createElement("a", { "data-link": "" }, children);
}

function ConfiguredParagraph({ children }: { children?: ReactNode }) {
  return createElement("p", { "data-configured": "" }, children);
}

const OPEN_CONSTRUCT_PARAGRAPHS = Array.from(
  { length: 40 },
  (_, index) => `Paragraph ${index} ${"lorem ipsum dolor sit amet ".repeat(4)}`,
).join("\n\n");

function streamEveryCharacter(document: string, label: string): void {
  const cache = createMarkdownPieceCache();
  for (let end = 1; end <= document.length; end += 1) {
    expectPiecesMatchWholeDocument(cache, document.slice(0, end), label);
  }
}

const CURATED_DOCUMENTS: ReadonlyArray<readonly [string, string]> = [
  ["lazy list continuation", "- a\nlazy\n\n- b\n\nAfter the list."],
  ["double blank inside a list", "- a\n\n\n- b\n\n  continued\n\nAfter."],
  [
    "fence inside a list item",
    "1. Step one\n\n   ```bash\n   run\n\n   more\n   ```\n\n2. Step two\n\nDone.",
  ],
  [
    "unclosed fence",
    "Intro.\n\n```ts\nconst a = 1;\n\n    ```\n\nconst b = 2;\n\nstill code",
  ],
  ["pre html flow", "Before.\n\n<pre>\nline\n\nmore\n</pre>\n\nAfter."],
  ["comment html flow", "Before.\n\n<!-- note\n\nstill note -->\n\nAfter."],
  [
    "container directive",
    ':::note\nhello **world**\n\n::inline-vis{file="demo.html"}\n:::\n\nAfter.',
  ],
  [
    "glued math closer (#1778)",
    "Before the formula.\n\n$$T_{a}\n\\approx73$$\n\n## After\n\n- item\n- [link](https://example.com)",
  ],
  [
    "indented code continuation",
    "Para.\n\n    code one\n\n    code two\n\n> - quoted item\n\n2. ordered\n\n-\n\nAfter.",
  ],
  [
    "reference definition after use",
    "Use [the docs] here.\n\nMore text.\n\n[the docs]: https://example.com\n\nTail.",
  ],
  ["footnotes", "A claim[^1].\n\nMore.\n\n[^1]: The note.\n\nAfter."],
  ["frontmatter-like rules", "---\ntitle: x\n---\n\nBody.\n\n---\n\nMore."],
  [
    "directives",
    'Intro.\n\n::inline-vis{file="a.html"}\n\nMiddle :inline-vis[text] and 12:30.\n\n::inline-vis{file="b.html"}\n\n::unknown{x=1}',
  ],
  [
    "math",
    "Inline $$x^2$$ math.\n\n$$\n\\frac{1}{2}\n$$\n\n$$\nx\n\ny\n$$\n\n$$$\nlong\n\nfence\n$$$\n\nAfter.",
  ],
  ["mermaid", "```mermaid\ngraph TD\nA-->B\n```\n\nAfter the diagram."],
  [
    "tables",
    "| a | b |\n| - | - |\n| 1 | 2 |\n\n| c |\n| :-: |\n| 3 |\n\nAfter.",
  ],
  ["loose list", "- one\n\n- two\n\n- three\n\nAfter the list."],
  [
    "stray math delimiter",
    "Run `echo $$` to print the PID.\n\nNext paragraph.\n\n$$\n\nText after the stray line.\n\nMore.",
  ],
  [
    "blockquotes and thread ids",
    "> quoted\n> more\n\nSee thr_abcdefghij and @thread:thr_mentioned.\n\n> - item\n\nDone.",
  ],
  [
    "crlf and whitespace lines",
    "One.\r\n\r\nTwo.\n \nThree.\n\t\nFour\n\u00a0\nFive.",
  ],
];

const PAIR_SEPARATORS: readonly string[] = [
  "\n\n",
  "\n\n\n",
  "\n \n",
  "\r\n\r\n",
];

const FUZZ_BLOCKS: readonly string[] = [
  "Plain paragraph text.",
  "# Heading",
  "```ts\nconst a = 1;\n\nconst b = 2;\n```",
  "```\nunclosed fence\n\nstill code",
  "    indented code\n\n    more indented",
  "- a\n\n- b",
  "- item\nlazy continuation",
  "1. step\n\n   ```bash\n   run\n   ```",
  "> ```\n> code",
  "> 2. quoted ordered",
  "| a | b |\n| - | - |\n| 1 | 2 |",
  "$$\nx = 1\n\ny = 2\n$$",
  "$$ glued\nx\ny $$",
  "Run `echo $$` now.",
  "<pre>\npre\n\nblock</pre>",
  "<!-- comment\n\nstill comment -->",
  ":::note\nunclosed container",
  '::inline-vis{file="a.html"}',
  "[ref]: https://example.com",
  "Use [ref] here.",
  "[^1]: The note.",
  "-",
  "crlf line\r\nnext line",
];

describe("findMarkdownPieceCandidates", () => {
  it("starts pieces at unindented lines that follow a blank line", () => {
    expect(findMarkdownPieceCandidates("A.\n\nB.\n\n\nC\n  D\n\n E")).toEqual([
      4, 9,
    ]);
  });

  it("does not start pieces inside fences or math blocks", () => {
    expect(
      findMarkdownPieceCandidates("```\na\n\nb\n```\n\nc\n\n~~~\nd\n\ne"),
    ).toEqual([14, 17]);
    expect(findMarkdownPieceCandidates("$$\nx\n\ny\n$$\n\nz")).toEqual([12]);
  });

  it("keeps loose list items together and treats only spaces and tabs as blank", () => {
    expect(findMarkdownPieceCandidates("- a\n\n- b\n\nc")).toEqual([10]);
    expect(findMarkdownPieceCandidates("a\n\u00a0\nb\r\n\r\nc")).toEqual([9]);
  });
});

describe("resolveMarkdownPieces", () => {
  it.each(CURATED_DOCUMENTS)(
    "matches a single document at every character prefix: %s",
    (label, document) => {
      streamEveryCharacter(document, label);
    },
  );

  it("parses each settled code, table, list, and math piece once while a prefix grows", () => {
    const blocks = [
      "Intro paragraph.\n\n",
      "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n",
      "| a | b |\n| - | - |\n| 1 | 2 |\n\n",
      "- one\n- two\n\n",
      "After the list.\n\n",
      "$$\n\\frac{1}{2}\n$$\n\n",
      "~~~\ntilde fence\n~~~\n\n",
      "Closing paragraph.\n\n",
    ];
    const recorded: string[] = [];
    const recordingConfig = createRecordingConfig(recorded);
    const cache = createMarkdownPieceCache();
    let body = "";
    for (const block of blocks) {
      body += block;
      expect(renderPieces(cache, body, recordingConfig)).toEqual(
        renderWholeDocument(body),
      );
    }
    expect(recorded).toEqual(blocks);
  });

  it("parses a completed document once on a cold cache", () => {
    const body = normalizeMathFences(
      `${STREAMING_MARKDOWN_FIXTURES[0]?.text ?? ""}\n\nSee [the docs] and a note[^1].\n\n[the docs]: https://example.com\n\n[^1]: The note.`,
    );
    const recorded: string[] = [];
    resolveMarkdownPieces(
      createMarkdownPieceCache(),
      createRecordingConfig(recorded),
      body,
    );
    expect(recorded).toEqual([body]);
  });

  it("merges an unclosed construct through the end of the body in linear volume", () => {
    for (const opener of [":::note\n", "<!--\n", "$$$\n"]) {
      const recorded: string[] = [];
      const recordingConfig = createRecordingConfig(recorded);
      const cache = createMarkdownPieceCache();
      resolveMarkdownPieces(cache, recordingConfig, "Intro.\n\n");
      recorded.length = 0;
      const body = `Intro.\n\n${opener}${OPEN_CONSTRUCT_PARAGRAPHS}\n\nAfter.`;
      expect(renderPieces(cache, body, recordingConfig)).toEqual(
        renderWholeDocument(body),
      );
      expect(parsedLength(recorded)).toBeLessThanOrEqual(
        (body.length - "Intro.\n\n".length) * 2,
      );
    }
  });

  it("re-parses a growing unclosed construct from its start once per update", () => {
    const recorded: string[] = [];
    const recordingConfig = createRecordingConfig(recorded);
    const cache = createMarkdownPieceCache();
    resolveMarkdownPieces(cache, recordingConfig, "Intro.\n\n");
    resolveMarkdownPieces(cache, recordingConfig, "Intro.\n\n:::note\nA\n\nB");
    recorded.length = 0;
    const grown = "Intro.\n\n:::note\nA\n\nB\n\nC";
    expect(renderPieces(cache, grown, recordingConfig)).toEqual(
      renderWholeDocument(grown),
    );
    expect(recorded).toEqual([":::note\nA\n\nB\n\nC"]);
  });

  it("splits a previous piece that ended mid-block at its internal boundaries", () => {
    const recorded: string[] = [];
    const recordingConfig = createRecordingConfig(recorded);
    const cache = createMarkdownPieceCache();
    resolveMarkdownPieces(cache, recordingConfig, "Intro.\n\nPara th");
    resolveMarkdownPieces(cache, recordingConfig, "Intro.\n\nPara three.");
    recorded.length = 0;
    const grown = "Intro.\n\nPara three. More";
    expect(renderPieces(cache, grown, recordingConfig)).toEqual(
      renderWholeDocument(grown),
    );
    expect(recorded).toEqual(["Para three. More"]);
  });

  it("parses a streamed message as one document no more than a settled document plus a live tail would", () => {
    for (const { name, text } of STREAMING_MARKDOWN_FIXTURES) {
      const oneDocument: string[] = [];
      const oneDocumentConfig = createRecordingConfig(oneDocument);
      const oneDocumentCache = createMarkdownPieceCache();
      const twoDocuments: string[] = [];
      const twoDocumentsConfig = createRecordingConfig(twoDocuments);
      const settledCache = createMarkdownPieceCache();
      const tailCache = createMarkdownPieceCache();
      for (let end = 17; end < text.length; end += 17) {
        const streamed = text.slice(0, end);
        resolveMarkdownPieces(
          oneDocumentCache,
          oneDocumentConfig,
          normalizeMathFences(resolveStreamingMarkdown(streamed, true)),
        );
        const split = splitStreamingMarkdown(streamed);
        resolveMarkdownPieces(
          settledCache,
          twoDocumentsConfig,
          normalizeMathFences(split?.settled ?? ""),
        );
        resolveMarkdownPieces(
          tailCache,
          twoDocumentsConfig,
          normalizeMathFences(
            repairStreamingMarkdownTail(split?.tail ?? streamed),
          ),
        );
      }
      resolveMarkdownPieces(
        oneDocumentCache,
        oneDocumentConfig,
        normalizeMathFences(text),
      );
      expect(parsedLength(oneDocument), name).toBeLessThanOrEqual(
        parsedLength(twoDocuments) + text.length,
      );
    }
  }, 60_000);

  it("keeps settled pieces' elements and directive mounts by identity when the body grows", () => {
    const linkConfig: MarkdownPieceRenderConfig = {
      ...config,
      components: { a: MarkdownLinkComponent },
    };
    const settled =
      'Use [docs](https://example.com).\n\n::inline-vis{file="a.html"}\n\n';
    const cache = createMarkdownPieceCache();
    const first = resolveMarkdownPieces(cache, linkConfig, settled);
    expect(resolveMarkdownPieces(cache, linkConfig, settled)).toBe(first);

    const second = resolveMarkdownPieces(cache, linkConfig, `${settled}More.`);
    const firstLink = findMarkdownElement(
      first.children,
      MarkdownLinkComponent,
    );
    const secondLink = findMarkdownElement(
      second.children,
      MarkdownLinkComponent,
    );
    if (firstLink === null || secondLink === null) {
      throw new Error("Expected a rendered link component");
    }
    expect(second.children.slice(0, first.children.length)).toEqual(
      first.children,
    );
    first.children.forEach((child, index) => {
      expect(second.children[index]).toBe(child);
    });
    expect(secondLink).toBe(firstLink);
    expect(second.mounts[0]).toBe(first.mounts[0]);
    expect(describeMarkdownChildren(second.children, second.mounts)).toEqual(
      renderWholeDocument(`${settled}More.`, linkConfig),
    );
  });

  it("re-renders every piece when the render configuration changes", () => {
    const body = "Intro.\n\nMiddle paragraph.\n\n";
    const configured: MarkdownPieceRenderConfig = {
      ...config,
      components: { p: ConfiguredParagraph },
    };
    const cache = createMarkdownPieceCache();
    resolveMarkdownPieces(cache, config, "Intro.\n\n");
    resolveMarkdownPieces(cache, config, body);

    expect(renderPieces(cache, body, configured)).toEqual(
      renderWholeDocument(body, configured),
    );
    expect(renderPieces(cache, `${body}Tail.`, configured)).toEqual(
      renderWholeDocument(`${body}Tail.`, configured),
    );
    expect(renderPieces(cache, `${body}Tail.`, config)).toEqual(
      renderWholeDocument(`${body}Tail.`),
    );
  });

  it("falls back to one document for late definitions and leaves the mode when the prefix changes", () => {
    const cache = createMarkdownPieceCache();
    const settled = "Use [docs].\n\nMore.\n\n";
    const before = resolveMarkdownPieces(cache, config, settled);
    const withDefinition = `${settled}[docs]: https://example.com\n\n`;
    expect(renderPieces(cache, withDefinition)).toEqual(
      renderWholeDocument(withDefinition),
    );
    expect(renderPieces(cache, `${withDefinition}Tail.`).html).toContain(
      '<a href="https://example.com">docs</a>',
    );
    expect(cache.latchedWholeDocumentPrefix).toBe(withDefinition);
    expect(renderPieces(cache, "Rewritten.\n\nBody.")).toEqual(
      renderWholeDocument("Rewritten.\n\nBody."),
    );
    expect(cache.latchedWholeDocumentPrefix).toBeNull();
    expect(before.children).toHaveLength(3);
  });

  it("matches a single document for every prefix of seeded block sequences", () => {
    for (let seed = 1; seed <= 24; seed += 1) {
      const next = seededRandom(seed);
      const blocks = Array.from(
        { length: 3 + Math.floor(next() * 5) },
        () => FUZZ_BLOCKS[Math.floor(next() * FUZZ_BLOCKS.length)] ?? "",
      );
      streamEveryCharacter(
        blocks
          .map(
            (block, index) =>
              `${index === 0 ? "" : (PAIR_SEPARATORS[Math.floor(next() * PAIR_SEPARATORS.length)] ?? "")}${block}`,
          )
          .join(""),
        `seed ${seed}`,
      );
    }
  }, 60_000);

  it.each(
    STREAMING_MARKDOWN_FIXTURES.filter(({ name }) => name !== "pathological"),
  )(
    "matches single documents for every streamed chunk of the $name fixture",
    expectStreamedFixtureMatchesWholeDocument,
    60_000,
  );
});

describe("resolveMarkdownPieces html", () => {
  const htmlConfig: MarkdownPieceRenderConfig = {
    ...config,
    html: MARKDOWN_HTML_SUPPORT,
  };
  const HTML_TEXT = `${STREAMING_MARKDOWN_FIXTURES[0]?.text ?? ""}\n\nPress <kbd>Ctrl</kbd> to copy.\n\n<details>\n<summary>More</summary>\n\nHidden **bold**.\n\n- one\n- two\n\n</details>\n\nAfter <sub>note</sub>.\n\n${STREAMING_MARKDOWN_FIXTURES[1]?.text ?? ""}`;

  function withoutWhitespace(html: string): string {
    return html.replaceAll(/\s+/gu, "");
  }

  function renderHtmlWholeDocument(body: string): string {
    return withoutWhitespace(
      renderToStaticMarkup(
        createElement(MarkdownHtml, {
          children: body,
          components: htmlConfig.components,
          rehypePlugins: htmlConfig.rehypePlugins,
          remarkPlugins: wholeDocumentRemarkPlugins(htmlConfig, []),
        }),
      ),
    );
  }

  function renderHtmlPieces(
    cache: ReturnType<typeof createMarkdownPieceCache>,
    renderConfig: MarkdownPieceRenderConfig,
    body: string,
  ): string {
    return withoutWhitespace(
      describeMarkdownChildren(
        resolveMarkdownPieces(cache, renderConfig, body).children,
        [],
      ).html,
    );
  }

  function htmlRendererSources(children: readonly ReactNode[]): string[] {
    return children.flatMap((child) =>
      isValidElement<{ children?: unknown }>(child) &&
      child.type === MarkdownHtml
        ? [String(child.props.children)]
        : [],
    );
  }

  it("sends only pieces with parsed html nodes through the html renderer", () => {
    const sources = (body: string) => {
      const cache = createMarkdownPieceCache();
      resolveMarkdownPieces(cache, htmlConfig, "Intro.\n\n");
      return htmlRendererSources(
        resolveMarkdownPieces(cache, htmlConfig, body).children,
      );
    };
    expect(
      sources(
        "Use `Array<T>` when a < b.\n\n```ts\nconst x: Map<string, number> = new Map();\nif (a <b) {}\n```\n\nArrows <- and <= stay text.",
      ),
    ).toEqual([]);
    expect(
      sources("Intro.\n\nPress <kbd>Ctrl</kbd> to copy.\n\nOutro."),
    ).toEqual(["Press <kbd>Ctrl</kbd> to copy.\n\n"]);
    expect(
      sources("Intro.\n\n<details>\n\nHidden.\n\n</details>\n\nOutro."),
    ).toEqual(["<details>\n\nHidden.\n\n</details>\n\n"]);
  });

  it("matches the whole document rendered with html for every streamed chunk", () => {
    const cache = createMarkdownPieceCache();
    const next = seededRandom(HTML_TEXT.length);
    let end = 0;
    while (end < HTML_TEXT.length) {
      end = Math.min(HTML_TEXT.length, end + 1 + Math.floor(next() * 480));
      const body = normalizeMathFences(
        resolveStreamingMarkdown(
          HTML_TEXT.slice(0, end),
          end < HTML_TEXT.length,
        ),
      );
      expect(renderHtmlPieces(cache, htmlConfig, body), body).toBe(
        renderHtmlWholeDocument(body),
      );
    }
  }, 60_000);

  it("keeps a settled html piece's element by identity while later pieces stream", () => {
    const cache = createMarkdownPieceCache();
    resolveMarkdownPieces(cache, htmlConfig, "Intro.\n\n");
    const first = "Intro.\n\n<sub>note</sub>\n\nParagraph one.\n\n";
    const before = resolveMarkdownPieces(cache, htmlConfig, first);
    const after = resolveMarkdownPieces(
      cache,
      htmlConfig,
      `${first}Paragraph two.`,
    );
    const htmlElement = before.children.find(
      (child) => isValidElement(child) && child.type === MarkdownHtml,
    );
    expect(htmlRendererSources(before.children)).toEqual([
      "<sub>note</sub>\n\n",
    ]);
    expect(after.children).toContain(htmlElement);
  });

  it("parses a streamed message with html no more than a settled html document plus a live tail did", () => {
    const pieces: string[] = [];
    const piecesConfig = {
      ...createRecordingConfig(pieces),
      html: MARKDOWN_HTML_SUPPORT,
    };
    const piecesCache = createMarkdownPieceCache();
    const renderedElements = new Set<ReactNode>();
    let wholeDocuments = 0;
    let previousSettled: string | null = null;
    for (let end = 41; end < HTML_TEXT.length; end += 41) {
      const streamed = HTML_TEXT.slice(0, end);
      const { children } = resolveMarkdownPieces(
        piecesCache,
        piecesConfig,
        normalizeMathFences(resolveStreamingMarkdown(streamed, true)),
      );
      for (const child of children) {
        if (
          isValidElement(child) &&
          child.type === MarkdownHtml &&
          !renderedElements.has(child)
        ) {
          renderedElements.add(child);
          renderToStaticMarkup(child);
        }
      }
      const split = splitStreamingMarkdown(streamed);
      const settled = split?.settled ?? "";
      if (settled !== previousSettled) {
        wholeDocuments += settled.length;
        previousSettled = settled;
      }
      wholeDocuments += (split?.tail ?? streamed).length;
    }
    expect(parsedLength(pieces)).toBeLessThanOrEqual(wholeDocuments);
  }, 60_000);

  it("gives images in html pieces their offset in the whole message", () => {
    const offsets: string[] = [];
    const offsetConfig: MarkdownPieceRenderConfig = {
      ...htmlConfig,
      components: {
        img: (props) => {
          offsets.push(
            String(
              Object.entries(props).find(
                ([name]) => name === "data-markdown-image-offset",
              )?.[1],
            ),
          );
          return null;
        },
      },
    };
    const cache = createMarkdownPieceCache();
    resolveMarkdownPieces(cache, offsetConfig, "Intro.\n\n");
    const body =
      'Intro.\n\n<sub>a</sub> ![one](https://x/1.png)\n\nMiddle.\n\n<sub>b</sub> <img src="https://x/2.png">\n\nPlain ![three](https://x/3.png)\n';
    renderToStaticMarkup(
      createElement(
        Fragment,
        null,
        ...resolveMarkdownPieces(cache, offsetConfig, body).children,
      ),
    );
    expect(offsets).toEqual(
      ["![one]", "<img", "![three]"].map((marker) =>
        String(body.indexOf(marker)),
      ),
    );
  });

  it("finds open html elements with the html parser, whatever the attributes, case or tag names", () => {
    const bodies = [
      'Intro.\n\n<div title="x < y">\n\nInside **div**.\n\n</div>\n\nOutro.',
      "Intro.\n\n<DETAILS>\n\nInside.\n\n</DETAILS>\n\nOutro.",
      "Intro.\n\n<ul>\n<li>one\n\nstill one\n\n<li>two\n</ul>\n\nOutro.",
      "Intro.\n\n<a(b> and <x.y*z>\n\nAfter.\n\n</x.y*z>\n\nOutro.",
    ];
    for (const body of bodies) {
      const cache = createMarkdownPieceCache();
      resolveMarkdownPieces(cache, htmlConfig, "Intro.\n\n");
      expect(renderHtmlPieces(cache, htmlConfig, body), body).toBe(
        renderHtmlWholeDocument(body),
      );
    }
    const cache = createMarkdownPieceCache();
    resolveMarkdownPieces(cache, htmlConfig, "Intro.\n\n");
    expect(
      htmlRendererSources(
        resolveMarkdownPieces(cache, htmlConfig, bodies[0]!).children,
      ),
    ).toEqual(['<div title="x < y">\n\nInside **div**.\n\n</div>\n\n']);
  });

  it("splits a cold message with html into the pieces its next update keeps", () => {
    const cache = createMarkdownPieceCache();
    const body =
      "Intro.\n\n<details>\n<summary>More</summary>\n\nHidden.\n\n</details>\n\nStreaming";
    const cold = resolveMarkdownPieces(cache, htmlConfig, body);
    const next = resolveMarkdownPieces(cache, htmlConfig, `${body} tail`);
    expect(htmlRendererSources(cold.children)).toEqual([
      "<details>\n<summary>More</summary>\n\nHidden.\n\n</details>\n\n",
    ]);
    const settled = cold.children.slice(0, -1);
    expect(next.children.slice(0, settled.length)).toEqual(settled);
    settled.forEach((child, index) => {
      expect(next.children[index]).toBe(child);
    });
  });

  it("merges a piece that leaves an html element open with the pieces that close it", () => {
    const recorded: string[] = [];
    const recordingConfig = {
      ...createRecordingConfig(recorded),
      html: MARKDOWN_HTML_SUPPORT,
    };
    const cache = createMarkdownPieceCache();
    resolveMarkdownPieces(cache, recordingConfig, "Intro.\n\n");
    const body = "Intro.\n\n<div>\n\nInside **div**.\n\n</div>\n\nOutro.";
    expect(renderHtmlPieces(cache, recordingConfig, body)).toBe(
      renderHtmlWholeDocument(body),
    );
    expect(
      htmlRendererSources(
        resolveMarkdownPieces(cache, recordingConfig, body).children,
      ),
    ).toEqual(["<div>\n\nInside **div**.\n\n</div>\n\n"]);
  });
});
