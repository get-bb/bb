const FRONTMATTER_PATTERN =
  /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

export interface MarkdownFrontmatterSplit {
  body: string;
  bodyOffset: number;
  frontmatter: string | null;
}

export function splitMarkdownFrontmatter(
  markdown: string,
): MarkdownFrontmatterSplit {
  const match = FRONTMATTER_PATTERN.exec(markdown);
  if (match === null) {
    return { frontmatter: null, body: markdown, bodyOffset: 0 };
  }
  return {
    frontmatter: match[1] ?? "",
    body: markdown.slice(match[0].length),
    bodyOffset: match[0].length,
  };
}
