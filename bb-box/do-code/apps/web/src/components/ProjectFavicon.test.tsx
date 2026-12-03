import type { ReactElement } from "react";
import { describe, expect, it } from "vite-plus/test";

import { deriveProjectIdentity } from "../projectIdentity";
import { ProjectFavicon } from "./ProjectFavicon";

describe("ProjectFavicon", () => {
  it("shows the project's monogram", () => {
    const element = ProjectFavicon({
      project: { title: "No project" },
      className: "size-4",
    }) as ReactElement<{ text: string; color: string; className?: string }>;

    const identity = deriveProjectIdentity("No project");
    expect(element.props).toEqual({
      text: identity.monogram,
      color: identity.color,
      className: "size-4",
    });
  });
});
