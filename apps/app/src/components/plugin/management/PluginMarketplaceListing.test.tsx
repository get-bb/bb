// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginCatalogSearchEntry } from "@/hooks/queries/plugin-catalog-queries";
import {
  PluginMarketplaceOverview,
  PluginMoreFromAuthorSection,
} from "./PluginMarketplaceListing";

function catalogEntry(pluginId: string): PluginCatalogSearchEntry {
  return {
    entryId: pluginId,
    pluginId,
    displayName: pluginId,
    description: `${pluginId} description`,
    icon: "Zap",
    iconUrl: null,
    iconTinted: false,
    screenshots: [],
    collections: [],
    source: `npm:${pluginId}`,
    repositoryUrl: null,
    marketplace: "bb-community",
    marketplaceDisplayName: "BB Community",
    publisherKey: "bb-community",
    publisherLabel: "BB Community",
    official: true,
    listings: [],
    author: {
      name: "Pat Lee",
      github: "patlee",
      url: "https://github.com/patlee",
    },
    installed: false,
    conflictingInstallSource: null,
    installedByDefault: false,
    installs: null,
    compatible: true,
    incompatibleReason: null,
  };
}

afterEach(cleanup);

describe("plugin marketplace author links", () => {
  it("excludes the current plugin and caps plain teaser rows at four", () => {
    const current = catalogEntry("Current");
    const entries = [
      current,
      catalogEntry("Echo"),
      catalogEntry("Delta"),
      catalogEntry("Charlie"),
      catalogEntry("Bravo"),
      catalogEntry("Alpha"),
      {
        ...catalogEntry("Other"),
        author: { name: "Other", github: null, url: null },
      },
    ];
    const onOpenPlugin = vi.fn();
    render(
      <MemoryRouter>
        <PluginMoreFromAuthorSection
          entry={current}
          catalogEntries={entries}
          onOpenPlugin={onOpenPlugin}
        />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("heading", { name: "More from this author" }),
    ).toBeTruthy();
    expect(
      screen
        .getAllByRole("button", { name: /^Open .+ details$/u })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "Open Alpha details",
      "Open Bravo details",
      "Open Charlie details",
      "Open Delta details",
    ]);
    expect(screen.queryByText("Current")).toBeNull();
    expect(screen.queryByText("Echo")).toBeNull();
    expect(screen.queryByText("Other")).toBeNull();
    expect(screen.queryByRole("button", { name: /install/i })).toBeNull();
    expect(screen.queryByText(/trusted|official|installed/iu)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open Alpha details" }));
    expect(onOpenPlugin).toHaveBeenCalledWith("Alpha");
  });
});

it("opens the clicked catalog screenshot and navigates the lightbox by keyboard", () => {
  render(
    <PluginMarketplaceOverview
      entry={{
        ...catalogEntry("Example Plugin"),
        screenshots: ["/first.png", "/second.png"],
      }}
    />,
  );

  const gallery = screen.getByRole("region", {
    name: "Example Plugin screenshots",
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(
    within(gallery).getByRole("img", { name: "Example Plugin screenshot 2" }),
  );

  const dialog = screen.getByRole("dialog", {
    name: "Example Plugin screenshots",
  });
  const image = (name: string) => within(dialog).getByRole("img", { name });
  expect(image("Example Plugin screenshot 2").getAttribute("src")).toBe(
    "/second.png",
  );

  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "ArrowLeft",
  });
  expect(image("Example Plugin screenshot 1").getAttribute("src")).toBe(
    "/first.png",
  );
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "ArrowRight",
  });
  expect(image("Example Plugin screenshot 2").getAttribute("src")).toBe(
    "/second.png",
  );

  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});
