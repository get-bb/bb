// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { settleLazyModules } from "@/test/lazy-modules";
import { MarkdownPreview } from "./markdown-preview";

afterEach(cleanup);

it("streams a reply with html as one message until the html renderer arrives, never as per-piece placeholders", async () => {
  const body =
    "First paragraph.\n\nPress <kbd>Ctrl</kbd> to copy.\n\nMiddle paragraph.\n\n<sub>note</sub>\n\nStreaming";
  const view = render(
    <MarkdownPreview content="First paragraph." allowHtml incrementalBlocks />,
  );
  view.rerender(<MarkdownPreview content={body} allowHtml incrementalBlocks />);
  expect(screen.getAllByLabelText("Loading embedded HTML")).toHaveLength(1);
  expect(screen.getByText("Middle paragraph.")).toBeTruthy();
  await settleLazyModules();
  view.rerender(
    <MarkdownPreview content={`${body} tail`} allowHtml incrementalBlocks />,
  );
  expect(screen.queryByLabelText("Loading embedded HTML")).toBeNull();
  expect(view.container.querySelector("kbd")?.textContent).toBe("Ctrl");
  expect(view.container.querySelector("sub")?.textContent).toBe("note");
  expect(screen.getByText("Streaming tail")).toBeTruthy();
});
