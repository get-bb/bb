import {
  CommandPalette,
  CommandPaletteInput,
} from "@astryxdesign/core/CommandPalette";
import { Kbd } from "@astryxdesign/core/Kbd";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import type {
  SearchableItem,
  SearchSource,
} from "@astryxdesign/core/Typeahead";
import type { WorkspaceItem } from "@bb-box/app-kit";
import {
  AppCard,
  ThreadStatusGlyph,
  threadIndicatorLabels,
  type ThreadIndicator,
  CardGrid,
  View,
  ViewHeader,
  Column,
  Card,
  Row,
  Section,
} from "@bb-box/ui";
import { useEffect, useMemo, useState } from "react";
import { api, CallFailed, type AppInfo, type Me } from "./api.ts";
import { appAddress } from "./AppFrame.tsx";
import { AppGlyph } from "./Rail.tsx";
import { SearchIcon, ForwardIcon } from "./icons.tsx";

type Item = Omit<WorkspaceItem, "status"> & {
  app: AppInfo;
  status: ThreadIndicator | undefined;
};
type Directory = {
  summaries: ReadonlyMap<string, string>;
  rows: Item[];
  unavailable: string[];
  loaded: boolean;
};
const empty: Directory = {
  summaries: new Map(),
  rows: [],
  unavailable: [],
  loaded: false,
};
/** Recent's length: the rows it shows, and the rows it holds the place of while they load. */
const recentRows = 4;
/** No workspace-wide cache: each opening asks as this session. A missing provider does not
 * hide the others. Ignore paths that could not have come in the app's navigate message. */
export function useDirectory(
  apps: AppInfo[],
  active: "home" | "search" | undefined,
  onSignedOut: () => void,
) {
  // Which list of apps and which use the directory was read for: one read for another (the apps
  // changed, or Home was opened again) is not shown, even for the render before it is cleared,
  // so a list being read never says it is empty.
  const [read, setDirectory] = useState<
    Directory & { for?: { apps: AppInfo[]; active: typeof active } }
  >(empty);
  const directory =
    read.for?.apps === apps && read.for.active === active ? read : empty;
  useEffect(() => {
    const reading = { apps, active };
    setDirectory(empty);
    if (!active) return;
    const stop = new AbortController();
    const providers = apps.filter((a) => a.hasItems);
    let pending = providers.length;
    if (!pending) setDirectory({ ...empty, loaded: true, for: reading });
    const read = async (app: AppInfo) => {
      try {
        const { items, summary } = await api.items(app.id, stop.signal);
        const rows = items.flatMap((row) => {
          const path = appAddress(row?.path);
          return path &&
            typeof row.label === "string" &&
            Number.isFinite(row.updatedAt) &&
            (row.detail === undefined || typeof row.detail === "string")
            ? [{ ...row, status: itemStatus(row.status), app, path }]
            : [];
        });
        return {
          rows,
          summary:
            typeof summary === "string"
              ? summary.trim().replace(/\s+/g, " ")
              : undefined,
          unavailable: [],
        };
      } catch (error) {
        if (
          !stop.signal.aborted &&
          error instanceof CallFailed &&
          error.status === 401
        )
          onSignedOut();
        return {
          rows: [],
          summary: undefined,
          unavailable:
            error instanceof CallFailed && error.status === 403
              ? []
              : [app.name],
        };
      }
    };
    for (const provider of providers)
      void read(provider).then((page) => {
        if (stop.signal.aborted) return;
        const loaded = --pending === 0;
        setDirectory((before) => ({
          for: reading,
          loaded,
          summaries: page.summary
            ? new Map(before.summaries).set(provider.id, page.summary)
            : before.summaries,
          rows: [...before.rows, ...page.rows].sort(
            (a, b) => b.updatedAt - a.updatedAt,
          ),
          unavailable: [...before.unavailable, ...page.unavailable],
        }));
      });
    return () => stop.abort();
  }, [apps, active, onSignedOut]);
  return directory;
}

