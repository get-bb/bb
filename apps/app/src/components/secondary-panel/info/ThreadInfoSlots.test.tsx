// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { QueryClient } from "@tanstack/react-query";
import type { UiPreferencesResponse } from "@bb/server-contract";
import {
  reconcileUiPreferences,
  resetUiPreferencesSyncForTest,
  startUiPreferencesSync,
} from "@/lib/ui-preferences/ui-preferences-sync";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperimentalThreadInfoProps } from "@get-bb/plugin-sdk";
import { defaultUiPreferences, THREAD_PAGE_PLUGIN_ID } from "@bb/domain";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import { DetailRow } from "@/components/ui/detail-card";
import {
  removePluginSlotRegistrations,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { settleLazyModules } from "@/test/lazy-modules";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { InfoSection } from "./info-list";
import {
  ThreadInfoEnvironmentRows,
  ThreadInfoRows,
  ThreadInfoSections,
} from "./ThreadInfoSlots";

function row(label: string) {
  return function Row({ threadId }: ExperimentalThreadInfoProps) {
    return (
      <DetailRow label={label}>
        {label} for {threadId}
      </DetailRow>
    );
  };
}

function section(label: string) {
  return function Section() {
    return (
      <InfoSection label={label} count={1}>
        <p>{label} body</p>
      </InfoSection>
    );
  };
}

function Crashes(): never {
  throw new Error("plugin crashed");
}

function registerEarlierPlugin() {
  setPluginSlotRegistrations(
    "alpha",
    makePluginRegistrationSet({
      threadInfoRows: [
        { id: "first", group: "1_a", order: 10, component: row("Alpha first") },
        {
          id: "second",
          group: "1_a",
          order: 20,
          component: row("Alpha second"),
        },
        { id: "later", group: "3_c", order: 10, component: row("Alpha later") },
      ],
      threadInfoSections: [
        {
          id: "alphaSection",
          group: "1_a",
          order: 10,
          component: section("Alpha section"),
        },
      ],
    }),
  );
}

async function renderInfo(store = createStore()) {
  const { wrapper: Wrapper } = createQueryClientTestHarness();
  const view = render(
    <Wrapper>
      <JotaiProvider store={store}>
        <MemoryRouter>
          <dl>
            <ThreadInfoRows
              threadId="thr_1"
              projectId="proj_1"
              environment={null}
            />
            <ThreadInfoSections
              threadId="thr_1"
              projectId="proj_1"
              environment={null}
            />
          </dl>
        </MemoryRouter>
      </JotaiProvider>
    </Wrapper>,
  );
  await settleLazyModules();
  return view;
}

function uiPreferencesAtDefaults() {
  return Object.fromEntries(
    Object.entries(defaultUiPreferences).map(([key, value]) => [
      key,
      { revision: 0, value },
    ]),
  ) as UiPreferencesResponse["preferences"];
}

afterEach(() => {
  cleanup();
  resetUiPreferencesSyncForTest();
  removePluginSlotRegistrations(THREAD_PAGE_PLUGIN_ID);
  removePluginSlotRegistrations("alpha");
  removePluginSlotRegistrations("demo");
  resetAllCrashedPluginSlotsForTest();
  vi.restoreAllMocks();
});

describe("thread Info slots", () => {
  it("places rows and sections by group, then order, earlier registration first on a tie", async () => {
    registerEarlierPlugin();
    setPluginSlotRegistrations(
      "demo",
      makePluginRegistrationSet({
        threadInfoRows: [
          { id: "own", group: "2_b", component: row("Plugin own group") },
          { id: "unordered", group: "1_a", component: row("Plugin unordered") },
          { id: "tie", group: "1_a", order: 20, component: row("Plugin tie") },
          {
            id: "between",
            group: "1_a",
            order: 15,
            component: row("Plugin between"),
          },
        ],
        threadInfoSections: [
          { id: "late", group: "9_z", component: section("Plugin late") },
          {
            id: "early",
            group: "1_a",
            order: 0,
            component: section("Plugin early"),
          },
        ],
      }),
    );
    await renderInfo();

    expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual(
      [
        "Alpha first",
        "Plugin between",
        "Alpha second",
        "Plugin tie",
        "Plugin unordered",
        "Plugin own group",
        "Alpha later",
      ],
    );
    expect(
      screen.getAllByRole("heading").map((heading) => heading.textContent),
    ).toEqual(["Plugin early1", "Alpha section1", "Plugin late1"]);
    expect(screen.getByText("Plugin between for thr_1")).toBeTruthy();
  });

  it("draws the environment, pull request and git rows for the environment it is given, and the Info tab draws the other rows around them", async () => {
    function envRow(label: string) {
      return function Row({ environment }: ExperimentalThreadInfoProps) {
        return (
          <DetailRow label={label}>
            {environment?.id ?? "no environment"}
          </DetailRow>
        );
      };
    }
    setPluginSlotRegistrations(
      "demo",
      makePluginRegistrationSet({
        threadInfoRows: [
          { id: "late", group: "5_lifecycle", component: envRow("Lifecycle") },
          { id: "git", group: "3_git", component: envRow("Git") },
          {
            id: "pr",
            group: "2_pullRequest",
            component: envRow("Pull request"),
          },
          {
            id: "env",
            group: "2_environment",
            component: envRow("Environment"),
          },
          { id: "thread", group: "1_thread", component: envRow("Thread") },
        ],
      }),
    );
    const { wrapper: Wrapper } = createQueryClientTestHarness();
    render(
      <Wrapper>
        <MemoryRouter>
          <dl data-testid="nested">
            <ThreadInfoEnvironmentRows
              threadId="thr_1"
              projectId="proj_1"
              environment={{ id: "env_2" }}
            />
          </dl>
          <dl data-testid="whole">
            <ThreadInfoRows
              threadId="thr_1"
              projectId="proj_1"
              environment={{ id: "env_1" }}
            />
          </dl>
        </MemoryRouter>
      </Wrapper>,
    );
    await settleLazyModules();

    const rowsIn = (testId: string) =>
      [...screen.getByTestId(testId).querySelectorAll("dt")].map(
        (term) =>
          `${term.textContent}: ${term.nextElementSibling?.textContent}`,
      );
    expect(rowsIn("nested")).toEqual([
      "Environment: env_2",
      "Pull request: env_2",
      "Git: env_2",
    ]);
    expect(rowsIn("whole")).toEqual([
      "Thread: env_1",
      "Environment: env_1",
      "Pull request: env_1",
      "Git: env_1",
      "Lifecycle: env_1",
    ]);
  });

  it("keeps the sections folded that were folded while they belonged to core", async () => {
    const store = createStore();
    startUiPreferencesSync({ queryClient: new QueryClient(), store });
    act(() =>
      reconcileUiPreferences({
        preferences: {
          ...uiPreferencesAtDefaults(),
          "infoPanel.collapsedSections": {
            revision: 1,
            value: ["bb--core/forks"],
          },
        },
      }),
    );
    setPluginSlotRegistrations(
      THREAD_PAGE_PLUGIN_ID,
      makePluginRegistrationSet({
        threadInfoSections: [
          { id: "forks", group: "1_related", component: section("Forks") },
          { id: "other", group: "1_related", component: section("Other") },
        ],
      }),
    );
    await renderInfo(store);

    const isOpen = (name: RegExp) =>
      screen.getByRole("button", { name }).getAttribute("aria-expanded");
    expect(isOpen(/Forks/u)).toBe("false");
    expect(isOpen(/Other/u)).toBe("true");
  });

  it("leaves out only the bb rows it is asked to", async () => {
    setPluginSlotRegistrations(
      THREAD_PAGE_PLUGIN_ID,
      makePluginRegistrationSet({
        threadInfoRows: [
          {
            id: "environment",
            group: "2_environment",
            order: 10,
            component: row("Environment"),
          },
          {
            id: "machine",
            group: "2_environment",
            order: 15,
            component: row("Machine"),
          },
          {
            id: "directory",
            group: "2_environment",
            order: 30,
            component: row("Directory"),
          },
        ],
      }),
    );
    setPluginSlotRegistrations(
      "demo",
      makePluginRegistrationSet({
        threadInfoRows: [
          {
            id: "environment",
            group: "3_git",
            component: row("Plugin environment"),
          },
        ],
      }),
    );
    const { wrapper: Wrapper } = createQueryClientTestHarness();
    render(
      <Wrapper>
        <MemoryRouter>
          <dl data-testid="omitted">
            <ThreadInfoEnvironmentRows
              threadId="thr_1"
              projectId="proj_1"
              environment={{ id: "env_2" }}
              omitRows={["environment"]}
            />
          </dl>
          <dl data-testid="both">
            <ThreadInfoEnvironmentRows
              threadId="thr_1"
              projectId="proj_1"
              environment={{ id: "env_2" }}
              omitRows={["environment", "machine"]}
            />
          </dl>
          <dl data-testid="kept">
            <ThreadInfoEnvironmentRows
              threadId="thr_1"
              projectId="proj_1"
              environment={{ id: "env_2" }}
            />
          </dl>
        </MemoryRouter>
      </Wrapper>,
    );
    await settleLazyModules();

    const termsIn = (testId: string) =>
      [...screen.getByTestId(testId).querySelectorAll("dt")].map(
        (term) => term.textContent,
      );
    expect(termsIn("omitted")).toEqual([
      "Machine",
      "Directory",
      "Plugin environment",
    ]);
    expect(termsIn("both")).toEqual(["Directory", "Plugin environment"]);
    expect(termsIn("kept")).toEqual([
      "Environment",
      "Machine",
      "Directory",
      "Plugin environment",
    ]);
  });

  it("drops only a crashing plugin row or section", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    registerEarlierPlugin();
    setPluginSlotRegistrations(
      "demo",
      makePluginRegistrationSet({
        threadInfoRows: [{ id: "broken", group: "1_a", component: Crashes }],
        threadInfoSections: [
          { id: "broken", group: "1_a", component: Crashes },
        ],
      }),
    );
    await renderInfo();

    expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual(
      ["Alpha first", "Alpha second", "Alpha later"],
    );
    expect(screen.getByText("Alpha section body")).toBeTruthy();
    expect(screen.queryByText(/demo/)).toBeNull();
  });

  it("collapses each section on its own, keyed by registration", async () => {
    registerEarlierPlugin();
    setPluginSlotRegistrations(
      "demo",
      makePluginRegistrationSet({
        threadInfoSections: [
          {
            id: "alphaSection",
            group: "1_a",
            order: 20,
            component: section("Plugin"),
          },
        ],
      }),
    );
    await renderInfo();

    fireEvent.click(screen.getByRole("button", { name: /^Plugin/ }));

    expect(screen.queryByText("Plugin body")).toBeNull();
    expect(screen.getByText("Alpha section body")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: /^Alpha section/ })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });
});
