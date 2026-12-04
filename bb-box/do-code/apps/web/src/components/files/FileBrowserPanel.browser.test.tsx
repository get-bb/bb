import { describe, expect, it, vi } from "vite-plus/test";

// A listed project: a folder (so the panel offers to expand all) and a file.
vi.mock(import("./useDirectoryEntries"), () => ({
  useDirectoryEntries: () => ({
    entries: [
      { path: "src", kind: "directory" as const },
      { path: "a.txt", kind: "file" as const },
    ],
    load: async () => {},
    refresh: async () => {},
    isPending: false,
    loadingDirectories: new Set<string>(),
    ready: true,
    error: null,
  }),
}));

import { render } from "../../../test/render";
import "../../index.css";

import FileBrowserPanel from "./FileBrowserPanel";

// do-code: beside an open file the tree is a column of its own (FilePreviewPanel's `aside`, as
// narrow as 16rem): the panel keeps to it, its search field and rows inside the column, not
// running past the right panel's edge.
describe("FileBrowserPanel", () => {
  it("keeps to a narrow column", async () => {
    const column = document.createElement("aside");
    column.style.cssText = "display: flex; width: 256px; height: 400px;";
    document.body.append(column);
    await using screen = await render(
      <FileBrowserPanel
        cwd="/home/ada/project"
        projectName="project"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={() => {}}
        workspaceMutationId={null}
      />,
      { container: column },
    );
    const panel = screen.container.querySelector<HTMLElement>(
      "[data-file-browser-panel]",
    )!;
    expect(panel).not.toBeNull();
    const search = screen.container.querySelector<HTMLElement>("input")!;
    expect(Math.round(panel.getBoundingClientRect().width)).toBe(256);
    expect(search.getBoundingClientRect().right).toBeLessThanOrEqual(
      column.getBoundingClientRect().right,
    );
    expect(column.scrollWidth).toBe(256);
  });

  // No blue in the chrome: the tree's accent (its focused row's tint, its focus ring and the
  // selected row's focused border) is the app's focus colour, not the tree theme's #009fff.
  it("draws its focused row and rings in ink, not the tree theme's blue", async () => {
    await using screen = await render(
      <FileBrowserPanel
        cwd="/home/ada/project"
        projectName="project"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={() => {}}
        workspaceMutationId={null}
      />,
    );
    const host = await expect
      .poll(
        () =>
          screen.container.querySelector("file-tree-container")?.shadowRoot ??
          null,
      )
      .not.toBeNull()
      .then(
        () =>
          screen.container.querySelector("file-tree-container")!.shadowRoot!,
      );
    const probe = document.createElement("span");
    probe.style.cssText =
      "color: var(--trees-accent); background-color: var(--trees-focus-ring-color);";
    host.append(probe);
    const style = getComputedStyle(probe);
    for (const color of [style.color, style.backgroundColor]) {
      expect(color).not.toBe("rgb(0, 159, 255)");
    }
  });
});
