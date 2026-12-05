// @vitest-environment jsdom
import { type ReactNode } from "react";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, vi, it, expect } from "vitest";
import {
  CatalogPluginDetail,
  CatalogPluginDetailBanner,
} from "./CatalogPluginDetail";
import { createQueryClientTestHarness } from "./test/query-client";
import { MemoryRouter } from "./test/navigation";
import type { PluginCatalogSearchEntry } from "./data";
afterEach(cleanup);
function renderWithQueryClient(node: ReactNode) {
  return render(<MemoryRouter>{node}</MemoryRouter>, {
    wrapper: createQueryClientTestHarness().wrapper,
  });
}
const GITHUB_CATALOG_ENTRY = {
  entryId: "github",
  marketplace: "bb-official",
  pluginId: "github",
  displayName: "GitHub",
  description: "Browse GitHub issues and pull requests in BB.",
  icon: "Github",
  iconUrl: null,
  iconTinted: false,
  category: "Developer tools",
  screenshots: [],
  collections: [],
  source: "builtin:github",
  repositoryUrl: null,
  marketplaceDisplayName: "BB Official",
  publisherKey: "bb-official",
  publisherLabel: "BB Official",
  official: true,
  listings: [],
  author: null,
  installed: false,
  conflictingInstallSource: null,
  installedByDefault: false,
  installs: null,
  compatible: true,
  incompatibleReason: null,
} satisfies PluginCatalogSearchEntry;

