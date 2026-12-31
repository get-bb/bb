// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render as renderDom,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
} from "@tanstack/react-query";
import type { SkillSummary } from "@bb/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarketplacePage } from "./Marketplace";
import {
  buildRegistrySkillReferencePrompt,
  type RegistrySkill,
} from "./skills-registry";
import { skillsService } from "./test-skills";
import { CreateSkillButton } from "../skills/create-skill";
import { SkillDetailView } from "../skills/SkillDetailView";

const composer = { open: vi.fn() };
const skillsView = {
  openRegistrySkill: vi.fn(),
  openSkill: vi.fn(),
  CreateButton: CreateSkillButton,
  DetailView: SkillDetailView,
  useSkillFile: () => ({ hostId: null, canOpen: false, open: vi.fn() }),
};
vi.mock("@get-bb/plugin", async (original) => {
  const actual = await original<typeof import("@get-bb/plugin")>();
  return {
    ...actual,
    Ui: {
      ...actual.Ui,
      Markdown: ({ content }: { content: string }) => <div>{content}</div>,
    },
  };
});

function renderMarketplace(registrySkillId: string | null = null) {
  const empty = { status: "ready", data: [] };
  const store = { subscribe: () => () => {}, getSnapshot: () => empty };
  const services: Record<string, object> = {
    composer,
    navigate: {},
    skills: skillsService,
    "bb--skills/view": skillsView,
    system: { observe: () => store },
    hosts: { observe: () => store },
  };
  const scope = {
    service: ({ id }: { id: string }) => services[id],
    usePart: (_: object, name: keyof typeof skillsView, args: never[]) =>
      (skillsView[name] as (...args: never[]) => unknown)(...args),
  };
  vi.stubGlobal("__bbPluginRuntime", { useAppContext: () => scope });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  return renderDom(<MarketplacePage registrySkillId={registrySkillId} />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

afterEach(() => {
  focusManager.setFocused(undefined);
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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

describe("browsing the registry", () => {
  it("lists the registry once and starts a skill from one of its skills", async () => {
    const registrySkill = makeRegistrySkill();
    vi.spyOn(skillsService, "list").mockResolvedValue({ skills: [] });
    const fetchMock = stubRegistryFetch(registrySkill, { list: true });
    const view = renderMarketplace();
    const fork = () =>
      screen.findByRole("button", {
        name: "Fork Useful skill into a new bb skill",
      });
    await fork();
    const registryListRequests = () =>
      fetchMock.mock.calls.filter(([input]) =>
        requestPath(input).startsWith("/api/v1/skills-registry?"),
      );
    expect(registryListRequests()).toHaveLength(1);

    focusManager.setFocused(false);
    focusManager.setFocused(true);
    view.rerender(<MarketplacePage registrySkillId={registrySkill.id} />);
    expect(await screen.findByText("# Useful skill")).toBeTruthy();
    view.rerender(<MarketplacePage registrySkillId={null} />);
    fireEvent.click(await fork());

    expect(registryListRequests()).toHaveLength(1);
    expect(composer.open).toHaveBeenCalledWith({
      focusPrompt: true,
      initialPrompt: buildRegistrySkillReferencePrompt(registrySkill),
      replacePrompt: true,
    });
    expect(
      fetchMock.mock.calls.some(([input]) =>
        requestPath(input).startsWith("/api/v1/skills-registry/install"),
      ),
    ).toBe(false);
  });

  it("opens an installed skill in My skills and any other one here", async () => {
    const registrySkill = makeRegistrySkill();
    const installed: SkillSummary = {
      id: "skill_installed",
      name: "useful-skill",
      description: "A useful skill.",
      providers: [],
      scope: "bb-user",
      pluginId: null,
      filePath: "/home/u/.bb/skills/useful-skill/SKILL.md",
      manageable: true,
      registrySkillId: registrySkill.id,
    };
    const list = vi
      .spyOn(skillsService, "list")
      .mockResolvedValue({ skills: [] });
    stubRegistryFetch(registrySkill, { list: true });
    const details = { name: "View details for Useful skill" };
    renderMarketplace();
    fireEvent.click(await screen.findByRole("button", details));
    expect(skillsView.openRegistrySkill).toHaveBeenCalledWith(registrySkill.id);
    cleanup();

    list.mockResolvedValue({ skills: [installed] });
    renderMarketplace();
    fireEvent.click(await screen.findByRole("button", details));
    expect(skillsView.openSkill).toHaveBeenCalledWith("skill_installed");
  });

  it("shows the lifetime install count, not the trending window the list ranks by", async () => {
    const trendingEntry = makeRegistrySkill({ installs: 42, summary: null });
    vi.spyOn(skillsService, "list").mockResolvedValue({ skills: [] });
    stubRegistryFetch(trendingEntry, {
      list: true,
      entry: makeRegistrySkill({ installs: 9_000 }),
    });
    renderMarketplace();

    expect(await screen.findByLabelText("9.0K installs")).toBeTruthy();
    expect(screen.queryByLabelText("42 installs")).toBeNull();
  });

  it("shows no install count rather than the window count when the entry lookup fails", async () => {
    const trendingEntry = makeRegistrySkill({ installs: 42, summary: null });
    vi.spyOn(skillsService, "list").mockResolvedValue({ skills: [] });
    stubRegistryFetch(trendingEntry, { list: true, entryFails: true });
    renderMarketplace();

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
    vi.spyOn(skillsService, "list").mockResolvedValue({ skills: [] });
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
    renderMarketplace();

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
    vi.spyOn(skillsService, "list").mockResolvedValue({ skills: [] });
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
    renderMarketplace();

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
    vi.spyOn(skillsService, "list").mockResolvedValue({ skills: [] });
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
    renderMarketplace();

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

describe("all-time ranking", () => {
  it("keeps the list's own count on the all-time ranking", async () => {
    const listed = makeRegistrySkill({ installs: 42, summary: null });
    vi.spyOn(skillsService, "list").mockResolvedValue({ skills: [] });
    stubRegistryFetch(listed, {
      list: true,
      ranking: "all-time",
      entry: makeRegistrySkill({ installs: 9_000 }),
    });
    renderMarketplace();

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

describe("paging through the registry", () => {
  it("keeps loaded cards and offers an inline retry when a later page fails", async () => {
    const alpha = makeRegistrySkill({
      id: "owner/repo/alpha",
      skillId: "alpha",
      name: "Alpha",
    });
    vi.spyOn(skillsService, "list").mockResolvedValue({ skills: [] });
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
    renderMarketplace();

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
    vi.spyOn(skillsService, "list").mockResolvedValue({ skills: [] });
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
    renderMarketplace();

    expect(await screen.findByText("Alpha")).toBeTruthy();
    fireSentinel();

    expect(await screen.findByText("Bravo")).toBeTruthy();
    expect(screen.queryByText("Alpha")).toBeNull();
  });
});
