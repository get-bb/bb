import type { PromptInput } from "@bb/domain";
import { describe, expect, it } from "vitest";
import { labelReferencedImages } from "./image-reference-labels.js";

function textWithImages(
  text: string,
  images: { label: string; path: string }[],
): PromptInput {
  return {
    type: "text",
    text,
    mentions: images.map(({ label, path }) => ({
      start: text.indexOf(`@${label}`),
      end: text.indexOf(`@${label}`) + label.length + 1,
      resource: { kind: "attachment", path, label },
    })),
  };
}

function label(text: string): PromptInput {
  return { type: "text", text, mentions: [], visibility: "agent-only" };
}

describe("labelReferencedImages", () => {
  it("names each referenced image before it and leaves other inputs alone", () => {
    const text = textWithImages("Make @Image 2 look like @Image 1", [
      { label: "Image 2", path: "image-2-b.png" },
      { label: "Image 1", path: "/shots/image-a.png" },
    ]);
    const first: PromptInput = {
      type: "localImage",
      path: "/shots/image-a.png",
    };
    const second: PromptInput = { type: "localImage", path: "image-2-b.png" };
    const unreferenced: PromptInput = { type: "localImage", path: "c.png" };

    expect(labelReferencedImages([text, first, second, unreferenced])).toEqual([
      text,
      label("[Image 1: image-a.png]"),
      first,
      label("[Image 2: image-2-b.png]"),
      second,
      unreferenced,
    ]);
  });

  it("tells apart the first images of messages sent together", () => {
    const one: PromptInput = { type: "localImage", path: "one.png" };
    const two: PromptInput = { type: "localImage", path: "two.png" };
    const labelled = labelReferencedImages([
      textWithImages("Fix @Image 1", [{ label: "Image 1", path: "one.png" }]),
      one,
      textWithImages("and @Image 1", [{ label: "Image 1", path: "two.png" }]),
      two,
    ]);

    expect(labelled[labelled.indexOf(one) - 1]).toEqual(
      label("[Image 1: one.png]"),
    );
    expect(labelled[labelled.indexOf(two) - 1]).toEqual(
      label("[Image 1: two.png]"),
    );
  });

  it("names an image by the number of the message it was sent with", () => {
    const image: PromptInput = { type: "localImage", path: "a.png" };
    const labelled = labelReferencedImages([
      textWithImages("Fix @Image 1", [{ label: "Image 1", path: "a.png" }]),
      image,
      textWithImages("and @Image 2", [{ label: "Image 2", path: "a.png" }]),
      image,
    ]);

    expect(
      labelled.flatMap((item) =>
        item.type === "text" && item.visibility === "agent-only"
          ? [item.text]
          : [],
      ),
    ).toEqual(["[Image 1: a.png]", "[Image 2: a.png]"]);
  });

  it("does not label a retried message twice", () => {
    const labelled = labelReferencedImages([
      textWithImages("Fix @Image 1", [{ label: "Image 1", path: "a.png" }]),
      { type: "localImage", path: "a.png" },
    ]);

    expect(labelReferencedImages(labelled)).toEqual(labelled);
  });
});