describe("Marketplace listing lifecycle", () => {
  it("offers Install from an unowned BB Official plugin detail page", () => {
    const onInstall = vi.fn();
    const { container } = renderWithQueryClient(
      <CatalogPluginDetail
        entry={GITHUB_CATALOG_ENTRY}
        onInstall={onInstall}
        catalogEntries={[GITHUB_CATALOG_ENTRY]}
        onOpenPlugin={() => undefined}
      />,
    );

    expect(screen.getByRole("heading", { name: "GitHub" })).toBeTruthy();
    expect(screen.getAllByText("BB Official").length).toBeGreaterThan(0);
    expect(screen.queryByText("Developer tools")).toBeNull();
    expect(
      screen.getByText("Browse GitHub issues and pull requests in BB."),
    ).toBeTruthy();
    expect(screen.queryByText("Capabilities")).toBeNull();
    expect(container.querySelector('[data-icon="Github"]')).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Install GitHub" }));
    expect(onInstall).toHaveBeenCalledWith(GITHUB_CATALOG_ENTRY);
  });

  it("links the catalog entry's repository from the metadata line", () => {
    renderWithQueryClient(
      <CatalogPluginDetail
        entry={{
          ...GITHUB_CATALOG_ENTRY,
          repositoryUrl: "https://github.com/acme/bb-github",
        }}
        onInstall={() => {}}
        catalogEntries={[]}
        onOpenPlugin={() => undefined}
      />,
    );

    const link = screen.getByRole("link", {
      name: /github\.com\/acme\/bb-github/u,
    });
    expect(link.getAttribute("href")).toBe("https://github.com/acme/bb-github");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("loads remote screenshots only in detail and shows the listed date", () => {
    const { container } = renderWithQueryClient(
      <CatalogPluginDetail
        entry={{
          ...GITHUB_CATALOG_ENTRY,
          screenshots: ["https://images.example/plugin.png"],
          publishedAt: "2026-08-20T00:00:00Z",
        }}
        onInstall={() => undefined}
        catalogEntries={[]}
        onOpenPlugin={() => undefined}
      />,
    );

    const screenshot = screen.getByRole("img", {
      name: "GitHub screenshot 1",
    });
    expect(screenshot.getAttribute("src")).toBe(
      "https://images.example/plugin.png",
    );
    expect(screenshot.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(screenshot.getAttribute("loading")).toBe("lazy");
    expect(screen.getByText("Listed")).toBeTruthy();
    expect(container.textContent).not.toContain("Last updated");
  });

  it("links the category from the byline and drops the duplicate official marketplace", () => {
    renderWithQueryClient(
      <>
        <CatalogPluginDetail
          entry={{
            ...GITHUB_CATALOG_ENTRY,
            categoryId: "code-and-reviews",
            category: "Code & Reviews",
          }}
          onInstall={() => undefined}
          catalogEntries={[]}
          onOpenPlugin={() => undefined}
        />
      </>,
    );

    const link = screen.getByRole("link", {
      name: "Browse Code & Reviews plugins",
    });
    expect(link.getAttribute("href")).toBe(
      "/plugins/bb--marketplace/browse?shelf=category%3Acode-and-reviews",
    );
    expect(screen.queryByText("Marketplace")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Details" })).toBeNull();
  });

  it("explains why an incompatible official plugin cannot be installed", () => {
    const incompatibleEntry = {
      ...GITHUB_CATALOG_ENTRY,
      compatible: false,
      incompatibleReason: "Requires bb 0.20 or newer.",
    };
    renderWithQueryClient(
      <>
        <CatalogPluginDetailBanner
          entry={incompatibleEntry}
          onOpenPlugin={vi.fn()}
        />
        <CatalogPluginDetail
          entry={incompatibleEntry}
          onInstall={() => {}}
          catalogEntries={[incompatibleEntry]}
          onOpenPlugin={() => undefined}
        />
      </>,
    );

    expect(screen.queryByRole("alert")).toBeNull();
    const compatibilityStatus = screen
      .getByText("Update bb to install this plugin")
      .closest("div[class*='bg-surface-recessed']");
    expect(compatibilityStatus).not.toBeNull();
    if (compatibilityStatus === null) return;
    expect(compatibilityStatus.textContent).toContain(
      "Update bb to install this plugin",
    );
    expect(compatibilityStatus.textContent).toContain(
      "Requires bb 0.20 or newer.",
    );
    expect(
      screen
        .getByRole("button", { name: "Install GitHub" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("installs a plugin listed by two marketplaces from the one the user picks", () => {
    const onInstall = vi.fn();
    const listing = {
      entryId: "acme-github",
      source: "git:https://github.com/acme/bb-github.git@^1.0.0",
    };
    const entry = {
      ...GITHUB_CATALOG_ENTRY,
      ...listing,
      pluginId: "acme-github",
      marketplace: "bb-community",
      marketplaceDisplayName: "BB Community",
      publisherLabel: "BB Community",
      official: true,
      listings: [
        {
          ...listing,
          marketplace: "bb-community",
          marketplaceDisplayName: "BB Community",
          publisherLabel: "BB Community",
          official: true,
        },
        {
          ...listing,
          marketplace: "acme",
          marketplaceDisplayName: "Acme Plugins",
          publisherLabel: "Acme Plugins",
          official: false,
        },
      ],
    } satisfies PluginCatalogSearchEntry;
    renderWithQueryClient(
      <CatalogPluginDetail
        entry={entry}
        onInstall={onInstall}
        catalogEntries={[entry]}
        onOpenPlugin={() => undefined}
      />,
    );

    fireEvent.click(screen.getByRole("radio", { name: /Acme Plugins/u }));
    fireEvent.click(screen.getByRole("button", { name: /^Install/u }));

    expect(onInstall).toHaveBeenCalledWith(
      expect.objectContaining({
        marketplace: "acme",
        publisherLabel: "Acme Plugins",
        official: false,
      }),
    );
  });

  it("copies the public marketplace link for a BB Community catalog entry", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const entry = {
      ...GITHUB_CATALOG_ENTRY,
      entryId: "acme github",
      pluginId: "acme-github",
      marketplace: "bb-community",
      marketplaceDisplayName: "BB Community",
      official: false,
    } satisfies PluginCatalogSearchEntry;
    renderWithQueryClient(
      <CatalogPluginDetail
        entry={entry}
        onInstall={() => {}}
        catalogEntries={[entry]}
        onOpenPlugin={() => undefined}
      />,
    );

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "GitHub actions" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy marketplace link" }),
    );
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        "https://getbb.app/marketplace/acme%20github",
      ),
    );
  });
});
