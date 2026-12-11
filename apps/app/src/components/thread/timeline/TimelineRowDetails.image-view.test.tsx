// @vitest-environment jsdom

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { imageViewRow } from "@/test/fixtures/thread-timeline-rows";
import {
  recallMarkdownImageSize,
  rememberMarkdownImageSize,
  resetMarkdownImageSizesForTest,
} from "../../ui/markdown-image-sizes";
import { WorkRowBody } from "./TimelineRowDetails";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  resetMarkdownImageSizesForTest();
});

const HOST_IMAGE_SRC =
  "/api/v1/threads/thr_pictures/host-files/tmp/dashboard.png";

function renderHostImage() {
  const view = render(
    <WorkRowBody
      row={imageViewRow({
        threadId: "thr_pictures",
        path: "/tmp/dashboard.png",
      })}
      workspaceRootPath={undefined}
    />,
  );
  const image = view.container.querySelector("img");
  if (image === null) throw new Error("image not rendered");
  return image;
}

function dimensions(image: HTMLImageElement) {
  return [image.getAttribute("width"), image.getAttribute("height")];
}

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

  it("reserves a viewed image's last loaded size the next time it mounts", () => {
    const first = renderHostImage();
    expect(dimensions(first)).toEqual([null, null]);
    expect(first.getAttribute("loading")).toBe("eager");
    Object.defineProperty(first, "naturalWidth", {
      configurable: true,
      value: 1440,
    });
    Object.defineProperty(first, "naturalHeight", {
      configurable: true,
      value: 900,
    });
    fireEvent.load(first);
    expect(dimensions(first)).toEqual(["1440", "900"]);
    expect(recallMarkdownImageSize(HOST_IMAGE_SRC)).toEqual({
      width: 1440,
      height: 900,
    });

    cleanup();
    resetMarkdownImageSizesForTest();
    const again = renderHostImage();
    expect(dimensions(again)).toEqual(["1440", "900"]);
    expect(again.getAttribute("loading")).toBe("lazy");
  });

  it("forgets a viewed image's size when it fails to load", () => {
    rememberMarkdownImageSize(HOST_IMAGE_SRC, { width: 1440, height: 900 });
    fireEvent.error(renderHostImage());
    expect(recallMarkdownImageSize(HOST_IMAGE_SRC)).toBeNull();
  });
});
