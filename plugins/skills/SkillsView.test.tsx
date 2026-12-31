// @vitest-environment jsdom

import { type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render as renderDom,
  screen,
  waitFor,
} from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ProviderInfo } from "@bb/domain";
import type { SkillSummary } from "@bb/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { makeProviderInfo } from "@bb/test-helpers/domain-fixtures";
import { createBrowserBbSdk } from "@bb/sdk/browser";
import { SkillsOverview } from "./SkillsCollection";
import { useSkillFile } from "./skill-file";
import { SkillsLibrary } from "./SkillsLibrary";
const sdk = createBrowserBbSdk({
  baseUrl: "http://localhost",
  fetch: (...args) => fetch(...args),
});
const navigate = { toCompose: vi.fn(), toPluginPanel: vi.fn() };
vi.mock("@get-bb/plugin", async (original) => {
  const actual = await original<typeof import("@get-bb/plugin")>();
  return {
    ...actual,
    Navigate: { ...actual.Navigate, useCanOpenFile: () => false },
    Ui: {
      ...actual.Ui,
      Markdown: ({ content }: { content: string }) => <div>{content}</div>,
      ProviderIcon: ({ provider }: { provider: { id: string } }) => (
        <svg data-provider-logo={provider.id} />
      ),
    },
  };
});
function focusWithKeyboard(element: HTMLElement) {
  fireEvent.keyDown(document.body, { key: "Tab" });
  element.focus();
  fireEvent.focus(element);
}
function queryWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  };
}
function stubServices(services: Readonly<Record<string, object>>) {
  const scope = {
    service: ({ id }: { id: string }) => services[id],
  };
  vi.stubGlobal("__bbPluginRuntime", { useAppContext: () => scope });
}
function renderLibrary(skillId?: string) {
  const empty = { status: "ready", data: [] };
  const store = { subscribe: () => () => {}, getSnapshot: () => empty };
  stubServices({
    composer: {},
    navigate,
    skills: sdk.skills,
    system: { observe: () => store },
    hosts: { observe: () => store },
    providers: { observe: () => store },
  });
  return renderDom(<SkillsLibrary skillId={skillId} />, {
    wrapper: queryWrapper(),
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reacts to primary host changes without opening a different host when the primary is offline", () => {
  const hosts = {
    status: "ready",
    data: [
      { id: "temp", status: "connected", type: "ephemeral" },
      { id: "one", status: "connected" },
      { id: "two", status: "offline" },
    ],
  };
  let config = {
    status: "ready",
    data: { primaryHostId: null as string | null },
  };
  const listeners = new Set<() => void>();
  const ctx = {
    hosts: {
      observe: () => ({ getSnapshot: () => hosts, subscribe: () => () => {} }),
    },
    system: {
      observe: () => ({
        getSnapshot: () => config,
        subscribe(fn: () => void) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
      }),
    },
  };
  stubServices({ ...ctx, navigate });
  function Shown() {
    return <span>{useSkillFile("/SKILL.md").hostId ?? "unavailable"}</span>;
  }
  const view = renderDom(<Shown />);
  expect(view.container.textContent).toBe("one");
  act(() => {
    config = { status: "ready", data: { primaryHostId: "two" } };
    for (const notify of listeners) notify();
  });
  expect(view.container.textContent).toBe("unavailable");
  view.unmount();
  expect(listeners.size).toBe(0);
});
function makeSkill(overrides: Partial<SkillSummary> = {}): SkillSummary {
  return {
    id: `skill_${"a".repeat(64)}`,
    name: "code-review",
    description: "Review the current diff.",
    providers: ["claude-code"],
    scope: "provider-user",
    pluginId: null,
    filePath: "/home/u/.claude/skills/code-review/SKILL.md",
    manageable: true,
    registrySkillId: null,
    ...overrides,
  };
}

function renderLibrarySkillRoute() {
  const fetchMock = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          skills: [],
          pagination: { page: 0, perPage: 24, total: 0, hasMore: false },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
  );
  vi.stubGlobal("fetch", fetchMock);
  renderLibrary("skill_missing");
  return fetchMock;
}

