import { useCallback, useEffect, useMemo, useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { useDebounceValue } from "usehooks-ts";
import type { ThreadListEntry } from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
import { EmptyStatePanel } from "@bb/shared-ui/empty-state";
import { Icon, type IconName } from "@bb/shared-ui/icon";
import { Input } from "@bb/shared-ui/input";
import { Pill } from "@bb/shared-ui/pill";
import { ThreadUnarchiveButton } from "@bb/shared-ui/thread-unarchive-button";
import { ProjectSelector } from "@bb/shared-ui/project-selector";
import { formatRelativeTime } from "@bb/shared-ui/lib/relative-time";
import type { ThreadSearchResponse } from "@bb/server-contract";
import {
  Navigate,
  Projects,
  threadDisplayTitle,
  Threads,
} from "@get-bb/plugin";
import { useObserve, useService } from "@get-bb/plugin/app";
import {
  ThreadTitleText,
  UrlLink,
  useThreadTitleDisplayText,
} from "@get-bb/plugin/ui";
import { readAgainOn, withQueries } from "../shared/queries";

type KindFilter = "all" | "root" | "child";
type ArchivedPages = InfiniteData<ThreadListEntry[], number>;

const ALL_PROJECTS = "all";
const PAGE_SIZE = 50;
const SEARCH_LIMIT = 50;
const SEARCH_DELAY_MS = 150;
const SEARCH_MIN_CHARACTERS = 2;
const LIST_KEY = ["archived", "list"];
const SEARCH_KEY = ["archived", "search"];
const THREAD_CHANGES = [
  "thread-deleted",
  "archived-changed",
  "parent-changed",
] as const;

const KIND_OPTIONS: ReadonlyArray<{
  label: string;
  value: KindFilter;
}> = [
  { label: "All threads", value: "all" },
  { label: "Threads", value: "root" },
  { label: "Child threads", value: "child" },
];

interface ArchiveFilterMenuProps<T extends string> {
  icon: IconName;
  label: string;
  options: ReadonlyArray<{ label: string; value: T }>;
  onChange: (value: T) => void;
  value: T;
}

function ArchiveFilterMenu<T extends string>({
  icon,
  label,
  onChange,
  options,
  value,
}: ArchiveFilterMenuProps<T>) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="h-8 min-w-36 justify-between gap-2 px-3 text-xs font-normal"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Icon name={icon} className="size-3.5 shrink-0" />
            <span className="truncate">{label}</span>
          </span>
          <Icon name="ChevronDown" className="size-3.5 shrink-0" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        {options.map((option) => (
          <DropdownMenuItem
            key={option.value}
            onSelect={() => onChange(option.value)}
          >
            <span className="min-w-0 flex-1 truncate">{option.label}</span>
            {option.value === value ? (
              <Icon name="Check" className="size-3.5" />
            ) : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const isSearchable = (query: string) =>
  query.replace(/\s/gu, "").length >= SEARCH_MIN_CHARACTERS;

function useArchivedThreads({
  enabled,
  kind,
  projectId,
}: {
  enabled: boolean;
  kind: KindFilter;
  projectId: string;
}) {
  const threads = useService(Threads);
  return useInfiniteQuery({
    queryKey: [...LIST_KEY, projectId, kind],
    queryFn: ({ pageParam, signal }) =>
      threads.list({
        ...(projectId === ALL_PROJECTS ? {} : { projectId }),
        ...(kind === "all" ? {} : { hasParent: kind === "child" }),
        archived: true,
        limit: PAGE_SIZE,
        offset: pageParam,
        signal,
      }),
    initialPageParam: 0,
    getNextPageParam: (last, all) =>
      last.length < PAGE_SIZE
        ? undefined
        : all.reduce((sum, page) => sum + page.length, 0),
    enabled,
    staleTime: 10_000,
    meta: readAgainOn(...THREAD_CHANGES),
  });
}

function useThreadSearch(search: string) {
  const threads = useService(Threads);
  const query = search.trim();
  const [delayed] = useDebounceValue(search, SEARCH_DELAY_MS);
  const settled = delayed.trim();
  const active = isSearchable(query);
  const { data, isLoading } = useQuery({
    queryKey: [...SEARCH_KEY, settled],
    queryFn: ({ signal }) =>
      threads.search(settled, { limitPerGroup: String(SEARCH_LIMIT), signal }),
    enabled: active && isSearchable(settled),
    staleTime: 10_000,
    meta: readAgainOn(...THREAD_CHANGES),
  });
  return {
    results: data?.archived.results,
    isWaiting:
      (active && query !== settled) || (isLoading && data === undefined),
  };
}

function useUnarchive() {
  const threads = useService(Threads);
  const queryClient = useQueryClient();
  const mark = (id: string, archivedAt: number | null) => {
    const marked = (thread: ThreadListEntry) =>
      thread.id === id ? { ...thread, archivedAt } : thread;
    queryClient.setQueriesData<ArchivedPages>({ queryKey: LIST_KEY }, (data) =>
      data === undefined
        ? undefined
        : { ...data, pages: data.pages.map((page) => page.map(marked)) },
    );
    queryClient.setQueriesData<ThreadSearchResponse>(
      { queryKey: SEARCH_KEY },
      (data) =>
        data === undefined
          ? undefined
          : {
              ...data,
              archived: {
                ...data.archived,
                results: data.archived.results.map((result) => ({
                  ...result,
                  thread: marked(result.thread),
                })),
              },
            },
    );
  };
  return useMutation({
    meta: { errorMessage: "Failed to unarchive thread." },
    mutationFn: ({ id }: ThreadListEntry) => threads.unarchive(id),
    onMutate: async ({ id }) => {
      await queryClient.cancelQueries({ queryKey: ["archived"] });
      mark(id, null);
    },
    onError: (_error, { id, archivedAt }) => mark(id, archivedAt),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["archived"] });
    },
  });
}

function TitleText({
  onText,
  title,
}: {
  onText: (title: string, text: string) => void;
  title: string;
}) {
  const text = useThreadTitleDisplayText(title);
  useEffect(() => onText(title, text), [onText, text, title]);
  return null;
}

function ArchivedThreads() {
  const navigate = useService(Navigate);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<KindFilter>("all");
  const [projectId, setProjectId] = useState(ALL_PROJECTS);
  const [titleTexts, setTitleTexts] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  const rememberTitleText = useCallback(
    (title: string, text: string) =>
      setTitleTexts((texts) =>
        texts.get(title) === text ? texts : new Map(texts).set(title, text),
      ),
    [],
  );
  const observedProjects = useObserve(useService(Projects).observe());
  const searchIsActive = isSearchable(search);
  const archivedThreadsQuery = useArchivedThreads({
    enabled: !searchIsActive,
    kind,
    projectId,
  });
  const threadSearch = useThreadSearch(search);
  const unarchiveThread = useUnarchive();

  const projects = useMemo(
    () => observedProjects.data ?? [],
    [observedProjects.data],
  );
  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );

  const shownThreads = useMemo(() => {
    const threads = searchIsActive
      ? (threadSearch.results?.map((result) => result.thread) ?? [])
      : (archivedThreadsQuery.data?.pages ?? []).flat();
    return threads.filter(
      (thread) =>
        thread.archivedAt !== null &&
        (projectId === ALL_PROJECTS || thread.projectId === projectId) &&
        (kind === "all" ||
          (thread.parentThreadId !== null) === (kind === "child")),
    );
  }, [
    archivedThreadsQuery.data,
    kind,
    projectId,
    searchIsActive,
    threadSearch.results,
  ]);
  const titleSearch = searchIsActive ? "" : search.trim().toLocaleLowerCase();
  const archivedThreads = useMemo(
    () =>
      titleSearch === ""
        ? shownThreads
        : shownThreads.filter((thread) => {
            const title = threadDisplayTitle(thread);
            return [title, titleTexts.get(title) ?? ""].some((text) =>
              text.toLocaleLowerCase().includes(titleSearch),
            );
          }),
    [shownThreads, titleSearch, titleTexts],
  );

  const groupedThreads = useMemo(() => {
    const groups = new Map<string, ThreadListEntry[]>();
    for (const thread of archivedThreads) {
      const group = groups.get(thread.projectId);
      if (group) group.push(thread);
      else groups.set(thread.projectId, [thread]);
    }
    return [...groups.entries()];
  }, [archivedThreads]);

  const selectedKindLabel =
    KIND_OPTIONS.find((option) => option.value === kind)?.label ??
    "All threads";
  const isInitialLoading = searchIsActive
    ? threadSearch.isWaiting
    : archivedThreadsQuery.isPending;

  return (
    <section className="space-y-5">
      {titleSearch === ""
        ? null
        : shownThreads.map((thread) => (
            <TitleText
              key={thread.id}
              title={threadDisplayTitle(thread)}
              onText={rememberTitleText}
            />
          ))}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <Icon
            name="Search"
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle-foreground"
          />
          <Input
            aria-label="Search archived threads"
            className="h-8 pl-8 text-xs"
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search archived threads…"
            value={search}
          />
        </div>
        <ArchiveFilterMenu
          icon="SlidersHorizontal"
          label={selectedKindLabel}
          onChange={setKind}
          options={KIND_OPTIONS}
          value={kind}
        />
        <ProjectSelector
          projects={projects}
          value={projectId}
          onChange={(value) => setProjectId(value ?? ALL_PROJECTS)}
          allProjectsValue={ALL_PROJECTS}
          variant="outline"
          modal={false}
          className="min-w-36 justify-between gap-2 px-3 font-normal"
        />
      </div>

      {isInitialLoading ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          Loading archived threads…
        </p>
      ) : archivedThreads.length === 0 ? (
        <EmptyStatePanel className="py-8">
          {search.trim().length > 0
            ? "No archived threads match your search."
            : "No archived threads match these filters."}
        </EmptyStatePanel>
      ) : (
        <div className="space-y-6">
          {groupedThreads.map(([groupProjectId, threads]) => (
            <section key={groupProjectId} className="space-y-2">
              <div className="flex items-center gap-2 px-0.5 text-xs font-medium text-muted-foreground">
                <Icon name="Folder" className="size-3.5" />
                <h3 className="min-w-0 flex-1 truncate">
                  {projectNames.get(groupProjectId) ?? "Unknown project"}
                </h3>
                <span>
                  {threads.length} {threads.length === 1 ? "thread" : "threads"}
                </span>
              </div>
              <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                {threads.map((thread) => (
                  <div
                    key={thread.id}
                    className="flex min-h-14 items-center gap-3 px-4 py-2.5"
                  >
                    <UrlLink
                      className="min-w-0 flex-1"
                      href={navigate.threadHref(thread.id)}
                    >
                      <span className="flex min-w-0 items-center gap-2 text-sm">
                        <ThreadTitleText title={threadDisplayTitle(thread)} />
                        {thread.parentThreadId !== null ? (
                          <Pill variant="outline" className="shrink-0">
                            <span className="inline-flex items-center gap-1 align-middle">
                              <Icon
                                name="ChildThread"
                                className="size-3"
                                aria-hidden
                              />
                              child thread
                            </span>
                          </Pill>
                        ) : null}
                      </span>
                      {thread.archivedAt !== null ? (
                        <span className="mt-0.5 block text-xs text-subtle-foreground">
                          Archived{" "}
                          {formatRelativeTime({
                            timestamp: thread.archivedAt,
                            now: Date.now(),
                          })}
                        </span>
                      ) : null}
                    </UrlLink>
                    <ThreadUnarchiveButton
                      variant="secondary"
                      isPending={
                        unarchiveThread.isPending &&
                        unarchiveThread.variables?.id === thread.id
                      }
                      onUnarchive={() => unarchiveThread.mutate(thread)}
                    />
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {!searchIsActive && archivedThreadsQuery.hasNextPage ? (
        <Button
          type="button"
          variant="ghost"
          className="h-9 w-full text-sm font-normal text-muted-foreground"
          disabled={archivedThreadsQuery.isFetchingNextPage}
          onClick={() => void archivedThreadsQuery.fetchNextPage()}
        >
          {archivedThreadsQuery.isFetchingNextPage ? "Loading…" : "Load more"}
        </Button>
      ) : null}
    </section>
  );
}

export default withQueries(ArchivedThreads);
