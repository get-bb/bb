// @vitest-environment jsdom

import { type ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render as renderDom,
  screen,
  waitFor,
} from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
} from "@tanstack/react-query";
import type { ProviderInfo } from "@bb/domain";
import type { SkillSummary } from "@bb/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { makeProviderInfo } from "@bb/test-helpers/domain-fixtures";
import { createBrowserBbSdk } from "@bb/sdk/browser";
import { parseSkillsPage } from "./routes";
import {
  buildRegistrySkillReferencePrompt,
  type RegistrySkill,
} from "./skills-registry";
import { SkillsOverview } from "./SkillsCollection";
import { SkillsLibrary } from "./SkillsLibrary";
const sdk = createBrowserBbSdk({
  baseUrl: "http://localhost",
  fetch: (...args) => fetch(...args),
});
const navigate = { toCompose: vi.fn(), toPluginPanel: vi.fn() };
vi.mock("@get-bb/plugin-sdk/app", () => ({
  useSdk: () => sdk,
  useBbNavigate: () => navigate,
  experimental_useProviders: () => ({ providers: [] }),
  experimental_ProviderIcon: ({ provider }: { provider: { id: string } }) => (
    <svg data-provider-logo={provider.id} />
  ),
  Markdown: ({ content }: { content: string }) => <div>{content}</div>,
  experimental_useCanOpenFileExternally: () => false,
}));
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
function renderLibrary(subPath: string) {
  return renderDom(<SkillsLibrary page={parseSkillsPage(subPath)} />, {
    wrapper: queryWrapper(),
  });
}

