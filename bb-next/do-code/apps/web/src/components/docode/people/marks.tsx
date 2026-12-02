/** do-code: small marks for people: their picture or initials, a stack of them, and whose a sidebar row is. */
import { useState } from "react";
import { cn } from "~/lib/utils";
import { hereIn, initialsOf, usePeople, usePictureOf, type PeopleMember } from "./store";

/**
 * A person's picture by their id, as the people store knows it, or null to draw their initials:
 * with none, before the store has read them, or once it failed to load.
 */
export function useShownPicture(userId: string | null | undefined) {
  const src = usePictureOf(userId);
  const [failed, setFailed] = useState<string | null>(null);
  return { src: src !== null && src !== failed ? src : null, onError: () => setFailed(src) };
}

/** `md` is for a thread's header and its Share panel, where there is room to read them. */
type InitialsSize = "sm" | "md";

export function Initials({
  name,
  userId,
  className,
  size = "sm",
}: {
  name: string;
  /** Whose: their picture is drawn in place of the letters when they have one. */
  userId?: string | null | undefined;
  className?: string;
  size?: InitialsSize;
}) {
  const picture = useShownPicture(userId);
  return (
    <span
      title={name}
      aria-label={name}
      data-people-initials={name}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full border border-border bg-muted leading-none",
        size === "md"
          ? "size-6 font-semibold text-[10px] text-foreground/80 tracking-tight"
          : "size-4.5 font-medium text-[9px] text-muted-foreground",
        className,
      )}
    >
      {picture.src !== null ? (
        <img
          src={picture.src}
          alt=""
          className="size-full object-cover"
          onError={picture.onError}
        />
      ) : (
        initialsOf(name)
      )}
    </span>
  );
}

export function InitialsStack({
  people,
  label,
  size = "sm",
}: {
  people: ReadonlyArray<Pick<PeopleMember, "id" | "name">>;
  label?: string;
  size?: InitialsSize;
}) {
  if (people.length === 0) return null;
  // Each one after the first lies over the edge of the one before, with a ring of the page's
  // colour between them, and by no more than the space beside two wide letters: "BB" under
  // the next one's ring read as "BE".
  return (
    <span
      className="inline-flex shrink-0 items-center -space-x-0.5"
      data-people-stack={label ?? ""}
      title={label}
    >
      {people.slice(0, 3).map((person) => (
        <Initials
          key={person.id}
          userId={person.id}
          name={person.name}
          size={size}
          className={size === "md" ? "ring-2 ring-background" : "ring-1 ring-background"}
        />
      ))}
      {people.length > 3 ? (
        <span
          className={cn(
            "text-muted-foreground",
            size === "md" ? "pl-2 text-xs" : "pl-1.5 text-[10px]",
          )}
        >
          +{people.length - 3}
        </span>
      ) : null}
    </span>
  );
}

/** On a sidebar row: whose thread it is when it is not theirs, and who is in their own now. */
export function SidebarRowPeople({ threadId }: { threadId: string }) {
  const people = usePeople();
  const thread = people.threads.get(threadId);
  if (thread === undefined || people.me === null) return null;
  if (thread.ownerId !== people.me.id) {
    const name = thread.ownerName ?? "a teammate";
    return (
      <span
        className="inline-flex shrink-0 items-center"
        data-people-row-owner={name}
        title={`${name}'s thread`}
      >
        <Initials userId={thread.ownerId} name={name} />
      </span>
    );
  }
  return <InitialsStack people={hereIn(people, thread)} label="Here now" />;
}
