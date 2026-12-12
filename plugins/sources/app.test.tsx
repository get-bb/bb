// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, describe, expect, it } from "vitest";
import {
  SHOW_SITE_ICONS_SETTING,
  sourcesRpcContract,
  type FileSource,
  type LinkSource,
  type ThreadSource,
} from "./contract.js";
import {
  SourcesContextCardSection,
  SourcesInfoSection,
} from "./ui/SourcesSection.js";

afterEach(cleanup);

const base = {
  title: null,
  kinds: ["agent" as const],
  mentions: 1,
  pinned: false,
  firstSeenAt: 1,
  lastSeenAt: 1,
  chosenAt: null,
};

function link(overrides: Partial<LinkSource>): LinkSource {
  return {
    ...base,
    type: "link",
    url: "https://example.com/",
    host: "example.com",
    ...overrides,
  };
}

function file(overrides: Partial<FileSource>): FileSource {
  return {
    ...base,
    type: "file",
    path: "/work/repo/a.ts",
    hostId: "host_a",
    folder: false,
    exists: true,
    fileTarget: { kind: "host", hostId: "host_a", path: "/work/repo/a.ts" },
    ...overrides,
  };
}

const SLOT_PROPS = {
  threadId: "thr_1",
  projectId: "proj_1",
  environment: null,
};

function renderCard(sources: ThreadSource[], showSiteIcons = false) {
  return renderSlot({ component: SourcesContextCardSection }, SLOT_PROPS, {
    experimental_rpcContract: sourcesRpcContract,
    rpc: { list: () => ({ sources }) },
    settings: { [SHOW_SITE_ICONS_SETTING]: showSiteIcons },
  });
}

function never(): Promise<never> {
  return new Promise(() => {});
}

function rowNames(slot: ReturnType<typeof renderCard>): (string | null)[] {
  return slot
    .getAllByRole("button", { name: /^[ABC]$/ })
    .map((button) => button.textContent);
}

describe("the Sources section of the thread context card", () => {
  it("shows link text, or host and path, and file names with their folder", async () => {
    const slot = renderCard([
      link({
        url: "https://github.com/get-bb/bb/pull/42",
        host: "github.com",
        title: "Fix the card",
        pinned: true,
      }),
      link({ url: "https://www.example.com/docs/", host: "www.example.com" }),
      file({ path: "/work/repo/src/views/App.tsx" }),
    ]);
    await slot.findByText("Fix the card");
    expect(slot.queryByText("github.com")).toBeNull();
    slot.getByText("example.com/docs");
    slot.getByText("App.tsx");
    slot.getByText("src/views");
  });

  it("loads site icons from Google only when the setting is on", async () => {
    const sources = [
      link({ url: "https://github.com/x", host: "github.com", title: "X" }),
      link({
        url: "http://localhost:3000/",
        host: "localhost:3000",
        title: "Dev",
      }),
    ];
    const off = renderCard(sources, false);
    await off.findByText("X");
    expect(off.container.querySelectorAll("img")).toHaveLength(0);
    cleanup();
    const on = renderCard(sources, true);
    await on.findByText("X");
    const images = [...on.container.querySelectorAll("img")].map((img) =>
      img.getAttribute("src"),
    );
    expect(images).toEqual([
      "https://www.google.com/s2/favicons?domain=github.com&sz=32",
    ]);
  });

  it("renders nothing for a thread without sources", async () => {
    const slot = renderCard([]);
    await waitFor(() => expect(slot.rpcCalls.length).toBeGreaterThan(0));
    expect(slot.container.textContent).toBe("");
  });
});

