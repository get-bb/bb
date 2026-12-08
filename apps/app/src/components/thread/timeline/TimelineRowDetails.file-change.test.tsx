// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { fileChangeRow } from "@/test/fixtures/thread-timeline-rows";
import { LazyTimelineFileDiffBlock } from "./LazyTimelineFileDiffBlock";
import { WorkRowBody } from "./TimelineRowDetails";

const EDIT_ERROR = "Could not find the exact text in src/app.ts.";

await LazyTimelineFileDiffBlock.preload();
afterEach(cleanup);

describe("file-change row body", () => {
  it("shows a failed change's error instead of the empty-diff message", () => {
    render(
      <WorkRowBody
        row={fileChangeRow({ status: "error", diff: "", stderr: EDIT_ERROR })}
        workspaceRootPath={undefined}
      />,
    );

    expect(screen.getByText(EDIT_ERROR)).toBeTruthy();
    expect(screen.queryByText("No diff available.")).toBeNull();
  });

  it("counts a cut diff's header by the row's full line counts", async () => {
    const view = render(
      <WorkRowBody
        row={fileChangeRow({
          kind: "add",
          path: "notes.md",
          diff: "- note 1\n- note 2\n…[46,000 more characters truncated]",
          diffStats: { added: 1_200, removed: 0 },
        })}
        workspaceRootPath={undefined}
      />,
    );

    const diff = await waitFor(() => {
      const element = view.container.querySelector("[data-timeline-file-diff]");
      if (!element) throw new Error("diff not rendered");
      return element;
    });
    expect(diff.textContent).toMatch(/\+1,?200/);
    expect(diff.textContent).not.toMatch(/\+3(?!\d)/);
  });
});
