/**
 * do-code: the Team page. Every thread of a team that the person may see, grouped by whose it
 * is, live: its status, its pull request, when it last moved and who is in it now. A row opens
 * the thread; Watch puts it in the person's inbox.
 */
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { GitPullRequestIcon, LockIcon, SearchIcon, UsersIcon } from "~/lib/icons";
import { useEffect, useState } from "react";
import { cn } from "~/lib/utils";
import { Initials, InitialsStack } from "./marks";
import {
  hereIn,
  isWatching,
  startPeople,
  teamsOf,
  usePeople,
  watchThread,
  type PeopleState,
  type PeopleThread,
  setHome,
} from "./store";

type Shown = "active" | "settled" | "all";
/** The person filter's value for nobody in particular: a select's item cannot be the empty string. */
const EVERYONE = "everyone";

const settledFor = (thread: PeopleThread) =>
  thread.settledAt !== null || thread.archivedAt !== null;

/** The words the sidebar's rows use for a thread's state. */
export function statusOf(thread: PeopleThread): {
  label: string;
  tone: "working" | "attention" | "failed" | "quiet";
} {
  if (thread.archivedAt !== null) return { label: "Archived", tone: "quiet" };
  if (thread.settledAt !== null) return { label: "Settled", tone: "quiet" };
  if (thread.status === "waiting") return { label: "Needs input", tone: "attention" };
  if (thread.status === "working") return { label: "Working", tone: "working" };
  if (thread.status === "error") return { label: "Failed", tone: "failed" };
  return thread.facts?.latestRun == null
    ? { label: "Idle", tone: "quiet" }
    : { label: "Done", tone: "quiet" };
}

const TONES = {
  working: "text-info-foreground",
  attention: "text-warning-foreground",
  failed: "text-destructive-foreground",
  quiet: "text-muted-foreground",
} as const;

