// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Icon } from "./icon";

afterEach(cleanup);

describe("Archive icon", () => {
  it("draws bb's vendored box with a down arrow, not the hugeicons 4.4 redraw", () => {
    const { container } = render(<Icon name="Archive" />);
    const paths = [...container.querySelectorAll("path")].map((path) =>
      path.getAttribute("d"),
    );
    expect(paths).toHaveLength(3);
    expect(paths[2]).toMatch(/^M12 17L12 10\.5/);
  });
});
