/**
 * do-code: a team thread's people in its header: who is here now, and of a private thread its
 * owner and collaborators, with a Share popover for the owner (visibility, collaborators, a
 * link). A shared thread is every member's to write in: it has neither.
 */
import { serves } from "~/served";
import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Popover } from "@astryxdesign/core/Popover";
import { CheckIcon, LinkIcon, LockIcon, UsersIcon, XIcon } from "~/lib/icons";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Initials, InitialsStack } from "./marks";
import {
  addCollaborator,
  hereIn,
  listCollaborators,
  removeCollaborator,
  setThreadPrivate,
  usePeople,
  type Collaborator,
  type PeopleThread,
  type PeopleWorkspace,
} from "./store";

function SharePanel({
  thread,
  workspace,
  people,
  reload,
}: {
  thread: PeopleThread;
  workspace: PeopleWorkspace;
  people: Collaborator[];
  reload: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const run = (work: () => Promise<unknown>) => {
    setError(null);
    void work().then(reload, (failure: unknown) =>
      setError(failure instanceof Error ? failure.message : "That did not work."),
    );
  };
  const invited = new Set(people.map((person) => person.userId));
  const others = workspace.members.filter((member) => !invited.has(member.id));
  return (
    <div className="flex flex-col gap-3 text-sm" data-people-share-panel="true">
      {/* Whether it is private is changed with `threads.update`: offered where that is served. */}
      {serves("threads.update") ? (
        <section className="flex flex-col gap-1">
          <h3 className="font-medium text-muted-foreground text-xs">Who can see it</h3>
          {([false, true] as const).map((hidden) => (
            <button
              key={String(hidden)}
              type="button"
              data-people-visibility={hidden ? "private" : "team"}
              aria-pressed={thread.private === hidden}
              onClick={() => run(() => setThreadPrivate(thread.id, hidden))}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            >
              {hidden ? <LockIcon className="size-3.5" /> : <UsersIcon className="size-3.5" />}
              <span className="min-w-0 flex-1">
                {hidden ? "Private: you and collaborators" : `Everyone in ${workspace.name}`}
              </span>
              {thread.private === hidden ? <CheckIcon className="size-3.5" /> : null}
            </button>
          ))}
        </section>
      ) : null}
      <section className="flex flex-col gap-1">
        <h3 className="font-medium text-muted-foreground text-xs">Who can write</h3>
        {people.map((person) => (
          <div
            key={person.userId}
            className="flex items-center gap-2 px-2 py-1"
            data-people-collaborator={person.name}
          >
            <Initials userId={person.userId} name={person.name} size="md" />
            <span className="min-w-0 flex-1 truncate">{person.name}</span>
            {person.role === "owner" ? (
              <span className="text-muted-foreground text-xs">Owner</span>
            ) : (
              <IconButton
                size="sm"
                variant="ghost"
                label={`Remove ${person.name}`}
                icon={<XIcon className="size-3.5" />}
                onClick={() => run(() => removeCollaborator(thread.id, person.userId))}
              />
            )}
          </div>
        ))}
        {others.map((member) => (
          <div key={member.id} className="flex items-center gap-2 px-2 py-1 text-muted-foreground">
            <Initials userId={member.id} name={member.name} size="md" />
            <span className="min-w-0 flex-1 truncate">{member.name}</span>
            <Button
              size="sm"
              label={`Add ${member.name}`}
              data-people-add={member.name}
              onClick={() => run(() => addCollaborator(thread.id, member.id))}
            >
              Add
            </Button>
          </div>
        ))}
        <p className="px-2 text-muted-foreground text-xs">
          A collaborator's messages act with what you have connected.
        </p>
      </section>
      {error === null ? null : <p className="px-2 text-destructive-foreground text-xs">{error}</p>}
      <Button
        size="sm"
        label={copied ? "Link copied" : "Copy link"}
        icon={copied ? <CheckIcon className="size-4" /> : <LinkIcon className="size-4" />}
        onClick={() => {
          // The shell's address for the thread: the frame's own is its files'.
          const href = router.history.createHref(router.state.location.href);
          void navigator.clipboard?.writeText(new URL(href, location.href).href).then(
            () => setCopied(true),
            () => {},
          );
        }}
      />
    </div>
  );
}

export function ThreadPeople({ threadId }: { threadId: string }) {
  const state = usePeople();
  const thread = state.threads.get(threadId);
  const workspace = state.workspaces.find((candidate) => candidate.id === thread?.workspaceId);
  const [people, setPeople] = useState<Collaborator[]>([]);
  const role = thread?.viewer?.role ?? null;
  const threadKey = thread?.id;
  const hidden = thread?.private;
  // A list that could not be read leaves what was shown.
  const reload = () => {
    if (threadKey === undefined) return;
    void listCollaborators(threadKey).then(
      (next) =>
        setPeople((shown) => (JSON.stringify(shown) === JSON.stringify(next) ? shown : next)),
      () => {},
    );
  };
  // Read when the thread is another one, and again when this person's part in it changes or it
  // is made private or not (being added or removed is heard as that): not on every drawing.
  useEffect(() => {
    if (threadKey === undefined || hidden !== true) return;
    let current = true;
    void listCollaborators(threadKey).then(
      (next) => {
        if (current)
          setPeople((shown) => (JSON.stringify(shown) === JSON.stringify(next) ? shown : next));
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [threadKey, role, hidden]);
  if (thread === undefined || workspace === undefined || state.me === null) return null;
  const mine = thread.ownerId === state.me.id;
  const here = hereIn(state, thread);
  return (
    <div className="flex shrink-0 items-center gap-2" data-people-header="true">
      {here.length === 0 ? null : (
        <span
          className="flex items-center gap-1.5 text-muted-foreground text-xs"
          data-people-here={here.map((person) => person.name).join(", ")}
        >
          <InitialsStack
            size="md"
            people={here}
            label={`Here now: ${here.map((person) => person.name).join(", ")}`}
          />
        </span>
      )}
      {/* A shared thread is every member's: who may write in it is said only of a private one. */}
      {thread.private ? (
        <InitialsStack
          size="md"
          people={people.map((person) => ({ id: person.userId, name: person.name }))}
          label={`Can write: ${people.map((person) => person.name).join(", ")}`}
        />
      ) : null}
      {thread.private ? (
        <LockIcon className="size-3.5 text-muted-foreground" aria-label="Private" />
      ) : null}
      {mine && thread.private ? (
        <Popover
          label="Share"
          alignment="end"
          width={288}
          onOpenChange={(open) => {
            if (open) reload();
          }}
          content={
            <SharePanel thread={thread} workspace={workspace} people={people} reload={reload} />
          }
        >
          <Button size="sm" label="Share" data-people-share="true" />
        </Popover>
      ) : null}
    </div>
  );
}

/**
 * do-code: where a thread lives, said after its title: "Only
 * you" for one in no team (a team's says who is in it with ThreadPeople, at the header's end).
 */
export function ThreadPlace({ threadId }: { threadId: string }) {
  const state = usePeople();
  if (!state.ready) return null;
  const thread = state.threads.get(threadId);
  const workspace = state.workspaces.find((candidate) => candidate.id === thread?.workspaceId);
  if (workspace?.kind === "team") return null;
  return (
    <span className="shrink-0 font-normal text-muted-foreground" data-thread-place="">
      Only you
    </span>
  );
}
