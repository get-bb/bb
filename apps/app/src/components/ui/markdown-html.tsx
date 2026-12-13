import { parseApplicationUrl } from "@bb/domain/application-url";
import { visit } from "unist-util-visit";
import { Parser } from "parse5";
import { useMemo, type ComponentType } from "react";
import ReactMarkdown, { type Options } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { EDITOR_FILE_URL_SCHEMES, splitMachinePrefix } from "@bb/markdown";

type MarkdownRehypePlugins = NonNullable<Options["rehypePlugins"]>;

const MARKDOWN_HTML_SCHEMA = {
  ...defaultSchema,
  tagNames: [
    ...(defaultSchema.tagNames ?? []),
    "video",
    "bb-file-path",
    "bb-thread-mention",
    "bb-project-mention",
    "bb-prompt-mention",
    "bb-message-directive",
  ],
  protocols: {
    ...defaultSchema.protocols,
    href: [
      ...(defaultSchema.protocols?.href ?? []),
      ...EDITOR_FILE_URL_SCHEMES,
    ],
    poster: ["http", "https"],
  },
  attributes: {
    ...defaultSchema.attributes,
    source: [
      ...(defaultSchema.attributes?.source ?? []),
      "src",
      "type",
      "media",
    ],
    video: [
      "src",
      "controls",
      "playsInline",
      "preload",
      "poster",
      "width",
      "height",
      "title",
      "ariaLabel",
    ],
    code: [
      ...(defaultSchema.attributes?.code ?? []),
      "dataCodeFenceOffset",
      "dataCodeFenceClosed",
    ],
    "bb-file-path": ["dataFilePath"],
    "bb-thread-mention": [
      "dataThreadId",
      "dataRawThreadId",
      "dataRawThreadInlineCode",
      ["dataMessageSeq", /^(0|[1-9]\d*)$/u] satisfies [string, RegExp],
    ],
    "bb-project-mention": [
      "dataProjectId",
      "dataRawProjectId",
      "dataRawProjectInlineCode",
    ],
    "bb-prompt-mention": ["dataMentionIndex"],
    "bb-message-directive": ["dataDirectiveIndex"],
  },
};

function sanitizeMarkdownHtml() {
  return (tree: Parameters<ReturnType<typeof rehypeSanitize>>[0]) => {
    const schemes = new Set(MARKDOWN_HTML_SCHEMA.protocols.href);
    visit(tree, "element", (node) => {
      if (node.tagName !== "a") return;
      const { href } = node.properties;
      const target = parseApplicationUrl(href);
      if (target !== null) schemes.add(target.scheme);
      const machine =
        typeof href === "string" ? splitMachinePrefix(href)?.machine : null;
      if (machine != null) schemes.add(machine);
    });
    return rehypeSanitize({
      ...MARKDOWN_HTML_SCHEMA,
      protocols: { ...MARKDOWN_HTML_SCHEMA.protocols, href: [...schemes] },
    })(tree);
  };
}

const MARKDOWN_HTML_REHYPE_PLUGINS: MarkdownRehypePlugins = [
  rehypeRaw,
  sanitizeMarkdownHtml,
];

export function MarkdownHtml({ rehypePlugins, ...props }: Options) {
  const plugins = useMemo(
    () => [...MARKDOWN_HTML_REHYPE_PLUGINS, ...(rehypePlugins ?? [])],
    [rehypePlugins],
  );
  return <ReactMarkdown {...props} rehypePlugins={plugins} />;
}

export function openMarkdownHtmlElements(html: string): readonly string[] {
  const parser = Parser.getFragmentParser();
  parser.tokenizer.write(html, true);
  const { items, stackTop } = parser.openElements;
  return items
    .slice(1, stackTop + 1)
    .map((element) => parser.treeAdapter.getTagName(element));
}

export interface MarkdownHtmlSupport {
  openElements: (html: string) => readonly string[];
  renderer: ComponentType<Options>;
}

export const MARKDOWN_HTML_SUPPORT: MarkdownHtmlSupport = {
  openElements: openMarkdownHtmlElements,
  renderer: MarkdownHtml,
};
