import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import "../index.css";
import { rawHtmlSupportLoaded } from "../lib/rawHtmlMarkdown";
import ChatMarkdown from "./ChatMarkdown";

// A file of its own: the HTML parser is loaded once per page, and the other markdown tests load
// it before they start.
describe("ChatMarkdown raw HTML", () => {
  it("loads the HTML parser only for a message with raw HTML, and renders it once it is here", async () => {
    await using screen = await render(
      <ChatMarkdown
        cwd={undefined}
        text="Plain **text**, and `threads/<id>` in code."
      />,
    );
    expect(screen.container.querySelector("strong")?.textContent).toBe("text");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(rawHtmlSupportLoaded()).toBe(false);

    await screen.rerender(
      <ChatMarkdown cwd={undefined} text="Press <kbd>Enter</kbd> to send." />,
    );
    // Its first load is slow on a busy runner, where Vite transforms the parser then.
    await vi.waitFor(
      () =>
        expect(screen.container.querySelector("kbd")?.textContent).toBe(
          "Enter",
        ),
      { timeout: 10_000 },
    );
    expect(rawHtmlSupportLoaded()).toBe(true);
  });
});
