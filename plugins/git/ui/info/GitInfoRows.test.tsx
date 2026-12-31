// @vitest-environment jsdom

import { renderToStaticMarkup } from "react-dom/server";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin/bb-only/testing/app";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { makeWorkspaceMergeBase, makeWorkspaceStatus } from "../../testing.js";
import { GitStatusRowView } from "./GitInfoRows.js";

installTestPluginRuntime();

function renderRow(props: Parameters<typeof GitStatusRowView>[0]): string {
  return renderToStaticMarkup(
    <TooltipProvider>
      <GitStatusRowView {...props} />
    </TooltipProvider>,
  );
}

describe("GitStatusRowView", () => {
  it("keeps the last known comparison when a refresh fails and flags it as stale", () => {
    const render = (errorMessage: string | null) =>
      renderRow({
        workspace: makeWorkspaceStatus({
          mergeBase: makeWorkspaceMergeBase({
            mergeBaseBranch: "main",
            aheadCount: 3,
          }),
        }),
        failure: undefined,
        errorMessage,
      });
    const stale = render("Git status unavailable.");
    expect(stale).toContain("3 ahead of main");
    expect(stale).toContain(
      "Couldn&#x27;t refresh: Git status unavailable. Showing the last known status.",
    );
    expect(render(null)).not.toContain("Couldn&#x27;t refresh");
  });

  it("offers Show diff beside a known comparison when it can open the diff", () => {
    const workspace = makeWorkspaceStatus({
      mergeBase: makeWorkspaceMergeBase({
        mergeBaseBranch: "main",
        aheadCount: 3,
      }),
    });
    expect(
      renderRow({ workspace, failure: undefined, errorMessage: null }),
    ).not.toContain("Show diff");

    const onShowDiff = vi.fn();
    render(
      <TooltipProvider>
        <GitStatusRowView
          workspace={workspace}
          failure={undefined}
          errorMessage={null}
          onShowDiff={onShowDiff}
        />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Show diff" }));
    expect(onShowDiff).toHaveBeenCalledTimes(1);
  });
});
