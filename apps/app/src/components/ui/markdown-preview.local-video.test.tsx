// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MarkdownPreview } from "./markdown-preview";

afterEach(cleanup);

it("renders a routed Markdown video attachment with inline controls", () => {
  const clipUrl = "/media/asset/1";
  const coverUrl = "/media/asset/2";
  const { container } = render(
    <MarkdownPreview
      content={
        "![Walkthrough](/workspace/media/overview.mp4)\n\n![Cover](/workspace/media/cover.png)"
      }
      linkRouting={{
        localImage: {
          absolutePaths: { kind: "trusted-host" },
          resolveSrc: ({ path }) =>
            path.endsWith(".mp4") ? clipUrl : coverUrl,
        },
      }}
    />,
  );

  expect(
    Array.from(container.querySelectorAll("video, img"), (node) => ({
      tag: node.tagName,
      src: node.getAttribute("src"),
    })),
  ).toEqual([
    { tag: "VIDEO", src: clipUrl },
    { tag: "IMG", src: coverUrl },
  ]);
  const video = container.querySelector("video");
  expect(video?.getAttribute("aria-label")).toBe("Walkthrough");
  expect(video?.controls).toBe(true);
  expect(video?.playsInline).toBe(true);
});

it("does not promote sources outside local media routing", () => {
  const { container } = render(
    <MarkdownPreview
      content={
        "![Remote](https://example.com/demo.mp4)\n\n![Image-only](/workspace/media/overview.mp4)"
      }
      linkRouting={{
        localImage: {
          absolutePaths: { kind: "trusted-host" },
          imagesOnly: true,
          resolveSrc: () => "/media/asset/1",
        },
      }}
    />,
  );

  expect(container.querySelector("video")).toBeNull();
  expect(
    Array.from(container.querySelectorAll("img"), (node) =>
      node.getAttribute("src"),
    ),
  ).toEqual(["https://example.com/demo.mp4", "/media/asset/1"]);
});
