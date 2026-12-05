import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MarketplaceSidebar } from "./MarketplaceSidebar";

it("marks Browse current and links Installed to core management", () => {
  const html = renderToStaticMarkup(<MarketplaceSidebar />);
  expect(html).toMatch(
    /href="\/plugins\/bb--marketplace\/browse" aria-current="page"/,
  );
  expect(html).toContain("Browse plugins");
  expect(html).toContain('href="/plugins?view=installed"');
  expect(html).toContain("Installed plugins");
  expect(html.match(/aria-current=/g)).toHaveLength(1);
});