describe("changing sources", () => {
  it("shows a link added from the + popover before the server answers", async () => {
    const added: unknown[] = [];
    const slot = renderSlot(
      { component: SourcesContextCardSection },
      SLOT_PROPS,
      {
        experimental_rpcContract: sourcesRpcContract,
        rpc: {
          list: () => ({ sources: [link({ title: "A" })] }),
          add: (input: unknown) => {
            added.push(input);
            return never();
          },
        },
        settings: { [SHOW_SITE_ICONS_SETTING]: false },
      },
    );
    fireEvent.click(await slot.findByLabelText("Add a source"));
    fireEvent.change(await slot.findByLabelText("Link or file path"), {
      target: { value: " https://b.dev " },
    });
    fireEvent.change(slot.getByLabelText("Title"), {
      target: { value: "B docs" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Add" }));
    await slot.findByText("B docs");
    expect(added).toEqual([
      {
        threadId: "thr_1",
        target: "https://b.dev",
        title: "B docs",
        hostId: null,
        pinned: false,
      },
    ]);
  });

  it("shows the Info tab section with a hint when a thread has none", async () => {
    const slot = renderSlot({ component: SourcesInfoSection }, SLOT_PROPS, {
      experimental_rpcContract: sourcesRpcContract,
      rpc: { list: () => ({ sources: [] }) },
      settings: { [SHOW_SITE_ICONS_SETTING]: false },
    });
    await slot.findByText(/right-click a link in the thread/);
    slot.getByLabelText("Add a source");
  });

  it("reorders pinned sources from the menu before the server answers", async () => {
    const moved: unknown[] = [];
    const slot = renderSlot({ component: SourcesInfoSection }, SLOT_PROPS, {
      experimental_rpcContract: sourcesRpcContract,
      rpc: {
        list: () => ({
          sources: [
            link({ url: "https://a.dev/", title: "A", pinned: true }),
            link({ url: "https://b.dev/", title: "B", pinned: true }),
            link({ url: "https://c.dev/", title: "C" }),
          ],
        }),
        movePinned: (input: unknown) => {
          moved.push(input);
          return never();
        },
      },
      settings: { [SHOW_SITE_ICONS_SETTING]: false },
    });
    fireEvent.keyDown(await slot.findByLabelText("Actions for A"), {
      key: "Enter",
    });
    const moveDown = await slot.findByRole("menuitem", { name: "Move down" });
    expect(slot.queryByRole("menuitem", { name: "Move up" })).toBeNull();
    fireEvent.click(moveDown);
    await waitFor(() => expect(rowNames(slot)).toEqual(["B", "A", "C"]));
    expect(moved).toEqual([
      {
        threadId: "thr_1",
        target: "https://a.dev/",
        hostId: null,
        before: null,
      },
    ]);
    fireEvent.keyDown(await slot.findByLabelText("Actions for C"), {
      key: "Enter",
    });
    await slot.findByRole("menuitem", { name: "Pin to top" });
    expect(slot.queryByRole("menuitem", { name: "Move down" })).toBeNull();
  });

  it("pins and removes from the Info tab menu before the server answers", async () => {
    const calls: unknown[] = [];
    const slot = renderSlot({ component: SourcesInfoSection }, SLOT_PROPS, {
      experimental_rpcContract: sourcesRpcContract,
      rpc: {
        list: () => ({
          sources: [
            link({ url: "https://a.dev/", title: "A" }),
            link({ url: "https://b.dev/", title: "B" }),
          ],
        }),
        setPinned: (input: unknown) => {
          calls.push(input);
          return never();
        },
        remove: (input: unknown) => {
          calls.push(input);
          return never();
        },
      },
      settings: { [SHOW_SITE_ICONS_SETTING]: false },
    });
    fireEvent.keyDown(await slot.findByLabelText("Actions for B"), {
      key: "Enter",
    });
    for (const label of ["Open link", "Copy link", "Remove"]) {
      await slot.findByRole("menuitem", { name: label });
    }
    fireEvent.click(await slot.findByRole("menuitem", { name: "Pin to top" }));
    await waitFor(() => expect(rowNames(slot)).toEqual(["B", "A"]));
    fireEvent.keyDown(await slot.findByLabelText("Actions for A"), {
      key: "Enter",
    });
    fireEvent.click(await slot.findByRole("menuitem", { name: "Remove" }));
    await waitFor(() => expect(rowNames(slot)).toEqual(["B"]));
    expect(calls).toEqual([
      {
        threadId: "thr_1",
        target: "https://b.dev/",
        hostId: null,
        pinned: true,
      },
      { threadId: "thr_1", target: "https://a.dev/", hostId: null },
    ]);
  });
});

describe("Add to Sources and Pin in Sources", () => {
  async function items(input: Record<string, unknown>) {
    const app = await loadPluginApp(() => import("./app"));
    const calls: { method: string; input: unknown }[] = [];
    const sdk = {
      plugins: {
        callRpc: async (args: { method: string; input: unknown }) => {
          calls.push({ method: args.method, input: args.input });
          return { source: link({}) };
        },
      },
    };
    const evaluated = app.referenceActions.map((action) =>
      action.item({
        sdk,
        threadId: "thr_1",
        messageId: null,
        ...input,
      } as never),
    );
    return { evaluated, calls, actions: app.referenceActions };
  }

  it("adds a chat link with its text as the title, pinning in one call", async () => {
    const { evaluated, calls, actions } = await items({
      reference: { kind: "url", url: "https://react.dev/learn" },
      surface: "chat-link",
      label: "React tutorial",
    });
    expect(actions.map((action) => action.group)).toEqual(["3_save", "3_save"]);
    expect(evaluated.map((item) => item?.label)).toEqual([
      "Add to Sources",
      "Pin in Sources",
    ]);
    await evaluated[1]?.run();
    expect(calls).toEqual([
      {
        method: "add",
        input: {
          threadId: "thr_1",
          target: "https://react.dev/learn",
          title: "React tutorial",
          hostId: null,
          pinned: true,
        },
      },
    ]);
  });

  it("adds a previewed file on its own machine without a title", async () => {
    const { evaluated, calls } = await items({
      reference: {
        kind: "file",
        hostId: "host_b",
        path: "/r/docs/plan.md",
        lineRange: { startLine: 2, endLine: 4 },
      },
      surface: "file-preview",
      label: null,
    });
    await evaluated[0]?.run();
    expect(calls).toEqual([
      {
        method: "add",
        input: {
          threadId: "thr_1",
          target: "/r/docs/plan.md",
          title: null,
          hostId: "host_b",
          pinned: false,
        },
      },
    ]);
  });

  it("shows a menu add in the thread's open Sources list before the server answers", async () => {
    const added: unknown[] = [];
    const slot = renderSlot({ component: SourcesInfoSection }, SLOT_PROPS, {
      experimental_rpcContract: sourcesRpcContract,
      rpc: {
        list: () => ({
          sources: [link({ url: "https://a.dev/", title: "A" })],
        }),
        add: (input: unknown) => {
          added.push(input);
          return never();
        },
      },
      settings: { [SHOW_SITE_ICONS_SETTING]: false },
    });
    await waitFor(() => expect(rowNames(slot)).toEqual(["A"]));
    const { evaluated, calls } = await items({
      reference: { kind: "url", url: "https://react.dev/learn" },
      surface: "chat-link",
      label: "B",
    });
    void evaluated[1]?.run();
    await waitFor(() => expect(rowNames(slot)).toEqual(["B", "A"]));
    expect(added).toEqual([
      {
        threadId: "thr_1",
        target: "https://react.dev/learn",
        title: "B",
        hostId: null,
        pinned: true,
      },
    ]);
    expect(calls).toEqual([]);
  });

  it("uses no title when an inline-code path names the file", async () => {
    const { evaluated, calls } = await items({
      reference: { kind: "file", hostId: "host_a", path: "/r/src/app.ts" },
      surface: "chat-link",
      label: "src/app.ts:12",
    });
    await evaluated[0]?.run();
    expect(calls[0]?.input).toMatchObject({ title: null });
  });
});
