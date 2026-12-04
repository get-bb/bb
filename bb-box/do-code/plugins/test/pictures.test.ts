import { describe, expect, it } from "vitest";
import {
  MAX_PICTURES_PER_REPLY,
  pictureKey,
  picturesNamedIn,
} from "../machines/pictures.ts";

describe("the pictures a reply shows", () => {
  it("are the files its Markdown images name, each once", () => {
    expect(
      picturesNamedIn(
        [
          "Before: ![the old page](/tmp/shots/before.png)",
          '![after](/tmp/shots/after.JPG "The new page")',
          "![spaced](</tmp/my shots/one.webp>) and ![again](/tmp/shots/before.png)",
          "![escaped](/tmp/my%20shots/two.gif#top) ![by address](file:///tmp/three.png)",
          "![where the thread works](shots/four.png)",
        ].join("\n"),
      ),
    ).toEqual([
      "/tmp/shots/before.png",
      "/tmp/shots/after.JPG",
      "/tmp/my shots/one.webp",
      "/tmp/my shots/two.gif",
      "/tmp/three.png",
      "shots/four.png",
    ]);
  });

  it("are not what a browser loads itself, or a file that is not a picture", () => {
    expect(
      picturesNamedIn(
        "![a](https://example.com/a.png) ![b](data:image/png;base64,AAAA) ![c](//cdn.example.com/c.png) ![d](/tmp/page.html) ![e](/tmp/drawing.svg) [not an image](/tmp/f.png)",
      ),
    ).toEqual([]);
  });

  it("are only so many of one reply", () => {
    const many = Array.from(
      { length: MAX_PICTURES_PER_REPLY + 5 },
      (_, at) => `![${at}](/tmp/${at}.png)`,
    ).join(" ");
    expect(picturesNamedIn(many)).toHaveLength(MAX_PICTURES_PER_REPLY);
  });

  it("are kept under their path", () => {
    expect(pictureKey("/tmp/my shots/one.png")).toBe(
      "media/%2Ftmp%2Fmy%20shots%2Fone.png",
    );
  });
});
