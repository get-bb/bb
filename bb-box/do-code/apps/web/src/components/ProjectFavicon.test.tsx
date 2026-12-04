import type { ReactElement } from "react";
import { describe, expect, it } from "vite-plus/test";

import { projectMonogram } from "../projectIdentity";
import { ProjectFavicon } from "./ProjectFavicon";

describe("ProjectFavicon", () => {
  it("shows the project's monogram", () => {
    const element = ProjectFavicon({
      project: { title: "No project" },
      className: "size-4",
    }) as ReactElement<{ text: string; className?: string }>;

    expect(element.props).toEqual({
      text: projectMonogram("No project"),
      className: "size-4",
    });
  });
});
