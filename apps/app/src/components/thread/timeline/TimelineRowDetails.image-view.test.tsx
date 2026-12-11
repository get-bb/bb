// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { imageViewRow } from "@/test/fixtures/thread-timeline-rows";
import { WorkRowBody } from "./TimelineRowDetails";

afterEach(cleanup);

function imageSource(view: ReturnType<typeof render>): string | null {
  return view.container.querySelector("img")?.getAttribute("src") ?? null;
}

describe("image row body", () => {
  it("shows a picture kept among the project's attachments from the attachment store", () => {
    const view = render(
      <WorkRowBody
        projectId="proj_pictures"
        row={imageViewRow({
          threadId: "thr_pictures",
          path: "agent/0123456789abcdef0123456789abcdef/shot 1.png",
        })}
        workspaceRootPath={undefined}
      />,
    );

    expect(imageSource(view)).toBe(
      "/api/v1/projects/proj_pictures/attachments/content?path=agent%2F0123456789abcdef0123456789abcdef%2Fshot+1.png",
    );
    expect(view.container.textContent).not.toContain(
      "Image preview unavailable.",
    );
  });

  it("still shows a picture on the thread's machine by its absolute path", () => {
    const view = render(
      <WorkRowBody
        projectId="proj_pictures"
        row={imageViewRow({
          threadId: "thr_pictures",
          path: "/tmp/dashboard.png",
        })}
        workspaceRootPath={undefined}
      />,
    );

    expect(imageSource(view)).toBe(
      "/api/v1/threads/thr_pictures/host-files/tmp/dashboard.png",
    );
  });

  it("says the preview is unavailable for a kept picture outside any project", () => {
    const view = render(
      <WorkRowBody
        row={imageViewRow({ threadId: "thr_pictures", path: "agent/x/a.png" })}
        workspaceRootPath={undefined}
      />,
    );

    expect(imageSource(view)).toBeNull();
    expect(view.container.textContent).toContain("Image preview unavailable.");
  });
});
