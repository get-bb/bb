// A wrapped line of code hangs under its own first character: index.css indents a line's
// continuation by `--line-indent` columns (and two more), so it does not fall back to column 0
// and read as a new statement. These find a highlighted line's leading white space.

/** The columns of white space a line of code starts with (a tab counts as two). */
export function leadingIndentColumns(text: string): number {
  let columns = 0;
  for (const char of text) {
    if (char === " ") columns += 1;
    else if (char === "\t") columns += 2;
    else break;
  }
  return columns;
}

// A Shiki line and what it starts with: its first token's span, if any, then white space.
const LINE_START = /<span class="line">((?:<span[^>]*>)?)([ \t]+)/g;

/** Shiki's HTML with each indented line's indent set on it as `--line-indent`. */
export function withLineIndents(html: string): string {
  return html.replace(
    LINE_START,
    (_match, token: string, space: string) =>
      `<span class="line" style="--line-indent:${leadingIndentColumns(space)}">${token}${space}`,
  );
}
