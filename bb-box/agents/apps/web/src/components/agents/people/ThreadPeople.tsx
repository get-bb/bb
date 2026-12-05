/**
 * agents: a thread's people in its header: who is here now, a lock on a private thread, and
 * for its creator Share: whether it is shared (every member reads it; only its creator writes)
 * or private (only its creator sees it), and a link. Only a root thread is made shared or
 * private: a sub-thread is what its root is, and offers no choice of its own.
 */
import { serves } from "~/served";
import { Button } from "@astryxdesign/core/Button";
import { Popover } from "@astryxdesign/core/Popover";
import { CheckIcon, LinkIcon, LockIcon, UsersIcon } from "~/lib/icons";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { InitialsStack } from "./marks";
import {
  choosesAudience,
  hereIn,
  setThreadPrivate,
  usePeople,
  type PeopleThread,
} from "./store";

/** The two choices, in the words a person reads. */
export const SHARE_CHOICES = [
  {
    hidden: false,
    which: "shared",
    label: "Shared",
    says: "Everyone here can read this thread. Only you can write in it.",
  },
  {
    hidden: true,
    which: "private",
    label: "Private",
    says: "Only you can see this thread.",
  },
] as const;

function SharePanel({ thread }: { thread: PeopleThread }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const choose = (hidden: boolean) => {
    setError(null);
    void setThreadPrivate(thread.id, hidden).catch((failure: unknown) =>
      setError(
        failure instanceof Error ? failure.message : "That did not work.",
      ),
    );
  };
  return (
    <div className="flex flex-col gap-3 text-sm" data-people-share-panel="true">
      <section className="flex flex-col gap-1">
        {SHARE_CHOICES.map((choice) => (
          <button
            key={choice.which}
            type="button"
            data-people-visibility={choice.which}
            aria-pressed={thread.private === choice.hidden}
            onClick={() => choose(choice.hidden)}
            className="flex items-start gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            {choice.hidden ? (
              <LockIcon className="mt-0.5 size-3.5 shrink-0" />
            ) : (
              <UsersIcon className="mt-0.5 size-3.5 shrink-0" />
            )}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium">{choice.label}</span>
              <span className="text-muted-foreground text-xs">
                {choice.says}
              </span>
            </span>
            {thread.private === choice.hidden ? (
              <CheckIcon className="mt-0.5 size-3.5 shrink-0" />
            ) : null}
          </button>
        ))}
      </section>
      {error === null ? null : (
        <p className="px-2 text-destructive-foreground text-xs">{error}</p>
      )}
      <Button
        size="sm"
        label={copied ? "Link copied" : "Copy link"}
        icon={
          copied ? (
            <CheckIcon className="size-4" />
          ) : (
            <LinkIcon className="size-4" />
          )
        }
        onClick={() => {
          // The shell's address for the thread: the frame's own is its files'.
          const href = router.history.createHref(router.state.location.href);
          void navigator.clipboard
            ?.writeText(new URL(href, location.href).href)
            .then(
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
  if (thread === undefined || state.me === null) return null;
  const here = hereIn(state, thread);
  // Its creator's, on a root thread, where the backend serves the change.
  const offersShare =
    choosesAudience(state, thread) && serves("threads.update");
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
      {thread.private && !offersShare ? (
        <LockIcon
          className="size-3.5 text-muted-foreground"
          aria-label="Private"
        />
      ) : null}
      {offersShare ? (
        <Popover
          label="Share"
          alignment="end"
          width={288}
          content={<SharePanel thread={thread} />}
        >
          {/* agents: as BB's header: what it is now, ghost, its icon before it; the
              accessible name stays the action's. */}
          <Button
            size="sm"
            variant="ghost"
            label="Share"
            icon={
              thread.private ? (
                <LockIcon className="size-3.5" />
              ) : (
                <UsersIcon className="size-3.5" />
              )
            }
            data-people-share="true"
          >
            {thread.private ? "Private" : "Shared"}
          </Button>
        </Popover>
      ) : null}
    </div>
  );
}
