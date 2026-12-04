import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { ComposerPlanFollowUpBanner } from "./ComposerPlanFollowUpBanner";

describe("the plan strip", () => {
  it("says that a plan is ready and which, as two things", () => {
    const html = renderToStaticMarkup(
      <ComposerPlanFollowUpBanner planTitle="Cache the pricing client" />,
    );
    const text = html
      .replace(/<[^>]+>/g, "\u0000")
      .split("\u0000")
      .filter(Boolean);
    expect(text).toEqual(["Plan ready:", "Cache the pricing client"]);
    expect(html).toContain("data-plan-title");
  });

  it("without a title says only that a plan is ready", () => {
    const html = renderToStaticMarkup(<ComposerPlanFollowUpBanner planTitle={null} />);
    expect(html.replace(/<[^>]+>/g, "")).toBe("Plan ready");
  });
});
