// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { afterEach, describe, expect, it } from "vitest";
import {
  codeFencePicksAtom,
  messageDirectivePicksAtom,
} from "@/lib/plugin-choice-picks";
import {
  markPluginFrontendBootStarted,
  markPluginFrontendSettleFloorReached,
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import {
  resetPluginSlotStoreForTest,
  setBuiltinPluginIds,
  setLoadingPluginFrontends,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { fileOpenerPreferenceAtom } from "@/lib/file-opener-preference";
import {
  MarkdownRendererChoicesSection,
  FileOpenerChoicesSection,
  PluginSlotChoiceRows,
} from "./PluginChoiceSettings";

const SHELLS = ["bash", "sh", "shell", "zsh", "console", "terminal"];

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
});

function renderChoices() {
  const store = createStore();
  render(
    <JotaiProvider store={store}>
      <PluginSlotChoiceRows />
      <FileOpenerChoicesSection />
      <MarkdownRendererChoicesSection />
    </JotaiProvider>,
  );
  return store;
}

async function choose(trigger: HTMLElement, option: RegExp) {
  fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
  const item = await screen.findByRole("menuitem", { name: option });
  act(() => {
    fireEvent.click(item);
  });
}

describe("plugin choice settings", () => {
  it("switches every language two shell renderers share from one row", async () => {
    for (const pluginId of ["bang-shell", "inline-terminal"]) {
      setPluginSlotRegistrations(
        pluginId,
        makePluginRegistrationSet({
          codeFenceRenderers: [
            { id: "run", languages: SHELLS, component: () => null },
          ],
        }),
      );
    }
    const store = renderChoices();
    const rows = screen.getAllByRole("button", { name: /code blocks$/u });
    expect(rows).toHaveLength(1);
    const [row] = rows;
    if (row === undefined) throw new Error("no shell row");
    expect(row.getAttribute("aria-label")).toBe(
      "Plugin for bash, console, sh, shell, terminal, zsh code blocks",
    );
    expect(row.textContent).toContain("Automatic");

    await choose(row, /^inline-terminal/u);

    expect(store.get(codeFencePicksAtom)).toEqual(
      Object.fromEntries(
        SHELLS.map((language) => [language, "inline-terminal/run"]),
      ),
    );
  });

  it("lists a directive several plugins claim as not chosen until the user picks one", async () => {
    setBuiltinPluginIds(["tasks"]);
    for (const pluginId of ["tasks", "tasks-plus"]) {
      setPluginSlotRegistrations(
        pluginId,
        makePluginRegistrationSet({
          messageDirectives: [{ id: "task", component: () => null }],
        }),
      );
    }
    const store = renderChoices();
    const row = screen.getByRole("button", {
      name: "Plugin for ::task directives",
    });
    expect(row.textContent).toContain("Not chosen");

    await choose(row, /^tasks \(from bb\)/u);

    expect(store.get(messageDirectivePicksAtom)).toEqual({
      task: "tasks/task",
    });
  });

  it("offers a row for a code block or directive only one plugin draws, so the user can switch it back to bb's own", async () => {
    setPluginSlotRegistrations(
      "bang-shell",
      makePluginRegistrationSet({
        codeFenceRenderers: [
          { id: "run", languages: ["bash"], component: () => null },
        ],
        messageDirectives: [{ id: "run", component: () => null }],
      }),
    );
    const store = renderChoices();
    expect(screen.getByText("Markdown")).toBeTruthy();
    const fence = screen.getByRole("button", {
      name: "Plugin for bash code blocks",
    });
    const directive = screen.getByRole("button", {
      name: "Plugin for ::run directives",
    });
    expect(fence.textContent).toContain("Automatic");
    expect(directive.textContent).toContain("Automatic");

    await choose(fence, /^bb \(built-in\)/u);
    await choose(directive, /^Show as text/u);

    expect(store.get(codeFencePicksAtom)).toEqual({ bash: "__builtin__" });
    expect(store.get(messageDirectivePicksAtom)).toEqual({
      run: "__builtin__",
    });
  });

  it("keeps last boot's rows in place while their plugins load, so later sections do not move", () => {
    const registerViewers = () => {
      setPluginSlotRegistrations(
        "pdf-viewer",
        makePluginRegistrationSet({
          fileOpeners: [
            {
              id: "pdf",
              title: "PDF viewer",
              extensions: ["pdf"],
              filenames: ["makefile"],
              component: () => null,
            },
          ],
        }),
      );
      setPluginSlotRegistrations(
        "genui",
        makePluginRegistrationSet({
          codeFenceRenderers: [
            { id: "ui", languages: ["ui"], component: () => null },
          ],
        }),
      );
    };
    registerViewers();
    markPluginFrontendBootStarted();
    markPluginFrontendsSettled();
    renderChoices();
    cleanup();

    resetPluginSlotStoreForTest();
    resetPluginFrontendBootStateForTest();
    setLoadingPluginFrontends(["pdf-viewer", "genui"]);
    renderChoices();
    const pdfRow = screen.getByRole("button", {
      name: "Plugin for .pdf files",
    });
    const uiRow = screen.getByRole("button", {
      name: "Plugin for ui code blocks",
    });
    const makefileRow = screen.getByRole("button", {
      name: "Plugin for Files named makefile",
    });

    act(() => {
      registerViewers();
      setLoadingPluginFrontends([]);
    });
    expect(screen.getByRole("button", { name: "Plugin for .pdf files" })).toBe(
      pdfRow,
    );
    expect(
      screen.getByRole("button", { name: "Plugin for ui code blocks" }),
    ).toBe(uiRow);
    expect(
      screen.getByRole("button", { name: "Plugin for Files named makefile" }),
    ).toBe(makefileRow);
  });

  it("drops a remembered row once its plugin loads without it", () => {
    setPluginSlotRegistrations(
      "pdf-viewer",
      makePluginRegistrationSet({
        fileOpeners: [
          {
            id: "pdf",
            title: "PDF viewer",
            extensions: ["pdf"],
            filenames: [],
            component: () => null,
          },
        ],
      }),
    );
    markPluginFrontendBootStarted();
    markPluginFrontendsSettled();
    renderChoices();
    cleanup();

    resetPluginSlotStoreForTest();
    resetPluginFrontendBootStateForTest();
    setLoadingPluginFrontends(["pdf-viewer"]);
    renderChoices();
    expect(
      screen.getByRole("button", { name: "Plugin for .pdf files" }),
    ).toBeDefined();

    act(() => {
      setLoadingPluginFrontends([]);
    });
    expect(
      screen.queryByRole("button", { name: "Plugin for .pdf files" }),
    ).toBeNull();
  });

  it("keeps a remembered opener's option disabled until its plugin registers it", async () => {
    const registerPdf = () =>
      setPluginSlotRegistrations(
        "pdf-viewer",
        makePluginRegistrationSet({
          fileOpeners: [
            {
              id: "pdf",
              title: "PDF viewer",
              extensions: ["pdf"],
              filenames: [],
              component: () => null,
            },
          ],
        }),
      );
    registerPdf();
    markPluginFrontendBootStarted();
    markPluginFrontendsSettled();
    renderChoices();
    cleanup();

    resetPluginSlotStoreForTest();
    resetPluginFrontendBootStateForTest();
    setLoadingPluginFrontends(["pdf-viewer"]);
    const store = renderChoices();
    const trigger = screen.getByRole("button", {
      name: "Plugin for .pdf files",
    });
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
    const pending = await screen.findByRole("menuitem", {
      name: /^PDF viewer/u,
    });
    expect(pending.getAttribute("aria-disabled")).toBe("true");
    act(() => {
      fireEvent.click(pending);
    });
    expect(store.get(fileOpenerPreferenceAtom)).toEqual({});
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });

    act(() => {
      registerPdf();
      setLoadingPluginFrontends([]);
    });
    await choose(
      screen.getByRole("button", { name: "Plugin for .pdf files" }),
      /^PDF viewer/u,
    );
    expect(store.get(fileOpenerPreferenceAtom)).toEqual({
      pdf: "pdf-viewer/pdf",
    });
  });

  it("keeps remembered rows and their stored snapshot when the idle floor passes before plugin boot starts", () => {
    setPluginSlotRegistrations(
      "pdf-viewer",
      makePluginRegistrationSet({
        fileOpeners: [
          {
            id: "pdf",
            title: "PDF viewer",
            extensions: ["pdf"],
            filenames: [],
            component: () => null,
          },
        ],
      }),
    );
    markPluginFrontendBootStarted();
    markPluginFrontendsSettled();
    renderChoices();
    cleanup();
    const snapshot = () =>
      Object.keys(window.localStorage)
        .filter((key) => key.startsWith("bb.remembered-plugin-entries."))
        .map((key) => window.localStorage.getItem(key))
        .sort();
    const stored = snapshot();
    expect(stored.some((value) => value?.includes("pdf-viewer"))).toBe(true);

    resetPluginSlotStoreForTest();
    resetPluginFrontendBootStateForTest();
    renderChoices();
    act(() => {
      markPluginFrontendSettleFloorReached();
    });

    expect(
      screen.getByRole("button", { name: "Plugin for .pdf files" }),
    ).toBeDefined();
    expect(snapshot()).toEqual(stored);
  });

  it("remembers rows that registered even when the visit ends before every plugin loads", () => {
    markPluginFrontendBootStarted();
    setLoadingPluginFrontends(["pdf-viewer", "slow-plugin"]);
    renderChoices();
    act(() => {
      setPluginSlotRegistrations(
        "pdf-viewer",
        makePluginRegistrationSet({
          fileOpeners: [
            {
              id: "pdf",
              title: "PDF viewer",
              extensions: ["pdf"],
              filenames: [],
              component: () => null,
            },
          ],
        }),
      );
      setLoadingPluginFrontends(["slow-plugin"]);
    });
    cleanup();

    resetPluginSlotStoreForTest();
    resetPluginFrontendBootStateForTest();
    setLoadingPluginFrontends(["pdf-viewer", "slow-plugin"]);
    renderChoices();
    expect(
      screen.getByRole("button", { name: "Plugin for .pdf files" }),
    ).toBeDefined();
  });
});