afterEach(() => {
  focusManager.setFocused(undefined);
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

function makeRegistrySkill(
  overrides: Partial<RegistrySkill> = {},
): RegistrySkill {
  return {
    id: "owner/repo/useful-skill",
    source: "owner/repo",
    skillId: "useful-skill",
    name: "Useful skill",
    installs: 100,
    stars: 20,
    installUrl: null,
    url: "https://skills.sh/owner/repo/useful-skill",
    topic: "Development",
    summary: "A useful skill.",
    ...overrides,
  };
}

function requestPath(input: RequestInfo | URL): string {
  const url = new URL(String(input), window.location.origin);
  return `${url.pathname}${url.search}`;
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
  renderLibrary("skill/skill_missing");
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

function stubRegistryFetch(
  registrySkill: RegistrySkill,
  options: {
    detail?: boolean;
    list?: boolean;
    entry?: RegistrySkill;
    entryFails?: boolean;
    ranking?: "trending" | "all-time";
  } = {},
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = requestPath(input);
    if (url.startsWith("/api/v1/skills-registry?")) {
      return new Response(
        JSON.stringify({
          skills: options.list ? [registrySkill] : [],
          pagination: {
            page: 0,
            perPage: 24,
            total: options.list ? 1 : 0,
            hasMore: false,
          },
          ranking: options.ranking ?? "trending",
        }),
        { status: 200 },
      );
    }
    if (url.startsWith("/api/v1/skills-registry/entry?")) {
      if (options.entryFails) return new Response(null, { status: 404 });
      return new Response(JSON.stringify(options.entry ?? registrySkill), {
        status: 200,
      });
    }
    if (url === "/api/v1/skills-registry/entries") {
      return Response.json({
        entries: options.entryFails ? [] : [options.entry ?? registrySkill],
      });
    }
    if (
      url.startsWith("/api/v1/skills-registry/detail?") &&
      options.detail !== false
    ) {
      return new Response(
        JSON.stringify({
          id: registrySkill.id,
          source: registrySkill.source,
          skillId: registrySkill.skillId,
          hash: null,
          files: [{ path: "SKILL.md", contents: "# Useful skill" }],
        }),
        { status: 200 },
      );
    }
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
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

describe("SkillsLibrary shared skill detail", () => {
  function renderSharedSkill(skill: SkillSummary) {
    vi.spyOn(sdk.skills, "list").mockResolvedValue({ skills: [skill] });
    vi.spyOn(sdk.skills, "listFiles").mockResolvedValue({
      files: ["SKILL.md"],
      truncated: false,
    });
    vi.spyOn(sdk.skills, "getContent").mockResolvedValue({
      content: "# Shared",
      revision: "0".repeat(64),
    });
    renderLibrary(`skill/${skill.id}`);
  }

  it("hides the actions menu of a shared skill bb cannot manage, and says why on its badge", async () => {
    renderSharedSkill(
      makeSkill({
        name: "copied-skill",
        providers: ["claude-code", "codex"],
        filePath: "/home/u/.claude/skills/copied-skill/SKILL.md",
        manageable: false,
      }),
    );

    const badge = await screen.findByLabelText(
      "copied-skill is shared by claude-code, codex. This shared skill is read-only in bb; change it in the providers' skills folders.",
    );
    expect(
      screen.queryByRole("button", { name: "copied-skill actions" }),
    ).toBeNull();
    focusWithKeyboard(badge);
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Read by claude-code, codex. This shared skill is read-only in bb; change it in the providers' skills folders.",
    );
  });

  it("keeps Edit and Delete on a shared skill whose providers read one file", async () => {
    renderSharedSkill(
      makeSkill({
        name: "one-file-skill",
        providers: ["claude-code", "codex"],
        filePath: "/home/u/.agents/skills/one-file-skill/SKILL.md",
      }),
    );

    expect(
      await screen.findByLabelText(
        "one-file-skill is shared by claude-code, codex",
      ),
    ).toBeTruthy();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "one-file-skill actions" }),
    );
    expect(screen.getByRole("menuitem", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeTruthy();
  });
});

describe("SkillsLibrary registry detail lifecycle", () => {
  it.each(["", "registry"])(
    "opens %s on Browse before Library and can start a skill from the registry",
    async (path) => {
      const registrySkill = makeRegistrySkill();
      vi.spyOn(sdk.skills, "list").mockResolvedValue({ skills: [] });
      const fetchMock = stubRegistryFetch(registrySkill, { list: true });
      const view = renderLibrary(path);
      let forkButton = await screen.findByRole("button", {
        name: "Fork Useful skill into a new bb skill",
      });
      expect(screen.queryByRole("tab")).toBeNull();
      const registryListRequests = () =>
        fetchMock.mock.calls.filter(([input]) =>
          requestPath(input).startsWith("/api/v1/skills-registry?"),
        );
      expect(registryListRequests()).toHaveLength(1);

      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await waitFor(() => expect(registryListRequests()).toHaveLength(1));

      view.rerender(<SkillsLibrary page={parseSkillsPage("my-skills")} />);
      expect(
        await screen.findByRole("textbox", { name: "Search skills" }),
      ).toBeTruthy();
      view.rerender(<SkillsLibrary page={parseSkillsPage(path)} />);
      forkButton = await screen.findByRole("button", {
        name: "Fork Useful skill into a new bb skill",
      });
      expect(registryListRequests()).toHaveLength(1);

      fireEvent.click(forkButton);

      expect(navigate.toCompose).toHaveBeenCalledWith({
        focusPrompt: true,
        initialPrompt: buildRegistrySkillReferencePrompt(registrySkill),
        experimental_replacePrompt: true,
      });
      expect(
        fetchMock.mock.calls.some(([input]) =>
          requestPath(input).startsWith("/api/v1/skills-registry/install"),
        ),
      ).toBe(false);
    },
  );

  it("shows the lifetime install count, not the trending window the list ranks by", async () => {
    const trendingEntry = makeRegistrySkill({ installs: 42, summary: null });
    vi.spyOn(sdk.skills, "list").mockResolvedValue({ skills: [] });
    stubRegistryFetch(trendingEntry, {
      list: true,
      entry: makeRegistrySkill({ installs: 9_000 }),
    });
    renderLibrary("");

    expect(await screen.findByLabelText("9.0K installs")).toBeTruthy();
    expect(screen.queryByLabelText("42 installs")).toBeNull();
  });

  it("shows no install count rather than the window count when the entry lookup fails", async () => {
    const trendingEntry = makeRegistrySkill({ installs: 42, summary: null });
    vi.spyOn(sdk.skills, "list").mockResolvedValue({ skills: [] });
    stubRegistryFetch(trendingEntry, { list: true, entryFails: true });
    renderLibrary("");

    expect(
      await screen.findByRole("button", {
        name: "View details for Useful skill",
      }),
    ).toBeTruthy();
    expect(screen.queryByLabelText("42 installs")).toBeNull();
    expect(screen.queryByLabelText(/installs$/)).toBeNull();
  });

  it("keeps the enriched star count when the entry supplies the install total", async () => {
    const listed = makeRegistrySkill({
      installs: 42,
      summary: null,
      stars: null,
    });
    vi.spyOn(sdk.skills, "list").mockResolvedValue({ skills: [] });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestPath(input);
      if (url.startsWith("/api/v1/skills-registry?")) {
        return Response.json({
          skills: [listed],
          pagination: { page: 0, perPage: 24, total: 1, hasMore: false },
          ranking: "trending",
        });
      }
      if (url === "/api/v1/skills-registry/entries") {
        return Response.json({
          entries: [makeRegistrySkill({ installs: 9_000 })],
        });
      }
      if (url.startsWith("/api/v1/skills-registry/repository-stars?")) {
        return Response.json({ stars: 654 });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary("");

    expect(await screen.findByLabelText("9.0K installs")).toBeTruthy();
    expect(await screen.findByLabelText("654 stars")).toBeTruthy();
  });

  it("reveals registry cards only after repository stars finish loading", async () => {
    const firstSkill = makeRegistrySkill({
      id: "owner/shared-repo/first-skill",
      source: "owner/shared-repo",
      skillId: "first-skill",
      name: "First skill",
      stars: null,
    });
    const secondSkill = makeRegistrySkill({
      id: "owner/shared-repo/second-skill",
      source: "owner/shared-repo",
      skillId: "second-skill",
      name: "Second skill",
      stars: null,
    });
    let resolveStars: ((response: Response) => void) | undefined;
    const starsResponse = new Promise<Response>((resolve) => {
      resolveStars = resolve;
    });
    vi.spyOn(sdk.skills, "list").mockResolvedValue({ skills: [] });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = requestPath(input);
      if (url.startsWith("/api/v1/skills-registry?")) {
        return Promise.resolve(
          Response.json({
            skills: [firstSkill, secondSkill],
            pagination: {
              page: 0,
              perPage: 24,
              total: 2,
              hasMore: false,
            },
            ranking: "trending",
          }),
        );
      }
      if (
        url ===
        "/api/v1/skills-registry/repository-stars?source=owner%2Fshared-repo"
      ) {
        return starsResponse;
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary("");

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(
          ([input]) =>
            requestPath(input) ===
            "/api/v1/skills-registry/repository-stars?source=owner%2Fshared-repo",
        ),
      ).toHaveLength(1);
    });
    expect(screen.queryByText("First skill")).toBeNull();
    expect(screen.queryByText("Second skill")).toBeNull();
    expect(
      screen.getByRole("status", { name: "Loading First skill" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("status", { name: "Loading Second skill" }),
    ).toBeTruthy();

    resolveStars?.(Response.json({ stars: 27_053 }));

    expect(await screen.findByText("First skill")).toBeTruthy();
    expect(screen.getByText("Second skill")).toBeTruthy();
    expect(await screen.findAllByLabelText("27.1K stars")).toHaveLength(2);
  });

  it("resolves every card's entry through one batch request", async () => {
    const firstSkill = makeRegistrySkill({
      id: "owner/repo/first-skill",
      skillId: "first-skill",
      name: "First skill",
      summary: null,
    });
    const secondSkill = makeRegistrySkill({
      id: "owner/repo/second-skill",
      skillId: "second-skill",
      name: "Second skill",
      summary: null,
    });
    let resolveEntries: ((response: Response) => void) | undefined;
    const entriesResponse = new Promise<Response>((resolve) => {
      resolveEntries = resolve;
    });
    vi.spyOn(sdk.skills, "list").mockResolvedValue({ skills: [] });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = requestPath(input);
      if (url.startsWith("/api/v1/skills-registry?")) {
        return Promise.resolve(
          Response.json({
            skills: [firstSkill, secondSkill],
            pagination: {
              page: 0,
              perPage: 24,
              total: 2,
              hasMore: false,
            },
            ranking: "trending",
          }),
        );
      }
      if (url === "/api/v1/skills-registry/entries") {
        return entriesResponse;
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary("");

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(
          ([input]) => requestPath(input) === "/api/v1/skills-registry/entries",
        ),
      ).toHaveLength(1);
    });
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        requestPath(input).startsWith("/api/v1/skills-registry/entry?"),
      ),
    ).toHaveLength(0);
    expect(screen.queryByText("First skill")).toBeNull();
    expect(
      screen.getByRole("status", { name: "Loading Second skill" }),
    ).toBeTruthy();

    resolveEntries?.(
      Response.json({
        entries: [
          { ...firstSkill, summary: "First description" },
          { ...secondSkill, summary: "Second description" },
        ],
      }),
    );

    expect(await screen.findByText("First skill")).toBeTruthy();
    expect(screen.getByText("First description")).toBeTruthy();
    expect(screen.getByText("Second skill")).toBeTruthy();
    expect(screen.getByText("Second description")).toBeTruthy();
  });
});

