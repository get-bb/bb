// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ThreadListEntry } from "@bb/domain";
import type { ThreadSearchResponse } from "@bb/server-contract";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";
import { Navigate, Projects, Threads } from "@get-bb/plugin";
import { fakeInApp } from "@get-bb/plugin/testing/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import { always, renderSection } from "../testing/render-section";

type Api = Parameters<typeof fakeInApp<typeof Threads>>[1];

const archived = (
  id: string,
  title: string,
  overrides: Partial<ThreadListEntry> = {},
) =>
  makeThreadListEntry({
    id,
    title,
    projectId: "proj_bb",
    archivedAt: 1,
    ...overrides,
  });
const threads = [
  archived("thr_one", "Fix the login page"),
  archived("thr_two", "Write docs", { projectId: "proj_docs" }),
];

async function renderArchived(api: Api = {}) {
  const list = vi.fn(async () => threads);
  const slot = await renderSection("archived", [
    fakeInApp(Threads, { list, ...api }),
    fakeInApp(Navigate, { threadHref: (id) => `/threads/${id}` }),
    fakeInApp(Projects, {
      observe: () =>
        always([
          { id: "proj_bb", name: "bb" },
          { id: "proj_docs", name: "Docs" },
        ] as never),
    }),
  ]);
  await screen.findByText("Fix the login page");
  return { ...slot, list };
}

const search = (value: string) =>
  fireEvent.change(
    screen.getByRole("textbox", { name: "Search archived threads" }),
    { target: { value } },
  );

afterEach(cleanup);

describe("Archived threads", () => {
  it("groups the threads by project and links to each of them", async () => {
    const { list } = await renderArchived();
    expect(
      screen.getAllByRole("heading").map(({ textContent }) => textContent),
    ).toEqual(["bb", "Docs"]);
    expect(
      screen.getByText("Fix the login page").closest("a")?.getAttribute("href"),
    ).toBe("/threads/thr_one");
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ archived: true, limit: 50, offset: 0 }),
    );
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("asks bb for child threads only", async () => {
    const { list } = await renderArchived();
    fireEvent.pointerDown(screen.getByRole("button", { name: "All threads" }), {
      button: 0,
    });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Child threads" }),
    );
    await screen.findByText("No archived threads match these filters.");
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({ hasParent: true }),
    );
  });

  it("filters loaded titles by one character and searches bb from two", async () => {
    const find = vi.fn<NonNullable<Api["search"]>>(
      async () =>
        ({
          active: { results: [], hasMore: false },
          archived: {
            results: [{ thread: threads[1]!, matches: [] }],
            hasMore: false,
          },
        }) as unknown as ThreadSearchResponse,
    );
    await renderArchived({ search: find });
    search("w");
    await waitFor(() =>
      expect(screen.queryByText("Fix the login page")).toBeNull(),
    );
    expect(screen.getByText("Write docs")).toBeTruthy();
    expect(find).not.toHaveBeenCalled();
    search("docs ");
    expect(screen.getByText("Loading archived threads…")).toBeTruthy();
    await screen.findByText("Write docs");
    expect(find).toHaveBeenCalledWith(
      "docs",
      expect.objectContaining({ limitPerGroup: "50" }),
    );
  });

  it("removes a thread at once and brings it back when bb refuses", async () => {
    let refuse = (_error: Error) => {};
    const unarchive = vi.fn(
      () =>
        new Promise<never>((_resolve, reject) => {
          refuse = reject;
        }),
    );
    await renderArchived({ unarchive });
    fireEvent.click(screen.getAllByRole("button", { name: /unarchive/iu })[0]!);
    await waitFor(() =>
      expect(screen.queryByText("Fix the login page")).toBeNull(),
    );
    expect(unarchive).toHaveBeenCalledWith("thr_one");
    refuse(new Error("No"));
    expect(await screen.findByText("Fix the login page")).toBeTruthy();
  });

  it("reads again when a thread was archived somewhere else", async () => {
    const { list, tell } = await renderArchived();
    expect(list).toHaveBeenCalledTimes(1);
    await tell("archived-changed");
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });
});
