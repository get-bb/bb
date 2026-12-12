// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  recallMarkdownImageSize,
  resetMarkdownImageSizesForTest,
} from "../../ui/markdown-image-sizes";
import { ConversationAttachments } from "./ConversationAttachments";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  resetMarkdownImageSizesForTest();
});

it("reserves the aspect ratio of a user attachment when reopening a thread", () => {
  const src = "/api/v1/projects/proj_demo/attachments/content?path=chart.png";
  const attachments = (
    <ConversationAttachments
      align="end"
      filePaths={[]}
      fileDetails={[]}
      imageItems={[{ src, alt: "chart.png" }]}
    />
  );
  const first = render(attachments);
  const image = screen.getByRole("img");
  expect(image.hasAttribute("width")).toBe(false);
  Object.defineProperties(image, {
    naturalWidth: { value: 1440 },
    naturalHeight: { value: 900 },
  });
  fireEvent.load(image);
  first.unmount();
  resetMarkdownImageSizesForTest();

  render(attachments);
  const reopened = screen.getByRole("img");
  expect(reopened.getAttribute("width")).toBe("1440");
  expect(reopened.getAttribute("height")).toBe("900");
  fireEvent.error(reopened);
  expect(recallMarkdownImageSize(src)).toBeNull();
});