describe("RegistrySkillsBrowsePage", () => {
  it("keeps the list's own count on the all-time ranking", async () => {
    const listed = makeRegistrySkill({ installs: 42, summary: null });
    vi.spyOn(sdk.skills, "list").mockResolvedValue({ skills: [] });
    stubRegistryFetch(listed, {
      list: true,
      ranking: "all-time",
      entry: makeRegistrySkill({ installs: 9_000 }),
    });
    renderLibrary("");

    expect(await screen.findByLabelText("42 installs")).toBeTruthy();
    expect(screen.queryByLabelText("9.0K installs")).toBeNull();
  });
});

function stubIntersectionObserver() {
  const observers = new Set<{
    callback: IntersectionObserverCallback;
    targets: Set<Element>;
  }>();
  class StubIntersectionObserver {
    private readonly entry = {
      callback: (() => {}) as IntersectionObserverCallback,
      targets: new Set<Element>(),
    };
    constructor(callback: IntersectionObserverCallback) {
      this.entry.callback = callback;
      observers.add(this.entry);
    }
    observe(target: Element) {
      this.entry.targets.add(target);
    }
    unobserve(target: Element) {
      this.entry.targets.delete(target);
    }
    disconnect() {
      this.entry.targets.clear();
      observers.delete(this.entry);
    }
  }
  vi.stubGlobal("IntersectionObserver", StubIntersectionObserver);
  return () => {
    for (const observer of [...observers]) {
      if (observer.targets.size === 0) continue;
      observer.callback(
        [...observer.targets].map(
          (target) =>
            ({ target, isIntersecting: true }) as IntersectionObserverEntry,
        ),
        {} as IntersectionObserver,
      );
    }
  };
}

