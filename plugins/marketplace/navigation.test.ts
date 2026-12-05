import { describe, expect, it } from "vitest";
import { parseMarketplaceRoute, marketplaceHref } from "./navigation";
describe("marketplace deep links", () => {
  it("decodes exactly once for redirected and panel-generated author links", () => {
    const author = "7:example:name:A/B%20C";
    expect(
      parseMarketplaceRoute("author/" + encodeURIComponent(author)),
    ).toEqual({ kind: "author", id: author });
    expect(
      parseMarketplaceRoute(
        "author/" + author.split("/").map(encodeURIComponent).join("/"),
      ),
    ).toEqual({ kind: "author", id: author });
    expect(
      marketplaceHref(
        "entry/agent",
        new URLSearchParams({ listing: "A+B/C" }).toString(),
      ),
    ).toBe("/plugins/bb--marketplace/browse/entry/agent?listing=A%2BB%2FC");
  });
  it.each(["entry", "other/id", "author/%GG", "entry/"])(
    "rejects malformed deep link %s",
    (path) => {
      expect(parseMarketplaceRoute(path).kind).toBe("missing");
    },
  );
});
