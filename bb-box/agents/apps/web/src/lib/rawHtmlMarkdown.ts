// agents: raw HTML in chat markdown needs rehype-raw, and with it an HTML parser (parse5). It is
// loaded the first time a message has some, not with the page.

type RehypeRaw =
  typeof import("@bb-box/agents-shared/markdownPipelineRaw").rehypeRaw;

interface HastLikeNode {
  readonly type?: string;
  readonly children?: readonly HastLikeNode[];
}

let rehypeRaw: RehypeRaw | undefined;
let loading: Promise<void> | undefined;

export function loadRawHtmlSupport(): Promise<void> {
  return (loading ??= import("@bb-box/agents-shared/markdownPipelineRaw").then(
    (module) => {
      rehypeRaw = module.rehypeRaw;
    },
    (error: unknown) => {
      loading = undefined;
      throw error;
    },
  ));
}

export function rawHtmlSupportLoaded(): boolean {
  return rehypeRaw !== undefined;
}

const ESCAPED_BACKTICK = /\\`/g;
// A fence to its closing fence or, unclosed, to the end of the text.
const FENCED_CODE =
  /^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:\n {0,3}\1[`~]*[ \t]*(?=\n|$)|(?![\s\S]))|(?![\s\S]))/gm;
const CODE_SPAN = /(`+)[\s\S]*?\1/g;
// An open or closing tag, a comment, a declaration or a processing instruction; not an autolink.
const HTML_START = /<(?:[A-Za-z][A-Za-z0-9-]*(?=[\s/>]|$)|\/[A-Za-z]|!|\?)/;

/**
 * Whether markdown may hold raw HTML, cheap enough to run on every render. It may say yes
 * where there is none, never no where there is some: what is in code (`threads/<id>`, a
 * fenced `Array<string>`) does not count, so most coding replies need no HTML parser.
 */
export function mayHaveRawHtml(markdown: string): boolean {
  if (!markdown.includes("<")) return false;
  const prose = markdown
    .replace(ESCAPED_BACKTICK, "")
    .replace(FENCED_CODE, "")
    .replace(CODE_SPAN, "");
  return HTML_START.test(prose);
}

function hasRawNode(node: HastLikeNode): boolean {
  if (node.type === "raw") return true;
  return node.children?.some(hasRawNode) ?? false;
}

/**
 * rehype-raw for a tree that has raw HTML. Until the parser is here such a tree's raw nodes are
 * left to the sanitizer (which drops them) and the parser starts loading; ChatMarkdown renders
 * such a message again when it arrives.
 */
export function rehypeRawWhenLoaded() {
  return (tree: HastLikeNode, file: unknown) => {
    if (!hasRawNode(tree)) return undefined;
    if (rehypeRaw === undefined) {
      void loadRawHtmlSupport().catch(() => undefined);
      return undefined;
    }
    const transform = (
      rehypeRaw as unknown as () => (
        tree: HastLikeNode,
        file: unknown,
      ) => unknown
    )();
    return transform(tree, file);
  };
}
