import { useObserve, useRefresh, useService } from "@get-bb/plugin/app";
import { Sharing } from "@get-bb/plugin/bb-only";
import type { ThreadTabProps } from "@get-bb/plugin/ui";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ChatComposer } from "./ChatComposer";
import { Photo } from "./Photo";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { Share, type ChatPage, type ChatMessage } from "../contract";
import { openShare } from "../dialog";
import { messageOf, useLive, refreshLive } from "../live";
import { useMe, usePeople, useWhoIsHere, type Person } from "../people";
import { keyOf } from "./PlacePanel";
import { PersonMark } from "./PersonMark";
import { describeHere } from "./WhoIsHere";

const clock = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});
const calendar = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function dateLabel(time: number) {
  const date = new Date(time).toDateString();
  const today = new Date();
  if (date === today.toDateString()) return "Today";
  today.setDate(today.getDate() - 1);
  return date === today.toDateString() ? "Yesterday" : calendar.format(time);
}

function groupedWith(
  first: ChatMessage | undefined,
  second: ChatMessage | undefined,
) {
  return (
    !!first &&
    !!second &&
    first.authorId === second.authorId &&
    second.sentAt - first.sentAt < 5 * 60 * 1000 &&
    new Date(first.sentAt).toDateString() ===
      new Date(second.sentAt).toDateString()
  );
}

function Message({
  threadId,
  next,
  message,
  previous,
  mine,
  author,
}: {
  threadId: string;
  next?: ChatMessage;
  message: ChatMessage;
  previous?: ChatMessage;
  mine: boolean;
  author?: Person;
}) {
  const { text, sentAt, authorId } = message;
  const day =
    !previous ||
    new Date(previous.sentAt).toDateString() !==
      new Date(sentAt).toDateString();
  const grouped = groupedWith(previous, message);
  const last = !groupedWith(message, next);
  const images = message.images ?? [];
  const person = author ?? { id: authorId, name: "Someone" };
  return (
    <>
      {day && (
        <div className="my-4 flex items-center gap-3 text-2xs font-medium text-muted-foreground">
          <span className="h-px flex-1 bg-border" />
          {dateLabel(sentAt)}
          <span className="h-px flex-1 bg-border" />
        </div>
      )}
      <div
        className={cn(
          "flex items-end gap-2",
          mine && "justify-end",
          grouped ? "mt-1" : "mt-4",
        )}
      >
        {!mine && (
          <div className="flex w-7 shrink-0">
            {last && <PersonMark person={person} />}
          </div>
        )}
        <div
          className={cn(
            "flex min-w-0 max-w-[80%] flex-col",
            mine ? "items-end" : "items-start",
          )}
        >
          {!grouped && (
            <div className="mb-1 flex max-w-full items-baseline gap-2 px-1 text-xs">
              {!mine && (
                <span className="truncate font-medium">{person.name}</span>
              )}
              <time
                className="shrink-0 text-2xs text-muted-foreground"
                dateTime={new Date(sentAt).toISOString()}
              >
                {clock.format(sentAt)}
              </time>
            </div>
          )}
          {images.length > 0 && (
            <div
              className={cn(
                "grid w-60 max-w-full gap-1 overflow-hidden rounded-2xl",
                images.length > 1 && "grid-cols-2",
                text && "mb-1",
              )}
            >
              {images.map((image) => (
                <Photo
                  key={image.id}
                  image={image}
                  threadId={threadId}
                  tile={images.length > 1}
                />
              ))}
            </div>
          )}
          {text && (
            <div
              title={new Date(sentAt).toLocaleString()}
              className={cn(
                "max-w-full whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm leading-relaxed [overflow-wrap:anywhere] select-text",
                mine
                  ? "rounded-br-md bg-primary text-primary-foreground"
                  : "rounded-bl-md bg-muted text-foreground",
              )}
            >
              {text}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function merge(previous: ChatPage, next: ChatPage): ChatPage {
  const start = next.messages[0]?.id;
  if (start === undefined || !next.hasMore) return next;
  const earlier = previous.messages.filter((message) => message.id < start);
  if (!previous.messages.some((message) => message.id === start)) return next;
  return {
    messages: [...earlier, ...next.messages],
    hasMore: previous.hasMore,
  };
}

function History({
  threadId,
  personId,
  latest,
}: {
  threadId: string;
  personId: string;
  latest: ChatPage;
}) {
  const share = useService(Share);
  const people = usePeople();
  const [shown, setShown] = useState({ latest, history: latest });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [below, setBelow] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const anchor = useRef<number | null>(null);
  const pinned = useRef(true);
  if (shown.latest !== latest)
    setShown({ latest, history: merge(shown.history, latest) });
  const { messages, hasMore } = shown.history;
  const last = messages.at(-1);
  const firstId = messages[0]?.id;
  const previousLastId = useRef<number | undefined>(undefined);
  function bottom() {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
    pinned.current = true;
    setBelow(false);
  }
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    const changed = previousLastId.current !== last?.id;
    previousLastId.current = last?.id;
    if (anchor.current !== null) {
      node.scrollTop = node.scrollHeight - anchor.current;
      anchor.current = null;
    } else if (!changed) return;
    else if (pinned.current || last?.authorId === personId) bottom();
    else setBelow(true);
  }, [last?.id, last?.authorId, firstId, personId]);
  async function earlier() {
    const first = messages[0];
    if (!first || loading) return;
    setLoading(true);
    setError("");
    try {
      const page = await share.earlier({ threadId, before: first.id });
      const node = list.current;
      if (node && page.messages.length)
        anchor.current = node.scrollHeight - node.scrollTop;
      setShown((current) =>
        current.history.messages[0]?.id === first.id
          ? {
              ...current,
              history: {
                messages: [...page.messages, ...current.history.messages],
                hasMore: page.hasMore,
              },
            }
          : current,
      );
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setLoading(false);
    }
  }
  if (!messages.length)
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto p-6 text-center">
        <div className="mb-3 flex size-11 items-center justify-center rounded-2xl bg-muted">
          <Icon name="MessageSquare" className="size-5" />
        </div>
        <p className="text-sm font-medium">Start the conversation</p>
        <p className="mt-1.5 max-w-56 text-xs leading-relaxed text-muted-foreground">
          Anyone with access to this thread can read this chat. Messages never
          go to the agent.
        </p>
      </div>
    );
  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={list}
        role="log"
        aria-label="Chat messages"
        className="h-full overflow-y-auto overscroll-contain px-4 pb-3 [overflow-anchor:none]"
        onScroll={(event) => {
          const node = event.currentTarget;
          pinned.current =
            node.scrollHeight - node.scrollTop - node.clientHeight < 36;
          if (pinned.current) setBelow(false);
        }}
      >
        {hasMore && (
          <div className="mt-3 text-center">
            <Button
              variant="ghost"
              size="sm"
              disabled={loading}
              onClick={() => void earlier()}
            >
              {loading ? "Loading…" : "Earlier messages"}
            </Button>
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
        )}
        {messages.map((message, i) => (
          <Message
            key={message.id}
            threadId={threadId}
            next={messages[i + 1]}
            message={message}
            previous={messages[i - 1]}
            mine={message.authorId === personId}
            author={people.find((p) => p.id === message.authorId)}
          />
        ))}
      </div>
      {below && (
        <Button
          className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full shadow"
          size="sm"
          onClick={bottom}
        >
          New messages <Icon name="ArrowDown" className="size-3" />
        </Button>
      )}
    </div>
  );
}