export function agoOf(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / (60 * 24))}d`;
}

function TeamRow({
  thread,
  people,
  onOpen,
}: {
  thread: PeopleThread;
  people: PeopleState;
  onOpen: (threadId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const status = statusOf(thread);
  const mine = thread.ownerId === people.me?.id;
  const role = thread.viewer?.role ?? null;
  const watching = isWatching(thread);
  const pullRequest = thread.facts?.pullRequests?.[0];
  return (
    <li
      className="group flex items-center gap-3 rounded-lg px-2 py-1 hover:bg-accent"
      data-team-row={thread.title}
      data-team-row-status={status.label}
    >
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
        onClick={() => onOpen(thread.id)}
      >
        <span className="min-w-0 flex-1 truncate text-sm">{thread.title || "New thread"}</span>
        {thread.private ? (
          <LockIcon className="size-3 shrink-0 text-muted-foreground" aria-label="Private" />
        ) : null}
        {pullRequest === undefined ? null : (
          <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground text-xs">
            <GitPullRequestIcon className="size-3" />#{pullRequest.number}
          </span>
        )}
        <InitialsStack people={hereIn(people, thread)} label="Here now" />
        <span
          className={cn("w-20 shrink-0 text-right text-xs", TONES[status.tone])}
          data-team-status
        >
          {status.label}
        </span>
        <span className="w-8 shrink-0 text-right text-muted-foreground text-xs tabular-nums">
          {agoOf(thread.updatedAt, Date.now())}
        </span>
      </button>
      <span className="flex w-24 shrink-0 justify-end">
        {mine ? (
          <span className="text-muted-foreground text-xs">Yours</span>
        ) : role === "collaborator" ? (
          <span className="text-muted-foreground text-xs">Collaborator</span>
        ) : (
          <Button
            size="sm"
            variant={watching ? "ghost" : "secondary"}
            label={watching ? "Watching" : "Watch"}
            isLoading={busy}
            data-team-watch={watching ? "on" : "off"}
            onClick={() => {
              setBusy(true);
              void watchThread(thread.id, !watching).then(
                () => setBusy(false),
                () => setBusy(false),
              );
            }}
          />
        )}
      </span>
    </li>
  );
}

export function TeamPage({ onOpenThread }: { onOpenThread: (threadId: string) => void }) {
  const people = usePeople();
  const teams = teamsOf(people);
  const [teamId, setTeamId] = useState<string | null>(null);
  const [shown, setShown] = useState<Shown>("active");
  const [person, setPerson] = useState<string>("");
  const [search, setSearch] = useState("");
  useEffect(() => void startPeople(), []);
  // Statuses are pushed; "when it last moved" is the one thing that changes by itself.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((count) => count + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  // The team shown is the workspace the person is acting in, until they switch here, which
  // is also acting in the one they switch to.
  const team =
    teams.find((candidate) => candidate.id === (teamId ?? people.home.workspaceId)) ?? teams[0];
  const switchTeam = (id: string) => {
    setTeamId(id);
    void setHome({ workspaceId: id, private: people.home.private });
  };
  const groups = (() => {
    if (team === undefined) return [];
    const wanted = search.trim().toLowerCase();
    const byOwner = new Map<string, { name: string; threads: PeopleThread[] }>();
    for (const thread of people.threads.values()) {
      if (thread.workspaceId !== team.id || thread.parentId !== null) continue;
      const settled = settledFor(thread);
      if ((shown === "active" && settled) || (shown === "settled" && !settled)) continue;
      const ownerId = thread.ownerId ?? "";
      if (person !== "" && ownerId !== person) continue;
      if (wanted !== "" && !thread.title.toLowerCase().includes(wanted)) continue;
      const name =
        team.members.find((member) => member.id === ownerId)?.name ?? thread.ownerName ?? "Nobody";
      const group = byOwner.get(ownerId) ?? { name, threads: [] };
      group.threads.push(thread);
      byOwner.set(ownerId, group);
    }
    return [...byOwner.entries()]
      .map(([ownerId, group]) => ({
        ownerId,
        ...group,
        threads: group.threads.toSorted((a, b) => b.updatedAt - a.updatedAt),
      }))
      .toSorted((a, b) =>
        a.ownerId === people.me?.id
          ? -1
          : b.ownerId === people.me?.id
            ? 1
            : a.name.localeCompare(b.name),
      );
  })();

  if (!people.ready) {
    return (
      <div className="flex items-center gap-2 p-8">
        <Spinner size="sm" />
        <Text type="supporting" color="secondary">
          Loading…
        </Text>
      </div>
    );
  }
  if (team === undefined) {
    return (
      <div className="p-8" data-team-none="true">
        <EmptyState
          icon={<UsersIcon className="size-6" />}
          title="You are not in a team yet"
          description="A team's page shows what everyone is working on."
        />
      </div>
    );
  }
  return (
    <div
      className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-6 py-8"
      data-team-page={team.name}
    >
      <header className="flex flex-wrap items-center gap-3">
        <Heading level={1}>{team.name}</Heading>
        {teams.length > 1 ? (
          <Selector
            presentation="adaptive"
            size="sm"
            variant="secondary"
            label="Team"
            isLabelHidden
            value={team.id}
            options={teams.map((candidate) => ({ value: candidate.id, label: candidate.name }))}
            onChange={switchTeam}
          />
        ) : null}
        <Text type="supporting" color="secondary">
          What everyone is working on
        </Text>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <TextInput
          size="sm"
          containerClassName="min-w-40 flex-1"
          startIcon={<SearchIcon className="size-3.5" />}
          label="Search threads by title"
          isLabelHidden
          placeholder="Search by title"
          value={search}
          onChange={setSearch}
        />
        <SegmentedControl
          size="sm"
          label="Which threads"
          value={shown}
          onChange={(value) => {
            if (value === "active" || value === "settled" || value === "all") setShown(value);
          }}
        >
          {(["active", "settled", "all"] as const).map((value) => (
            <SegmentedControlItem
              key={value}
              value={value}
              label={value.charAt(0).toUpperCase() + value.slice(1)}
              data-team-filter={value}
            />
          ))}
        </SegmentedControl>
        <Selector
          presentation="adaptive"
          size="sm"
          variant="secondary"
          label="Person"
          isLabelHidden
          value={person === "" ? EVERYONE : person}
          options={[
            { value: EVERYONE, label: "Everyone" },
            ...team.members.map((member) => ({ value: member.id, label: member.name })),
          ]}
          onChange={(value) => setPerson(value === EVERYONE ? "" : value)}
        />
      </div>
      {groups.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground text-sm">No threads here.</p>
      ) : null}
      {groups.map((group) => (
        <section key={group.ownerId} data-team-person={group.name} className="flex flex-col gap-1">
          <h2 className="flex items-center gap-2 px-2 font-medium text-muted-foreground text-xs">
            <Initials userId={group.ownerId} name={group.name} />
            {group.name}
            <span className="text-muted-foreground">{group.threads.length}</span>
          </h2>
          <ul className="flex flex-col">
            {group.threads.map((thread) => (
              <TeamRow key={thread.id} thread={thread} people={people} onOpen={onOpenThread} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
