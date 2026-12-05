/**
 * The workspace's search: Ctrl K (Cmd K on a Mac) anywhere, or the field on Home. Astryx's
 * CommandPalette, fed by one source that asks every app: the apps themselves, then what each
 * app lets search find (Agents' threads, Machines' computers, Notes' notes). In bb box each app
 * would answer through its API; here the lists are data.ts.
 */
import {
  CommandPalette,
  CommandPaletteInput,
} from "@astryxdesign/core/CommandPalette";
import { Kbd } from "@astryxdesign/core/Kbd";
import type {
  SearchableItem,
  SearchSource,
} from "@astryxdesign/core/Typeahead";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { apps, computers, notes, threadGroups, type AppKey } from "./data.ts";
import { Icons } from "./icons.tsx";
import { ThreadStatusSlot, type Indicator } from "./status.tsx";

interface Found {
  readonly group: string;
  readonly app: AppKey;
  readonly meta: string;
  readonly href: string;
  readonly status?: Indicator | undefined;
}

type Hit = SearchableItem<Found>;

export const appIcon = (key: AppKey, size = 16) =>
  key === "agents" ? (
    <Icons.agents size={size} />
  ) : key === "machines" ? (
    <Icons.machines size={size} />
  ) : (
    <Icons.notes size={size} />
  );

const appHits: Hit[] = apps.map((app) => ({
  id: `app:${app.key}`,
  label: app.name,
  auxiliaryData: {
    group: "Apps",
    app: app.key,
    meta: app.status,
    href: app.href,
  },
}));

const threadHits: Hit[] = threadGroups.flatMap((group) =>
  group.threads.map((thread) => ({
    id: `thread:${thread.title}`,
    label: thread.title,
    auxiliaryData: {
      group: "Threads in Agents",
      app: "agents" as const,
      meta: `${thread.who}, ${thread.when}`,
      href: "#/agents/thread",
      status: thread.status,
    },
  })),
);

const computerHits: Hit[] = computers.map((computer) => ({
  id: `computer:${computer.name}`,
  label: computer.name,
  auxiliaryData: {
    group: "Computers in Machines",
    app: "machines" as const,
    meta: computer.online ? `Online, ${computer.meta}` : computer.meta,
    href: "#/machines",
  },
}));

const noteHits: Hit[] = notes.map((note) => ({
  id: `note:${note.title}`,
  label: note.title,
  auxiliaryData: {
    group: "Notes",
    app: "notes" as const,
    meta: note.meta,
    href: "#/home",
  },
}));

/**
 * One source over every app: matches by name, a few from each, apps first. It tells `heard`
 * what was typed, so the rows can mark it.
 */
function sourceFor(heard: (query: string) => void): SearchSource<Hit> {
  const recentOnes = () => [...appHits, ...threadHits.slice(0, 4)].map(recent);
  return {
    bootstrap: () => {
      heard("");
      return recentOnes();
    },
    search: (query) => {
      heard(query.trim());
      const words = query.trim().toLowerCase();
      if (words === "") return recentOnes();
      const match = (hit: Hit) => hit.label.toLowerCase().includes(words);
      return [
        ...appHits.filter(match),
        ...threadHits.filter(match).slice(0, 4),
        ...computerHits.filter(match).slice(0, 3),
        ...noteHits.filter(match).slice(0, 3),
      ];
    },
  };
}

/** Before a word is typed: the apps, then the threads that changed last. */
function recent(hit: Hit): Hit {
  return hit.auxiliaryData?.group === "Threads in Agents"
    ? {
        ...hit,
        auxiliaryData: { ...hit.auxiliaryData, group: "Recent threads" },
      }
    : hit;
}

/** The label with what was typed in it marked, as BB's palette marks it. */
function Marked({
  label,
  query,
}: {
  readonly label: string;
  readonly query: string;
}) {
  const at =
    query === "" ? -1 : label.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return <>{label}</>;
  return (
    <>
      {label.slice(0, at)}
      <mark className="bbl-mark">{label.slice(at, at + query.length)}</mark>
      {label.slice(at + query.length)}
    </>
  );
}

const SearchOpener = createContext<() => void>(() => {});

/** Opens the workspace's search: Home's field calls it. */
export const useOpenSearch = () => useContext(SearchOpener);

/**
 * Holds the search for the whole window and listens for Ctrl K. `isOpenAtFirst` opens it at
 * once (the mockup of the search open; its shot types the words).
 */
export function WorkspaceSearch({
  isOpenAtFirst = false,
  children,
}: {
  readonly isOpenAtFirst?: boolean | undefined;
  readonly children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(isOpenAtFirst);
  const [query, setQuery] = useState("");
  const source = useMemo(() => sourceFor(setQuery), []);
  useEffect(() => {
    const pressed = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((was) => !was);
      }
    };
    window.addEventListener("keydown", pressed);
    return () => window.removeEventListener("keydown", pressed);
  }, []);
  const open = useMemo(() => () => setOpen(true), []);
  return (
    <SearchOpener.Provider value={open}>
      {children}
      <CommandPalette
        label="Search the workspace"
        isOpen={isOpen}
        onOpenChange={setOpen}
        searchSource={source}
        width={640}
        input={
          <CommandPaletteInput
            label="Search apps, threads and computers"
            placeholder="Search apps, threads and computers"
          />
        }
        emptySearchText="Nothing here by that name"
        onValueChange={(id) => {
          const hit = [
            ...appHits,
            ...threadHits,
            ...computerHits,
            ...noteHits,
          ].find((each) => each.id === id);
          if (hit?.auxiliaryData !== undefined)
            location.hash = hit.auxiliaryData.href;
          setOpen(false);
        }}
        renderItem={(hit) => (
          <span className="bbl-hit">
            <span className="bbl-hit-icon">
              {hit.auxiliaryData !== undefined &&
                appIcon(hit.auxiliaryData.app, 16)}
            </span>
            <span className="bbl-hit-label">
              <Marked label={hit.label} query={query.trim()} />
            </span>

            <span className="bbl-hit-meta">{hit.auxiliaryData?.meta}</span>
            {hit.auxiliaryData?.status !== undefined && (
              <ThreadStatusSlot indicator={hit.auxiliaryData.status} />
            )}
          </span>
        )}
      />
    </SearchOpener.Provider>
  );
}

/** Home's search field: a button that looks like a field and opens the search, with its keys. */
export function SearchField() {
  const open = useOpenSearch();
  return (
    <button type="button" className="bbl-search-field" onClick={open}>
      <Icons.search />
      <span className="bbl-search-placeholder">
        Search apps, threads and computers
      </span>
      <Kbd keys="mod+k" />
    </button>
  );
}
