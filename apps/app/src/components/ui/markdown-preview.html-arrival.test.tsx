// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { settleLazyModules } from "@/test/lazy-modules";
import { MarkdownPreview } from "./markdown-preview";

const renderer = vi.hoisted(() => ({ characters: 0 }));

vi.mock("./markdown-html", async (importOriginal) => {
  const original = await importOriginal<typeof import("./markdown-html")>();
  function CountingMarkdownHtml(
    props: Parameters<typeof original.MarkdownHtml>[0],
  ) {
    renderer.characters += String(props.children ?? "").length;
    return original.MarkdownHtml(props);
  }
  return {
    ...original,
    MarkdownHtml: CountingMarkdownHtml,
    MARKDOWN_HTML_SUPPORT: {
      ...original.MARKDOWN_HTML_SUPPORT,
      renderer: CountingMarkdownHtml,
    },
  };
});

afterEach(cleanup);

it("streams in pieces once the html renderer arrives after a cold mount, without re-rendering settled html", async () => {
  const paragraphs = Array.from(
    { length: 100 },
    (_, index) => `Paragraph ${index} is settled.`,
  ).join("\n\n");
  let body = `Press <kbd>Ctrl</kbd> to copy.\n\n${paragraphs}\n\nTail`;
  const view = render(
    <MarkdownPreview content={body} allowHtml incrementalBlocks />,
  );
  expect(screen.getAllByLabelText("Loading embedded HTML")).toHaveLength(1);
  await settleLazyModules();
  body += " a";
  view.rerender(<MarkdownPreview content={body} allowHtml incrementalBlocks />);
  const settled = screen.getByText("Paragraph 50 is settled.");
  renderer.characters = 0;
  for (const character of "bcdefghijk") {
    body += character;
    view.rerender(
      <MarkdownPreview content={body} allowHtml incrementalBlocks />,
    );
  }
  expect(renderer.characters).toBe(0);
  expect(screen.getByText("Paragraph 50 is settled.")).toBe(settled);
  expect(view.container.querySelector("kbd")?.textContent).toBe("Ctrl");
  expect(screen.queryByLabelText("Loading embedded HTML")).toBeNull();
});