const age = (at: number) => {
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60000));
  return minutes < 1
    ? "Just now"
    : minutes < 60
      ? `${minutes} min ago`
      : minutes < 1440
        ? `${Math.floor(minutes / 60)} h ago`
        : `${Math.floor(minutes / 1440)} d ago`;
};
type Common = {
  apps: AppInfo[];
  directory: Directory;
  go: (path: string) => void;
};
export function Home({
  me,
  apps,
  directory,
  go,
  search,
}: { me: Me; search: () => void } & Common) {
  const [people, setPeople] = useState<number>();
  useEffect(() => {
    const stop = new AbortController();
    void api.members(undefined, stop.signal).then(
      (page) => setPeople(page.members.length),
      () => {},
    );
    return () => stop.abort();
  }, []);
  return (
    <View data-home="" header={<ViewHeader />}>
      <Column>
        <header className="home-head">
          <span className="home-mark">
            {[...me.workspace.name][0]?.toUpperCase()}
          </span>
          <div>
            <h1 className="home-title">{me.workspace.name}</h1>
            {/* Said once both are known, so that the line is not drawn again as the people come. */}
            <p className="bbx-section-description">
              {people === undefined
                ? "\u00a0"
                : [
                    `${people} ${people === 1 ? "person" : "people"}`,
                    `${apps.length} ${apps.length === 1 ? "app" : "apps"}`,
                  ].join(", ")}
            </p>
          </div>
        </header>
        <button className="search-field" onClick={search}>
          <SearchIcon />
          <span className="search-placeholder">
            Search apps, threads and computers
          </span>
          <Kbd keys="mod+k" />
        </button>
        <Section
          title="Apps"
          end={
            me.me.role === "owner" && (
              <a
                className="quiet-link"
                href="/settings/apps"
                onClick={(e) => {
                  e.preventDefault();
                  go("/settings/apps");
                }}
              >
                Manage apps
              </a>
            )
          }
        >
          <CardGrid>
            {apps.map((app) => (
              <AppCard
                key={app.id}
                name={app.name}
                icon={<AppGlyph app={app} />}
                href={`/a/${app.id}/`}
                onClick={(e) => {
                  e.preventDefault();
                  go(`/a/${app.id}/`);
                }}
                description={
                  app.description ?? "Open this app in the workspace."
                }
                // An app that sums up what it holds has its line kept while it is read, so the
                // cards, and Recent under them, do not move when it comes.
                foot={
                  directory.summaries.get(app.id) ??
                  (app.hasItems && !directory.loaded ? (
                    <Skeleton width={96} height={10} radius={1} />
                  ) : undefined)
                }
              />
            ))}
          </CardGrid>
        </Section>
        <Section title="Recent">
          <Card>
            {/* The rows come together, once every app has answered: not one app's, then
                another's sorted in among them. Until then, their places. */}
            {!directory.loaded &&
              Array.from({ length: recentRows }, (_, i) => (
                <div className="recent" key={i} aria-hidden>
                  <Row
                    strong
                    start={<Skeleton width={16} height={16} radius={1} />}
                    title={<Skeleton width={180} height={10} radius={1} />}
                    description={<Skeleton width={120} height={8} radius={1} />}
                  />
                </div>
              ))}
            {directory.loaded &&
              directory.rows.slice(0, recentRows).map((row, i) => {
                const href = `/a/${row.app.id}${row.path}`;
                return (
                  <a
                    className="recent"
                    key={i}
                    href={href}
                    onClick={(e) => {
                      e.preventDefault();
                      go(href);
                    }}
                  >
                    <Row
                      strong
                      start={<AppGlyph app={row.app} />}
                      title={row.label}
                      description={[
                        row.app.name,
                        row.detail,
                        age(row.updatedAt),
                      ]
                        .filter(Boolean)
                        .join(", ")}
                      end={<ItemEnd status={row.status} />}
                    />
                  </a>
                );
              })}
            {directory.loaded && !directory.rows.length && (
              <Row title="No recent items." />
            )}
          </Card>
        </Section>
        {directory.unavailable.length > 0 && (
          <p role="status">
            Could not read items from {directory.unavailable.join(", ")}.
          </p>
        )}
      </Column>
    </View>
  );
}

type Hit = SearchableItem<{
  app: AppInfo;
  path: string;
  meta: string;
  group: string;
  status?: ThreadIndicator | undefined;
}>;
export function WorkspaceSearch({
  apps,
  directory,
  go,
  open,
  setOpen,
}: Common & { open: boolean; setOpen: (open: boolean) => void }) {
  const hits = useMemo<Hit[]>(
    () => [
      ...apps.map((app) => ({
        id: app.id,
        label: app.name,
        auxiliaryData: {
          app,
          path: "/",
          meta: directory.summaries.get(app.id) ?? "App",
          group: "Apps",
        },
      })),
      ...directory.rows.map((row) => ({
        id: JSON.stringify([row.app.id, row.path, row.label]),
        label: row.label,
        auxiliaryData: {
          group: row.app.name,
          status: row.status,
          app: row.app,
          path: row.path,
          meta: [row.app.name, row.detail].filter(Boolean).join(", "),
        },
      })),
    ],
    [apps, directory],
  );
  const [words, setWords] = useState("");
  const source = useMemo<SearchSource<Hit>>(
    () => ({
      bootstrap: () => {
        setWords("");
        return hits.slice(0, apps.length + 4);
      },
      search: (q) => {
        setWords(q.trim());
        return hits
          .filter((h) => h.label.toLowerCase().includes(q.trim().toLowerCase()))
          .slice(0, 30);
      },
    }),
    [apps.length, hits],
  );
  return (
    <CommandPalette
      label="Search the workspace"
      isOpen={open}
      onOpenChange={setOpen}
      width={640}
      searchSource={source}
      emptySearchText="Nothing here by that name"
      input={
        <CommandPaletteInput
          label="Search apps, threads and computers"
          placeholder="Search apps, threads and computers"
        />
      }
      onValueChange={(id) => {
        const found = hits.find((h) => h.id === id)?.auxiliaryData;
        if (found) go(`/a/${found.app.id}${found.path}`);
        setOpen(false);
      }}
      renderItem={(hit) => (
        <span className="hit">
          <AppGlyph app={hit.auxiliaryData!.app} />
          <span className="hit-label">{mark(hit.label, words)}</span>
          <span className="hit-meta">{hit.auxiliaryData!.meta}</span>
          <ItemEnd status={hit.auxiliaryData!.status} />
        </span>
      )}
    />
  );
}

function mark(label: string, words: string) {
  const at = label.toLowerCase().indexOf(words.toLowerCase());
  if (at < 0 || !words) return label;
  return (
    <>
      {label.slice(0, at)}
      <mark className="mark">{label.slice(at, at + words.length)}</mark>
      {label.slice(at + words.length)}
    </>
  );
}

// A provider owns its catalog: never index the glyph map with an unchecked wire value.
function itemStatus(
  value: WorkspaceItem["status"],
): ThreadIndicator | undefined {
  return value === "none" ||
    (typeof value === "string" && Object.hasOwn(threadIndicatorLabels, value))
    ? value
    : undefined;
}
function ItemEnd({ status }: { status: ThreadIndicator | undefined }) {
  return status ? <ThreadStatusGlyph indicator={status} /> : <ForwardIcon />;
}
