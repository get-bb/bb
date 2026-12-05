import { expect, it } from "vite-plus/test";
import { mediaUnavailableText } from "./mediaUnavailable";

it("says what could not be shown, and why, in words: no separator dot", () => {
  expect(mediaUnavailableText("image", "tracker")).toBe(
    "Image unavailable: tracker",
  );
  expect(mediaUnavailableText("image", "tracker", "Blocked")).toBe(
    "Image unavailable: tracker (Blocked)",
  );
  expect(mediaUnavailableText("video")).toBe("Video unavailable");
  expect(mediaUnavailableText("video", "demo.mp4")).not.toContain("·");
});
