/**
 * Do Code's own: what the new thread page shows under the composer on a computer: the person's
 * pull requests across GitHub (`github.pullRequests`) and this month in numbers. A phone shows
 * none of it. A pull request opens on GitHub.
 *
 * The page is for the composer, so all of this is quiet: the month is one muted line, and so
 * is the way to connect GitHub while it is not connected. Only a list of pull requests, when
 * there is one, is a panel.
 */
import { Tab, TabList } from "@astryxdesign/core/TabList";
import { Link } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type UIEvent,
} from "react";

import { CalendarIcon, GitPullRequestIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";

import { PULL_REQUEST_STATE_PRESENTATION } from "../pullRequest/pullRequestIcons";
import { servesDoor } from "~/served";
import { api, type ApiQueryState, useApiQuery } from "./api";
import {
  groupByDay,
  inTab,
  monthOfMessages,
  type MyPullRequest,
  type MyPullRequests,
  PULL_REQUEST_TABS,
  type PullRequestTab,
  shortAge,
  startOfMonth,
  type UserActivity,
} from "./newThreadOverview.logic";

/**
 * The list of pull requests is a panel under the composer: a hairline and no fill or shadow, as
 * tall as what is in it, so the composer (the one raised card on the page) stays what the page
 * is for.
 */
const PANEL_CLASS =
  "flex min-w-0 flex-1 flex-col rounded-xl border border-border";
const PANEL_HEADER_CLASS =
  "flex h-5 items-center gap-2 font-medium text-muted-foreground text-xs";
/** A quiet line under the composer: 12px, muted, after a 14px icon. */
const LINE_CLASS =
  "flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs leading-5";
const LINE_ICON_CLASS = "size-3.5 shrink-0 text-faint";

/** How near the end of the list a scroll asks for the next page, in pixels. */
const LOAD_MORE_PX = 120;

/** do-code: drawn where its two reads are served (neither is in bb box yet). */
export function NewThreadOverview(props: { readonly className?: string }) {
  if (
    !servesDoor("GET", "/github/pull-requests") ||
    !servesDoor("GET", "/users/me/activity")
  )
    return null;
  return <Overview {...props} />;
}

function Overview({ className }: { readonly className?: string }) {
  // One clock for the page while it is open: ages and months are counted from here.
  const [now] = useState(() => Date.now());
  const monthStart = useMemo(() => startOfMonth(now), [now]);
  const pulls = useApiQuery<MyPullRequests>(
    "new-thread:pull-requests",
    (signal) =>
      api.get<MyPullRequests>("/github/pull-requests", {
        query: { mergedSince: monthStart },
        signal,
      }),
  );
  const activity = useApiQuery<UserActivity>("new-thread:activity", (signal) =>
    api.get<UserActivity>("/users/me/activity", {
      query: { since: startOfMonth(now, 1) },
      signal,
    }),
  );

  const month = (
    <MonthLine
      messages={
        activity.data === undefined ? null : monthOfMessages(activity.data, now)
      }
      merged={pulls.data?.mergedSinceCount ?? null}
      connected={pulls.data?.connected === true}
    />
  );
  // With GitHub connected, the list of pull requests and the month's line under it. Without
  // it, two lines on one row, starting where the composer's own controls do: no boxes.
  if (pulls.data?.connected === true) {
    return (
      <div
        data-new-thread-overview
        className={cn("grid items-start gap-2.5", className)}
      >
        <PullRequestsCard state={pulls} now={now} />
        <div className="flex px-4.5">{month}</div>
      </div>
    );
  }
  return (
    <div data-new-thread-overview className={cn("grid items-start", className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-1 px-4.5">
        {pulls.data === undefined ? null : (
          <p className={LINE_CLASS}>
            <GitPullRequestIcon className={LINE_ICON_CLASS} />
            <span className="min-w-0 truncate">
              <Link
                to="/settings/github"
                className="text-foreground/80 underline decoration-(--color-border-emphasized) underline-offset-2 hover:text-foreground hover:decoration-current"
              >
                Connect GitHub
              </Link>{" "}
              to see your pull requests here
            </span>
          </p>
        )}
        {month}
      </div>
    </div>
  );
}

function PullRequestsCard({
  state,
  now,
}: {
  readonly state: ApiQueryState<MyPullRequests>;
  readonly now: number;
}) {
  const [tab, setTab] = useState<PullRequestTab>("all");
  // Pages after the first, read as the list is scrolled near its end.
  const [more, setMore] = useState<{
    items: MyPullRequest[];
    nextPage: number | null;
  } | null>(null);
  const loading = useRef(false);
  const first = state.data;
  useEffect(() => setMore(null), [first]);

  const items = useMemo(() => {
    const all = [...(first?.items ?? []), ...(more?.items ?? [])];
    const seen = new Set<string>();
    return all.filter((pull) => {
      const key = `${pull.owner}/${pull.repo}#${pull.number}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [first, more]);
  const nextPage = more === null ? (first?.nextPage ?? null) : more.nextPage;

  const loadMore = useCallback(() => {
    if (loading.current || nextPage === null) return;
    loading.current = true;
    // A failed page leaves the list as it is; scrolling asks again.
    void api
      .get<MyPullRequests>("/github/pull-requests", {
        query: { page: nextPage },
      })
      .then((page) =>
        setMore((previous) => ({
          items: [...(previous?.items ?? []), ...page.items],
          nextPage: page.nextPage,
        })),
      )
      .catch(() => undefined)
      .finally(() => {
        loading.current = false;
      });
  }, [nextPage]);

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const list = event.currentTarget;
    if (list.scrollHeight - list.scrollTop - list.clientHeight < LOAD_MORE_PX)
      loadMore();
  };

  const shown = items.filter((pull) => inTab(tab, pull));
  const counts = Object.fromEntries(
    PULL_REQUEST_TABS.map(({ id }) => [
      id,
      items.filter((pull) => inTab(id, pull)).length,
    ]),
  ) as Record<PullRequestTab, number>;

  return (
    <section className="flex min-w-0" aria-label="Pull requests">
      <div className={cn(PANEL_CLASS, "pt-3")}>
        <header className={cn(PANEL_HEADER_CLASS, "px-4")}>
          <GitPullRequestIcon className="size-3.5" />
          <span>Pull requests</span>
          {first?.connected ? (
            <div className="ml-auto">
              <TabList
                role="tablist"
                size="sm"
                value={tab}
                onChange={(value) => setTab(value as PullRequestTab)}
              >
                {PULL_REQUEST_TABS.map(({ id, label }) => (
                  <Tab
                    key={id}
                    value={id}
                    label={label}
                    endContent={
                      <span className="tabular-nums text-muted-foreground">
                        {nextPage !== null && id !== "open"
                          ? `${counts[id]}+`
                          : counts[id]}
                      </span>
                    }
                  />
                ))}
              </TabList>
            </div>
          ) : null}
        </header>
        {first === undefined ? (
          <p className="px-4 py-10 text-center text-muted-foreground text-xs">
            {state.error === null
              ? "Loading pull requests…"
              : state.error.message}
          </p>
        ) : (
          <div
            onScroll={onScroll}
            className="mt-3 h-60 overflow-y-auto px-2 pb-6 [mask-image:linear-gradient(#000_calc(100%-1.75rem),transparent)] [scrollbar-width:none]"
          >
            {shown.length === 0 ? (
              <p className="py-10 text-center text-muted-foreground text-xs">
                Nothing here.
              </p>
            ) : (
              groupByDay(shown, now).map((group) => (
                <div key={group.label} className="not-first:mt-3">
                  <div className="px-2 pb-1 font-medium text-[10.5px] text-muted-foreground uppercase tracking-wider">
                    {group.label}
                  </div>
                  {group.pulls.map((pull) => (
                    <PullRequestRow
                      key={`${pull.owner}/${pull.repo}#${pull.number}`}
                      pull={pull}
                      now={now}
                    />
                  ))}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export function PullRequestRow({
  pull,
  now,
}: {
  readonly pull: MyPullRequest;
  readonly now: number;
}) {
  const look = PULL_REQUEST_STATE_PRESENTATION[pull.state];
  return (
    <a
      href={pull.url}
      target="_blank"
      rel="noreferrer"
      className="flex min-w-0 items-start gap-2.5 rounded-lg px-2 py-1.5 hover:bg-(--color-overlay-hover)"
    >
      <look.Icon
        className={cn("mt-0.5 size-3.5 shrink-0", look.toneClassName)}
        aria-label={look.label}
      />
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-[13px] leading-[18px]",
            pull.state === "closed"
              ? "text-muted-foreground"
              : "text-foreground",
          )}
        >
          {pull.title}
        </span>
        <span className="flex gap-3 text-[11px] text-muted-foreground leading-4">
          <span className="truncate text-foreground/70">
            {pull.repo} #{pull.number}
          </span>
          <span className="shrink-0">
            {pull.state === "draft" || pull.state === "closed"
              ? `${look.label}, `
              : ""}
            {shortAge(pull.updatedAt, now)}
          </span>
        </span>
      </span>
    </a>
  );
}

/**
 * This month in one line: "9 messages this month", how that compares with the last, and the
 * pull requests merged where GitHub is connected. With nothing to say (no GitHub and no
 * message yet) it is not drawn.
 */
export function MonthLine({
  messages,
  merged,
  connected,
}: {
  readonly messages: {
    readonly count: number;
    readonly change: number | null;
  } | null;
  readonly merged: number | null;
  readonly connected: boolean;
}) {
  const count = messages?.count ?? 0;
  if (!connected && count === 0) return null;
  const change = messages?.change ?? null;
  return (
    <section aria-label="This month" className={LINE_CLASS}>
      <CalendarIcon className={LINE_ICON_CLASS} />
      <dl className="flex min-w-0 items-baseline gap-1.5 tabular-nums">
        <div className="flex items-baseline gap-1">
          <dd>{messages === null ? "–" : count.toLocaleString()}</dd>
          <dt>{count === 1 ? "message" : "messages"} this month</dt>
        </div>
        {change !== null ? (
          <dd
            className={
              change >= 0
                ? "text-emerald-600 dark:text-emerald-300/90"
                : "text-red-600 dark:text-red-300/90"
            }
          >
            {change >= 0 ? "+" : ""}
            {change}%
          </dd>
        ) : null}
        {connected ? (
          <div className="ml-1.5 flex items-baseline gap-1">
            <dd>{merged === null ? "–" : merged.toLocaleString()}</dd>
            <dt>PRs merged</dt>
          </div>
        ) : null}
      </dl>
    </section>
  );
}
