// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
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
});