describe("SkillsLibrary registry browse paging", () => {
  function renderBrowse() {
    return renderLibrary("");
  }

  it("keeps loaded cards and offers an inline retry when a later page fails", async () => {
    const alpha = makeRegistrySkill({
      id: "owner/repo/alpha",
      skillId: "alpha",
      name: "Alpha",
    });
    vi.spyOn(sdk.skills, "list").mockResolvedValue({ skills: [] });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestPath(input);
      if (url.startsWith("/api/v1/skills-registry?")) {
        const page = new URL(url, window.location.origin).searchParams.get(
          "page",
        );
        if (page === "0") {
          return Response.json({
            skills: [alpha],
            pagination: { page: 0, perPage: 24, total: 48, hasMore: true },
            ranking: "trending",
          });
        }
        return new Response(null, { status: 503 });
      }
      if (url === "/api/v1/skills-registry/entries") {
        return Response.json({ entries: [alpha] });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const fireSentinel = stubIntersectionObserver();
    renderBrowse();

    expect(await screen.findByText("Alpha")).toBeTruthy();
    fireSentinel();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't load more from skills.sh.");
    expect(screen.getByText("Alpha")).toBeTruthy();

    const pageTwoCalls = () =>
      fetchMock.mock.calls.filter(([input]) =>
        requestPath(input).includes("page=1"),
      ).length;
    expect(pageTwoCalls()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(pageTwoCalls()).toBe(2));
    expect(screen.getByText("Alpha")).toBeTruthy();
  });

  it("restarts accumulation instead of mixing rankings when the server falls back", async () => {
    const alpha = makeRegistrySkill({
      id: "owner/repo/alpha",
      skillId: "alpha",
      name: "Alpha",
    });
    const bravo = makeRegistrySkill({
      id: "owner/repo/bravo",
      skillId: "bravo",
      name: "Bravo",
    });
    vi.spyOn(sdk.skills, "list").mockResolvedValue({ skills: [] });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestPath(input);
      if (url.startsWith("/api/v1/skills-registry?")) {
        const page = new URL(url, window.location.origin).searchParams.get(
          "page",
        );
        if (page === "0") {
          return Response.json({
            skills: [alpha],
            pagination: { page: 0, perPage: 24, total: 48, hasMore: true },
            ranking: "trending",
          });
        }
        return Response.json({
          skills: [bravo],
          pagination: { page: 1, perPage: 24, total: 48, hasMore: false },
          ranking: "all-time",
        });
      }
      if (url === "/api/v1/skills-registry/entries") {
        return Response.json({ entries: [alpha, bravo] });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const fireSentinel = stubIntersectionObserver();
    renderBrowse();

    expect(await screen.findByText("Alpha")).toBeTruthy();
    fireSentinel();

    expect(await screen.findByText("Bravo")).toBeTruthy();
    expect(screen.queryByText("Alpha")).toBeNull();
  });
});
