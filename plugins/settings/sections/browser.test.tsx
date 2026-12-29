// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  LocalSettings,
  type BrowserImport,
  type BrowserImportRecords,
  type BrowserImportSource,
} from "@get-bb/plugin/bb-only";
import { fakeInApp } from "@get-bb/plugin/testing/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import { choiceOf } from "../testing/choice";
import { renderSection } from "../testing/render-section";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const PNG = "data:image/png;base64,iVBORw0KGgo=";

const sources: BrowserImportSource[] = [
  {
    id: "chrome",
    name: "Google Chrome",
    icon: PNG,
    profiles: [
      { directory: "Default", name: "Person 1", cookieCount: 3 },
      { directory: "Profile 1", name: "Work", cookieCount: 1 },
    ],
  },
  {
    id: "firefox",
    name: "Firefox",
    profiles: [{ directory: "Profiles/p1", name: "default", cookieCount: 9 }],
  },
  { id: "brave", name: "Brave", profiles: [], unavailable: "browserRunning" },
  { id: "arc", name: "Arc", profiles: [], unavailable: "notInstalled" },
  {
    id: "safari",
    name: "Safari",
    profiles: [],
    unavailable: "unsupportedPlatform",
  },
];

function makeBrowserImport(overrides: Partial<BrowserImport> = {}) {
  return {
    listSources: vi.fn(async () => ({ sources })),
    importCookies: vi.fn(async () => ({
      ok: true as const,
      imported: 2,
      skipped: 1,
      skippedDomains: ["accounts.example.com"],
    })),
    records: choiceOf<BrowserImportRecords>({}),
    ...overrides,
  };
}

const show = (browserImport: BrowserImport | null) =>
  renderSection("browser", [fakeInApp(LocalSettings, { browserImport })]);

function rowButton(id: string): HTMLButtonElement {
  const button = screen
    .getByTestId(`browser-import-${id}`)
    .querySelector("button");
  if (!button) throw new Error(`no button in row ${id}`);
  return button;
}

afterEach(cleanup);

describe("browser settings", () => {
  it.each(["firefox", `storage-${"b".repeat(64)}`])(
    "imports %s directly and records it in the row",
    async (sourceId) => {
      const browserImport = makeBrowserImport({
        listSources: vi.fn(async () => ({
          sources: sources.map((source) =>
            source.id === "firefox" ? { ...source, id: sourceId } : source,
          ),
        })),
      });
      await show(browserImport);
      await waitFor(() => expect(screen.getByText("Firefox")).toBeDefined());
      fireEvent.click(rowButton(sourceId));
      await waitFor(() =>
        expect(screen.getByText("default · 2 cookies imported")).toBeDefined(),
      );
      expect(browserImport.importCookies).toHaveBeenCalledWith({
        sourceId,
        sourceProfileDirectory: "Profiles/p1",
      });
      expect(
        screen.getByText("1 skipped (accounts.example.com)"),
      ).toBeDefined();
      expect(screen.getByText("imported just now")).toBeDefined();
      expect(browserImport.records.observe().getSnapshot().data).toMatchObject({
        [sourceId]: { imported: 2 },
      });
    },
  );

  it("asks for a profile when a browser has several, then imports it", async () => {
    const browserImport = makeBrowserImport();
    await show(browserImport);
    await waitFor(() =>
      expect(screen.getByText("Google Chrome")).toBeDefined(),
    );
    fireEvent.click(rowButton("chrome"));
    expect(screen.getByText("Import from Google Chrome")).toBeDefined();
    fireEvent.click(screen.getByRole("radio", { name: /Work/ }));
    fireEvent.click(screen.getByRole("button", { name: "Import 1 cookie" }));
    await waitFor(() =>
      expect(screen.getByText("Work · 2 cookies imported")).toBeDefined(),
    );
    expect(screen.queryByText("Import from Google Chrome")).toBeNull();
  });

  it("rechecks a running browser from its row", async () => {
    const listSources = vi
      .fn()
      .mockResolvedValueOnce({ sources })
      .mockResolvedValue({
        sources: sources.map((source) =>
          source.id === "brave"
            ? {
                ...source,
                unavailable: undefined,
                profiles: [
                  { directory: "Default", name: "Default", cookieCount: 5 },
                ],
              }
            : source,
        ),
      });
    await show(makeBrowserImport({ listSources }));
    await waitFor(() => expect(screen.getByText("Brave")).toBeDefined());
    fireEvent.click(rowButton("brave"));
    await waitFor(() => expect(rowButton("brave").textContent).toBe("Import…"));
    expect(screen.getByText("5 cookies")).toBeDefined();
  });

  it("says so outside the desktop app", async () => {
    await show(null);
    expect(
      await screen.findByText("Only available in the bb desktop app."),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
  });
});