const NO_PROVIDER_ROSTER: ReadonlyMap<string, ProviderInfo> = new Map();
const DEFAULT_PROVIDER_ROSTER: ReadonlyMap<string, ProviderInfo> = new Map(
  [
    makeProviderInfo({ id: "codex", displayName: "Codex" }),
    makeProviderInfo({ id: "claude-code", displayName: "Claude Code" }),
    makeProviderInfo({ id: "acp-grok", displayName: "Grok Build" }),
  ].map((provider) => [provider.id, provider]),
);

function render(props: Partial<Parameters<typeof SkillsOverview>[0]>): string {
  return renderToStaticMarkup(
    <SkillsOverview
      providerRoster={props.providerRoster ?? DEFAULT_PROVIDER_ROSTER}
      skills={props.skills ?? []}
      isLoading={props.isLoading ?? false}
      hasError={props.hasError ?? false}
      onCreateSkill={props.onCreateSkill ?? (() => {})}
      onSelectSkill={props.onSelectSkill ?? (() => {})}
      onRetry={props.onRetry}
    />,
  );
}

describe("SkillsOverview", () => {
  it("labels the Type filter and preserves independent source toggles", async () => {
    renderDom(
      <SkillsOverview
        providerRoster={NO_PROVIDER_ROSTER}
        skills={[
          makeSkill({
            name: "official-skill",
            providers: [],
            scope: "bb-builtin",
            manageable: false,
          }),
          makeSkill({
            name: "automations",
            providers: [],
            scope: "plugin",
            pluginId: "automations",
            manageable: false,
          }),
          makeSkill({
            name: "user-skill",
            providers: [],
            scope: "bb-user",
          }),
        ]}
        isLoading={false}
        hasError={false}
        onCreateSkill={() => {}}
        onSelectSkill={() => {}}
      />,
    );

    expect(screen.getByText("official-skill")).toBeTruthy();
    expect(screen.getByText("user-skill")).toBeTruthy();
    expect(screen.getByText("automations")).toBeTruthy();
    const typeTrigger = screen.getByRole("button", { name: /^Filters/ });
    focusWithKeyboard(typeTrigger);
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Filters: All",
    );
    fireEvent.blur(typeTrigger);
    fireEvent.pointerDown(typeTrigger);
    expect(screen.getByText("Type")).toBeTruthy();
    expect(screen.queryByRole("menuitemcheckbox", { name: "All" })).toBeNull();
    for (const name of ["BB Official", "Included in plugin", "User"]) {
      expect(
        screen
          .getByRole("menuitemcheckbox", { name })
          .getAttribute("aria-checked"),
      ).toBe("false");
    }
    fireEvent.click(
      screen.getByRole("menuitemcheckbox", { name: "Included in plugin" }),
    );

    expect(await screen.findByText("automations")).toBeTruthy();
    expect(
      screen.getByLabelText(
        "automations is included with Automations (bb plugin)",
      ).textContent,
    ).toBe("Included");
    expect(screen.queryByText("official-skill")).toBeNull();
    expect(screen.queryByText("user-skill")).toBeNull();
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "User" }));
    expect(await screen.findByText("user-skill")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "User" }));
    fireEvent.click(
      screen.getByRole("menuitemcheckbox", { name: "Included in plugin" }),
    );
    expect(await screen.findByText("official-skill")).toBeTruthy();
    expect(screen.getByText("automations")).toBeTruthy();
  });

  it("puts every non-builtin, non-plugin scope in the User bucket", async () => {
    renderDom(
      <SkillsOverview
        providerRoster={DEFAULT_PROVIDER_ROSTER}
        skills={[
          makeSkill({
            name: "claude-authored",
            providers: ["claude-code"],
            scope: "provider-user",
          }),
          makeSkill({
            name: "codex-authored",
            providers: ["codex"],
            scope: "provider-project",
          }),
          makeSkill({
            name: "official-skill",
            providers: [],
            scope: "bb-builtin",
            manageable: false,
          }),
        ]}
        isLoading={false}
        hasError={false}
        onCreateSkill={() => {}}
        onSelectSkill={() => {}}
      />,
    );

    const trigger = screen.getByRole("button", { name: /^Filters/ });
    fireEvent.pointerDown(trigger);
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "User" }));

    expect(await screen.findByText("claude-authored")).toBeTruthy();
    expect(screen.getByText("codex-authored")).toBeTruthy();
    expect(screen.queryByText("official-skill")).toBeNull();

    fireEvent.click(
      screen.getByRole("menuitemcheckbox", { name: "Claude Code" }),
    );
    expect(await screen.findByText("claude-authored")).toBeTruthy();
    expect(screen.queryByText("codex-authored")).toBeNull();
    expect(screen.queryByText("official-skill")).toBeNull();

    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "User" }));
    expect(await screen.findByText("claude-authored")).toBeTruthy();
    expect(screen.queryByText("codex-authored")).toBeNull();
  });

  it("files a skill several providers read under Shared and under each of those providers", async () => {
    renderDom(
      <SkillsOverview
        providerRoster={DEFAULT_PROVIDER_ROSTER}
        skills={[
          makeSkill({
            name: "shared-skill",
            providers: ["claude-code", "codex"],
            scope: "provider-user",
            filePath: "/home/u/.agents/skills/shared-skill/SKILL.md",
          }),
          makeSkill({
            id: `skill_${"b".repeat(64)}`,
            name: "bb-skill",
            providers: [],
            scope: "bb-user",
          }),
          makeSkill({
            id: `skill_${"c".repeat(64)}`,
            name: "grok-skill",
            providers: ["acp-grok"],
          }),
        ]}
        isLoading={false}
        hasError={false}
        onCreateSkill={() => {}}
        onSelectSkill={() => {}}
      />,
    );

    fireEvent.pointerDown(screen.getByRole("button", { name: /^Filters/ }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Shared" }));
    expect(await screen.findByText("shared-skill")).toBeTruthy();
    expect(screen.queryByText("bb-skill")).toBeNull();
    expect(screen.queryByText("grok-skill")).toBeNull();

    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Shared" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Codex" }));
    expect(await screen.findByText("shared-skill")).toBeTruthy();
    expect(screen.queryByText("bb-skill")).toBeNull();
    expect(screen.queryByText("grok-skill")).toBeNull();
  });

  it("preserves a user-selected provider filter across library refreshes", async () => {
    const initialSkills = [
      makeSkill({
        id: `skill_${"b".repeat(64)}`,
        name: "bb-skill",
        providers: [],
        scope: "bb-user",
      }),
      makeSkill({ name: "claude-skill", providers: ["claude-code"] }),
    ];
    const view = renderDom(
      <SkillsOverview
        providerRoster={DEFAULT_PROVIDER_ROSTER}
        skills={initialSkills}
        isLoading={false}
        hasError={false}
        onCreateSkill={() => {}}
        onSelectSkill={() => {}}
      />,
    );

    fireEvent.pointerDown(screen.getByRole("button", { name: /^Filters/ }));
    fireEvent.click(
      screen.getByRole("menuitemcheckbox", { name: "Claude Code" }),
    );
    fireEvent.keyDown(document, { key: "Escape" });

    await waitFor(() => {
      expect(screen.getByText("claude-skill")).toBeTruthy();
      expect(screen.queryByText("bb-skill")).toBeNull();
      expect(
        screen.getByRole("button", { name: /Provider: Claude Code/ }),
      ).toBeTruthy();
    });

    view.rerender(
      <SkillsOverview
        providerRoster={NO_PROVIDER_ROSTER}
        skills={[
          ...initialSkills,
          makeSkill({
            id: `skill_${"c".repeat(64)}`,
            name: "new-bb-skill",
            providers: [],
            scope: "bb-user",
          }),
        ]}
        isLoading={false}
        hasError={false}
        onCreateSkill={() => {}}
        onSelectSkill={() => {}}
      />,
    );

    expect(screen.getByText("claude-skill")).toBeTruthy();
    expect(screen.queryByText("new-bb-skill")).toBeNull();
  });
});

describe("SkillsLibrary library detail routing", () => {
  it("shows a retryable detail error when the skill library fails to load", async () => {
    vi.spyOn(sdk.skills, "list").mockRejectedValue(
      new Error("skills unavailable"),
    );

    renderLibrarySkillRoute();

    expect(await screen.findByText("Couldn't load skill.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText("New bb skill")).toBeNull();
  });

  it("shows not found on an unknown library skill detail route", async () => {
    vi.spyOn(sdk.skills, "list").mockResolvedValue({ skills: [] });

    const fetchMock = renderLibrarySkillRoute();

    const notFound = await screen.findByText("Skill not found.");
    expect(notFound.closest("[data-resource-detail-state]")).not.toBeNull();
    expect(screen.queryByText("New bb skill")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
