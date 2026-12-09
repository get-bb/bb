// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MarkdownPreview } from "./markdown-preview";

afterEach(cleanup);

it.each([false, true])(
  "preserves approximation marks with incrementalBlocks=%s",
  (incrementalBlocks) => {
    const estimate = "Setup (~$12) and hosting (~$40).";
    const { container } = render(
      <MarkdownPreview
        content={estimate}
        incrementalBlocks={incrementalBlocks}
      />,
    );

    expect({
      text: container.querySelector("p")?.textContent,
      struckText: container.querySelector("del")?.textContent ?? null,
    }).toEqual({ text: estimate, struckText: null });
  },
);

it("still renders paired double tildes as strikethrough", () => {
  const { container } = render(
    <MarkdownPreview
      content="Replace ~~obsolete~~ with current."
      incrementalBlocks
    />,
  );

  expect(container.querySelector("del")?.textContent).toBe("obsolete");
});