function Room({ threadId, personId }: { threadId: string; personId: string }) {
  const room = useService(Share).room(threadId);
  const snapshot = useObserve(room);
  const { refresh } = useRefresh(room);
  const sharing = useService(Sharing);
  const { value: access, error } = useLive(keyOf({ threadId }), () =>
    sharing.access({ threadId }),
  );
  const here = useWhoIsHere().get(threadId) ?? [];
  return (
    <section
      aria-label="Thread chat"
      className="flex h-full min-h-0 flex-col bg-background text-foreground"
    >
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <Icon name="Lock" className="size-3.5 shrink-0 text-muted-foreground" />
        <span
          className="text-xs font-medium"
          title="This chat is separate from the agent conversation"
        >
          People only
        </span>
        <button
          type="button"
          className="ml-auto flex min-w-0 items-center gap-1.5 rounded-md text-xs text-muted-foreground hover:text-foreground"
          onClick={() => openShare({ threadId })}
          aria-label="View thread members"
        >
          {here.slice(0, 3).map((p) => (
            <PersonMark key={p.id} person={p} small />
          ))}
          <span className="truncate">{describeHere(here) || "Members"}</span>
        </button>
      </div>
      {snapshot.status === "error" ||
      snapshot.status === "notFound" ||
      error ? (
        <div className="m-auto p-4 text-center text-sm" role="alert">
          <p>
            {error || snapshot.error?.message || "This chat isn't available."}
          </p>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              refreshLive();
              void refresh();
            }}
          >
            Try again
          </Button>
        </div>
      ) : !snapshot.data || !access ? (
        <p className="m-auto text-xs text-muted-foreground" role="status">
          Loading chat…
        </p>
      ) : (
        <ChatComposer
          threadId={threadId}
          personId={personId}
          readOnly={access.role === "viewer"}
        >
          <History
            threadId={threadId}
            personId={personId}
            latest={snapshot.data}
          />
        </ChatComposer>
      )}
    </section>
  );
}

export function Chat({ threadId }: ThreadTabProps) {
  const personId = useMe()?.person?.id;
  return personId ? (
    <Room
      key={threadId + ":" + personId}
      threadId={threadId}
      personId={personId}
    />
  ) : null;
}
