import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  MARKETPLACE_STATS_FIXTURE,
  MARKETPLACE_V2_FIXTURE,
} from "./marketplace-v2.fixture.js";
import {
  PublicMarketplaceDetailPage,
  PublicMarketplacePage,
} from "./public-marketplace.js";

describe("public marketplace route rendering", () => {
  it("links a six-plugin shelf to its complete ordered collection", () => {
    const template = MARKETPLACE_V2_FIXTURE.plugins[0]!;
    const plugins = Array.from({ length: 8 }, (_, index) => ({
      ...template,
      id: `curated-${index}`,
      displayName: `Curated ${index}`,
    }));
    const manifest = {
      ...MARKETPLACE_V2_FIXTURE,
      plugins,
      collections: [
        {
          id: "launch",
          displayName: "Make bb yours",
          pluginIds: [
            "curated-7",
            "curated-5",
            "missing",
            "curated-3",
            "curated-1",
            "curated-6",
            "curated-4",
            "curated-2",
          ],
        },
      ],
    };
    const render = (
      state: Parameters<typeof PublicMarketplacePage>[0]["state"],
    ) =>
      renderToStaticMarkup(
        <PublicMarketplacePage
          manifest={manifest}
          stats={null}
          state={state}
          onStateChange={() => {}}
        />,
      );
    const ids = (html: string) =>
      [
        ...html.matchAll(
          /class="marketplace-card-link" href="\/marketplace\/(curated-\d+)"/g,
        ),
      ].map((match) => match[1]);
    const shelf =
      render({})
        .split('class="marketplace-shelf marketplace-shelf-notable"')[1]
        ?.split("</section>")[0] ?? "";
    expect(shelf).toContain('href="/marketplace?collection=launch"');
    expect(ids(shelf)).toEqual([
      "curated-7",
      "curated-5",
      "curated-3",
      "curated-1",
      "curated-6",
      "curated-4",
    ]);
    const collection = render({
      collection: "launch",
      sort: "most-installed",
      category: "uncategorized",
    });
    expect(ids(collection)).toEqual([
      "curated-7",
      "curated-5",
      "curated-3",
      "curated-1",
      "curated-6",
      "curated-4",
      "curated-2",
    ]);
    expect(collection).toContain('href="/marketplace">All plugins');
    expect(render({ collection: "unknown" })).toContain(
      "marketplace-shelf-notable",
    );
  });

  it("renders the overview text through the markdown allowlist", () => {
    const entry = {
      ...MARKETPLACE_V2_FIXTURE.plugins[1],
      overview: [
        "## What you get",
        "",
        "Each check stays beside its review. <b>Inline</b> html goes away.",
        "",
        "<script>window.pwned = true</script>",
        "",
        "![logo](https://example.com/logo.png)",
        "",
        "- One [docs page](https://example.com/docs)",
        "- One [plain page](http://example.com)",
        "",
      ].join("\n"),
    };
    const html = renderToStaticMarkup(
      <PublicMarketplaceDetailPage
        manifest={MARKETPLACE_V2_FIXTURE}
        entry={entry}
        stats={MARKETPLACE_STATS_FIXTURE}
      />,
    );
    expect(html).toContain("marketplace-overview-lead");
    const overview = html.slice(
      html.indexOf('class="marketplace-overview"'),
      html.indexOf("More from Acme"),
    );
    expect(overview).toContain("<h3>What you get</h3>");
    expect(overview).toContain("Each check stays beside its review.");
    expect(overview).not.toContain("<script");
    expect(overview).not.toContain("pwned");
    expect(overview).not.toContain("<b>");
    expect(overview).toContain("Inline html goes away.");
    expect(overview).not.toContain("<img");
    expect(overview).toContain(
      'href="https://example.com/docs" target="_blank" rel="noopener noreferrer"',
    );
    expect(overview).not.toContain('href="http://example.com"');
    expect(overview).toContain("plain page");
  });
});
