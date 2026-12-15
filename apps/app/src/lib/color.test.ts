// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { resolveElementBackgroundColor } from "./color";

afterEach(() => {
  document.documentElement.removeAttribute("style");
  document.body.removeAttribute("style");
  document.body.replaceChildren();
});

describe("resolveElementBackgroundColor", () => {
  it("composites the card tint over the actual ancestor background", () => {
    document.body.style.backgroundColor = "rgb(20, 30, 40)";
    const card = document.createElement("div");
    card.style.backgroundColor = "rgba(255, 255, 255, 0.1)";
    document.body.appendChild(card);

    expect(resolveElementBackgroundColor(card)).toBe("rgb(44, 53, 62)");
  });

  it("skips transparent ancestors below the card", () => {
    document.body.style.backgroundColor = "rgb(20, 30, 40)";
    const parent = document.createElement("div");
    const card = document.createElement("div");
    parent.appendChild(card);
    document.body.appendChild(parent);
    card.style.backgroundColor = "rgba(255, 255, 255, 0.1)";

    expect(resolveElementBackgroundColor(card)).toBe("rgb(44, 53, 62)");
  });
});
