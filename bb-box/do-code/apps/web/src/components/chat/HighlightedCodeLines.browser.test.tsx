import { getSharedHighlighter } from "@pierre/diffs";
import { toHtml } from "hast-util-to-html";
import { expect, it } from "vite-plus/test";

import { render as renderUi } from "../../../test/render";
import "../../lib/doCodeSyntaxTheme";
import { createIncrementalHighlightedDocument } from "../../lib/incrementalHighlighting";
import { HighlightedCodeLines } from "./HighlightedCodeLines";

// React writes inline styles through CSSOM, so normalize Shiki's style strings the same way.
// The hanging indent (`--line-indent`) is ours, not Shiki's: it is checked on its own below.
function normalizedHtml(html: string) {
  const host = document.createElement("div");
  host.innerHTML = html;
  for (const element of host.querySelectorAll<HTMLElement>("*")) {
    element.style.removeProperty("--line-indent");
    const style = element.style.cssText;
    const attributes = [...element.attributes].toSorted((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const { name } of attributes) element.removeAttribute(name);
    for (const { name, value } of attributes) element.setAttribute(name, value);
    if (style) element.style.cssText = style;
    else element.removeAttribute("style");
  }
  return host.innerHTML;
}

it("streams Shiki HTML into the DOM, keeping finished lines mounted", async () => {
  const highlighter = await getSharedHighlighter({
    langs: ["typescript"],
    themes: ["do-code-dark", "do-code-light"],
    preferredHighlighter: "shiki-wasm",
  });
  const code =
    'const html = "<img src=x onerror=alert(1)>";\n\n/* multi\nline */\n\tconst x = 1;\n';
  for (const theme of ["do-code-dark", "do-code-light"] as const) {
    const highlight = createIncrementalHighlightedDocument(
      highlighter,
      "typescript",
      theme,
    );
    await using screen = await renderUi(null);
    const { container } = screen;
    let firstLine: Element | null = null;
    for (let end = 0; end <= code.length; end++) {
      const tree = highlight(code.slice(0, end));
      await screen.rerender(<HighlightedCodeLines root={tree} />);
      expect(normalizedHtml(container.innerHTML)).toBe(
        normalizedHtml(toHtml(tree)),
      );
      if (end > code.indexOf("\n")) {
        firstLine ??= container.querySelector("code > .line");
        expect(container.querySelector("code > .line")).toBe(firstLine);
      }
    }
    expect(container.querySelector("img")).toBeNull();
    const lines = container.querySelectorAll<HTMLElement>("code > .line");
    expect(lines[0]?.style.getPropertyValue("--line-indent")).toBe("");
    expect(lines[4]?.style.getPropertyValue("--line-indent")).not.toBe("");
  }
});
