import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../../test/render";
import "../../../index.css";

import { ThreadNoAccess } from "./hooks";

// do-code: a reader on the address of a thread she may not open is told something true. Where
// the page knows it was archived, that; where it cannot tell (deleted, archived and private
// answer alike), all three, never "deleted, or private" alone.
describe("A thread one may not open", () => {
  it("names archived among what it may be", async () => {
    await using screen = await render(<ThreadNoAccess />, { router: false });
    expect(screen.container.textContent).toContain(
      "This thread is not hereIt was deleted or archived, or it is private.",
    );
  });

  it("says it was archived where the page knows", async () => {
    await using screen = await render(<ThreadNoAccess reason="archived" />, {
      router: false,
    });
    expect(screen.container.textContent).toContain(
      "It was archived. Only the person who created it can open it.",
    );
    expect(screen.container.textContent).not.toContain("deleted");
  });
});
