import type { AgentsApi } from "@bb-next/agents/api";
import type { ConnectionState, Session } from "@bb-next/app-kit/frontend";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { flushSync } from "react-dom";
import { apiName, requestId, titleOf, type Agents, type Message, type Thread } from "./api.ts";
import { useThread, useThreads } from "./live.ts";

import { acknowledges, blocksSend, sendFailure, type Pending } from "./sends.ts";

const newPath = "/new";
const threadPath = (id: string) => `/t/${encodeURIComponent(id)}`;
const threadAt = (path: string) => /^\/t\/([.\w~-]{1,200})\/?$/.exec(path)?.[1];

export function App({ bb }: { bb: Session }) {
  const [connection, setConnection] = useState<ConnectionState>("live");
  useEffect(() => {
    let initial = true;
    const stop = bb.onState((state) => {
      // app-kit acknowledges sign-out as soon as this listener returns. Replace the
      // controls before the shell takes the frame away.
      if (!initial && state === "signed-out") flushSync(() => setConnection(state));
      else setConnection(state);
    });
    initial = false;
    return stop;
  }, [bb]);
  const api = useMemo(() => bb.api<AgentsApi>(apiName), [bb]);
  const available = Boolean(bb.workspaces.find((ws) => ws.id === bb.home)?.apis[apiName]);
  if (connection === "signed-out")
    return (
      <p className="notice" role="status">
        You’re signed out.
      </p>
    );
  if (!available)
    return <p className="notice">The Agents backend isn’t available in this workspace.</p>;
  return <AgentsApp bb={bb} api={api} connection={connection} />;
}

function AgentsApp({
  bb,
  api,
  connection,
}: {
  bb: Session;
  api: Agents;
  connection: ConnectionState;
}) {
  const [{ path, focus }, setRoute] = useState({ path: bb.path, focus: false });
  const pathRef = useRef(path);
  const [pending, setPending] = useState<Record<string, Pending>>({});
  const sending = useRef(new Set<string>());
  const [received, setReceived] = useState<Record<string, Message>>({});
  const [threadUnavailable, setThreadUnavailable] = useState(false);
  const list = useThreads(api, connection);
  const id = threadAt(path);
  const drafting = path === newPath;
  const unknownRoute = id === undefined && path !== "/" && !drafting;
  const header = list.threads.find((thread) => thread.id === id);

  const show = (next: string, focus = false) => {
    pathRef.current = next;
    setRoute({ path: next, focus });
  };
  const go = (next: string, focus = false) => {
    if (next === pathRef.current) return;
    bb.navigate(next);
    show(next, focus);
  };
  useEffect(() => bb.onNavigate(show), [bb]);
  useEffect(() => {
    if (!id) bb.setTitle(drafting ? "New thread | Agents" : "Agents");
  }, [bb, drafting, id]);
  const store = (entry: Pending) => setPending((previous) => ({ ...previous, [entry.id]: entry }));
  // A reply on the topic can settle the send before its HTTP request finishes. Mutate
  // only the entry for this ID so a late success or failure cannot undo that settlement.
  const settle = useCallback((entry: Pending, replacement?: Pending) => {
    setPending((previous) => {
      if (!previous[entry.id]) return previous;
      const next = { ...previous };
      if (replacement) next[entry.id] = replacement;
      else delete next[entry.id];
      return next;
    });
  }, []);
  const send = async (entry: Pending) => {
    if (sending.current.has(entry.id) || entry.failure?.retryable === false) return;
    sending.current.add(entry.id);
    let current: Pending = { ...entry, failure: undefined };
    if (entry.failure) settle(entry, current);
    else store(current);
    try {
      if (current.thread === undefined) {
        const thread = await api.call("threads.create", { requestId: current.createId! });
        const moved = { ...current, thread: thread.id };
        settle(current, moved);
        current = moved;
        if (pathRef.current === newPath) go(threadPath(thread.id), true);
      }
      const { message } = await api.call("messages.send", {
        thread: current.thread!,
        text: current.text,
        requestId: current.id,
      });
      setReceived((previous) =>
        (previous[message.thread]?.seq ?? 0) > message.seq
          ? previous
          : { ...previous, [message.thread]: message },
      );
      settle(current);
    } catch (error) {
      settle(current, { ...current, failure: sendFailure(error) });
    } finally {
      sending.current.delete(entry.id);
    }
  };
  const sendText = (text: string, thread?: string) =>
    void send({
      text,
      thread,
      id: requestId(),
      ...(thread === undefined ? { createId: requestId() } : {}),
    });

  const onRoute = Object.values(pending).filter((entry) => entry.thread === id);
  const retrySend = (entry: Pending) => void send(entry);
  const back = () => go("/");
  const listHref = `/a/${bb.app.id}/`;

  return (
    <div className="app">
      {(connection !== "live" || list.unavailable || threadUnavailable) && (
        <p className="connection" role="status">
          Reconnecting…
        </p>
      )}
      <div className="layout" data-pane={id || drafting || unknownRoute ? "thread" : "list"}>
        <aside className="sidebar" aria-label="Thread list">
          <header className="list-heading">
            <h1>Threads</h1>
            <button className="primary" onClick={() => go(newPath)}>
              New thread
            </button>
          </header>
          {list.refused && <LiveRefusal kind="list" reload={list.retry} />}
          <div className="thread-list">
            {list.refused ? null : list.error ? (
              <div className="error-box">
                <p role="alert">{list.error}</p>
                <button onClick={list.retry}>Try again</button>
              </div>
            ) : !list.ready ? (
              <p className="muted">Loading threads…</p>
            ) : list.threads.length === 0 ? (
              <p className="muted">No threads yet.</p>
            ) : null}
            <ul>
              {list.threads.map((thread) => (
                <li key={thread.id}>
                  <a
                    href={`/a/${bb.app.id}${threadPath(thread.id)}`}
                    aria-current={id === thread.id ? "page" : undefined}
                    onClick={(event) => {
                      event.preventDefault();
                      go(threadPath(thread.id));
                    }}
                  >
                    <span className="thread-title" dir="auto">
                      {titleOf(thread)}
                    </span>
                    <span className="thread-meta">
                      <span>{thread.createdBy.name}</span>
                      {thread.state === "working" && <span className="working">Working</span>}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
            {list.more && (
              <button disabled={list.loading || list.unavailable} onClick={list.loadMore}>
                {list.loading ? "Loading…" : "More threads"}
              </button>
            )}
          </div>
        </aside>
        {id ? (
          <ThreadPane
            key={id}
            api={api}
            id={id}
            header={header}
            bb={bb}
            connection={connection}
            onUnavailable={setThreadUnavailable}
            pending={onRoute}
            settle={settle}
            receipt={received[id]}
            back={back}
            listHref={listHref}
            autoFocus={focus}
            send={(text) => sendText(text, id)}
            retry={retrySend}
          />
        ) : drafting ? (
          <DraftPane
            back={back}
            pending={onRoute}
            send={sendText}
            retry={retrySend}
            remove={settle}
            author={bb.me.name}
          />
        ) : (
          <section className="thread-pane">
            {unknownRoute && <ThreadHeading title="Thread not found" back={() => go("/")} />}
            <div className="start-panel">
              {unknownRoute ? (
                <ThreadNotFound href={listHref} back={back} />
              ) : (
                <>
                  <h2>Agents</h2>
                  <p>Pick a thread or start a conversation.</p>
                </>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function LiveRefusal({ kind, reload }: { kind: "list" | "thread"; reload: () => void }) {
  return (
    <div className="live-refusal">
      <p role="status">
        {kind === "list" ? "The thread list is no longer live." : "This thread is no longer live."}
      </p>
      <button onClick={reload}>Reload {kind}</button>
    </div>
  );
}

function ThreadHeading({
  title,
  back,
  thread,
}: {
  title: string;
  back: () => void;
  thread?: Thread;
}) {
  return (
    <header className="thread-heading">
      <button className="back" onClick={back}>
        ← Threads
      </button>
      <div>
        <h1 dir="auto">{title}</h1>
        {thread && <p>Started by {thread.createdBy.name}</p>}
      </div>
      {thread?.state === "working" && <span className="working">Working</span>}
    </header>
  );
}

function ThreadNotFound({ href, back }: { href: string; back: () => void }) {
  return (
    <div className="error-box">
      <p role="alert">This thread couldn’t be found.</p>
      <a
        href={href}
        onClick={(event) => {
          if (
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          )
            return;
          event.preventDefault();
          back();
        }}
      >
        Back to threads
      </a>
    </div>
  );
}

function useComposerDraft() {
  const [draft, setDraft] = useState("");
  return { draft, setDraft, restore: (text: string) => setDraft((current) => current || text) };
}

type SendControls = {
  pending: Pending[];
  send: (text: string) => void;
  retry: (entry: Pending) => void;
};

function DraftPane({
  back,
  pending,
  send,
  retry,
  remove,
  author,
}: SendControls & {
  back: () => void;
  remove: (entry: Pending) => void;
  author: string;
}) {
  const { restore, ...draft } = useComposerDraft();
  return (
    <section className="thread-pane" aria-label="New thread">
      <ThreadHeading title="New thread" back={back} />
      <div className="start-panel">
        <h2>Start a conversation</h2>
        <p>Send a message to start a thread. Everyone in the workspace can see it.</p>
        {pending.map((entry) => (
          <PendingMessage
            key={entry.id}
            author={author}
            pending={entry}
            retry={retry}
            remove={() => {
              restore(entry.text);
              remove(entry);
            }}
          />
        ))}
      </div>
      <Composer {...draft} send={send} blocked={pending.some(blocksSend)} autoFocus />
    </section>
  );
}

function ThreadPane({
  api,
  id,
  header,
  bb,
  connection,
  onUnavailable,
  pending,
  settle,
  receipt,
  back,
  listHref,
  autoFocus,
  send,
  retry,
}: SendControls & {
  api: Agents;
  id: string;
  header?: Thread;
  bb: Session;
  connection: ConnectionState;
  onUnavailable: (unavailable: boolean) => void;
  settle: (entry: Pending) => void;
  receipt?: Message;
  back: () => void;
  listHref: string;
  autoFocus: boolean;
}) {
  const { restore, ...draft } = useComposerDraft();
  const scroll = useRef<HTMLDivElement>(null);
  const followBottom = useRef(true);
  const anchor = useRef<{ node: HTMLElement; offset: number } | undefined>(undefined);
  const keepPlace = useCallback(() => {
    const pane = scroll.current;
    if (!pane || followBottom.current) return;
    const top = pane.getBoundingClientRect().top;
    const node = Array.from(pane.querySelectorAll<HTMLElement>("[data-seq]")).find(
      (row) => row.getBoundingClientRect().bottom > top,
    );
    if (node) anchor.current = { node, offset: node.getBoundingClientRect().top - top };
  }, []);
  const view = useThread(api, id, connection, header, keepPlace);
  useEffect(() => {
    onUnavailable(view.unavailable);
    return () => onUnavailable(false);
  }, [view.unavailable, onUnavailable]);
  const thread = header ?? view.header;
  const title = view.notFound ? "Thread not found" : thread ? titleOf(thread) : "Thread";
  const messages =
    receipt && (view.messages.at(-1)?.seq ?? 0) < receipt.seq && view.ready
      ? [...view.messages, receipt]
      : view.messages;

  const accepted = pending.filter((entry) =>
    messages.some((message) => acknowledges(message, entry, bb.me.id)),
  );
  const outstanding = pending.filter((entry) => !accepted.includes(entry));
  useEffect(() => {
    for (const entry of accepted) settle(entry);
  }, [accepted, settle]);

  useEffect(() => bb.setTitle(`${title} | Agents`), [bb, title]);
  useLayoutEffect(() => {
    const pane = scroll.current;
    if (!pane) return;
    const item = anchor.current;
    if (item?.node.isConnected) {
      pane.scrollTop +=
        item.node.getBoundingClientRect().top - pane.getBoundingClientRect().top - item.offset;
    } else if (followBottom.current) pane.scrollTop = pane.scrollHeight;
    anchor.current = undefined;
  }, [view.messages, receipt, pending, view.ready]);

  return (
    <section className="thread-pane" aria-label="Thread">
      <ThreadHeading title={title} back={back} thread={thread} />
      {view.refused && <LiveRefusal kind="thread" reload={view.retry} />}
      <div
        className="transcript"
        aria-label="Transcript"
        role="region"
        tabIndex={0}
        ref={scroll}
        onScroll={(event) => {
          const pane = event.currentTarget;
          followBottom.current = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 48;
          if (followBottom.current || view.pageError || view.paging) return;
          if (pane.scrollTop < 48) view.loadPage();
          else {
            const viewport = pane.getBoundingClientRect();
            const gap = Array.from(pane.querySelectorAll<HTMLElement>("[data-gap-before]")).find(
              (marker) => {
                const rect = marker.getBoundingClientRect();
                return rect.bottom >= viewport.top && rect.top <= viewport.bottom;
              },
            );
            if (gap)
              view.loadPage({
                before: Number(gap.dataset.gapBefore),
                after: Number(gap.dataset.gapAfter),
              });
          }
        }}
      >
        <div className="messages">
          {view.refused ? null : view.notFound ? (
            <ThreadNotFound href={listHref} back={back} />
          ) : view.error ? (
            <div className="error-box">
              <p role="alert">{view.error}</p>
              <button onClick={view.retry}>Try again</button>
            </div>
          ) : !view.ready ? (
            <p className="muted">Loading thread…</p>
          ) : messages.length === 0 && outstanding.length === 0 ? (
            <p className="muted">No messages yet.</p>
          ) : null}
          {view.pageError && (
            <p className="page-error" role="alert">
              {view.pageError}
            </p>
          )}
          {view.older && (
            <div className="older">
              <button disabled={view.paging || view.unavailable} onClick={() => view.loadPage()}>
                {view.paging ? "Loading…" : "Older messages"}
              </button>
            </div>
          )}
          {messages.map((message, index) => {
            const after = messages[index - 1]?.seq;
            return (
              <Fragment key={message.id}>
                {after !== undefined && message.seq > after + 1 && (
                  <div className="older" data-gap-before={message.seq} data-gap-after={after}>
                    <button
                      disabled={view.paging || view.unavailable}
                      onClick={() => view.loadPage({ before: message.seq, after })}
                    >
                      Load missing messages
                    </button>
                  </div>
                )}
                <MessageRow
                  author={message.author.kind === "agent" ? "Agent" : message.author.name}
                  text={message.text}
                  kind={message.author.kind}
                  seq={message.seq}
                  state={message.state}
                />
              </Fragment>
            );
          })}
          {outstanding.map((entry) => (
            <PendingMessage
              key={entry.id}
              author={bb.me.name}
              pending={entry}
              retry={retry}
              remove={() => {
                restore(entry.text);
                settle(entry);
              }}
            />
          ))}
        </div>
      </div>
      {view.ready && !view.notFound && (
        <Composer
          {...draft}
          autoFocus={autoFocus}
          blocked={outstanding.some(blocksSend)}
          send={(text) => {
            followBottom.current = true;
            send(text);
          }}
        />
      )}
    </section>
  );
}

function MessageRow({
  author,
  text,
  kind,
  seq,
  state,
  children,
}: {
  author: string;
  text: string;
  kind: "agent" | "member";
  seq?: number;
  state: string;
  children?: React.ReactNode;
}) {
  return (
    <article className={`message ${kind}`} data-seq={seq} data-state={state}>
      <header>
        <span className="avatar" aria-hidden="true">
          {kind === "agent" ? "✦" : Array.from(author.trim())[0]?.toUpperCase() || "?"}
        </span>
        <strong>{author}</strong>
        {state === "writing" && <span className="muted">Writing…</span>}
        {state === "pending" && (
          <span className="muted" role="status">
            Sending…
          </span>
        )}
      </header>
      {text && (
        <p className="message-text" dir="auto">
          {text}
        </p>
      )}
      {kind === "agent" && state === "failed" && (
        <p className="muted" role="status">
          The agent couldn’t finish this reply. You can send another message.
        </p>
      )}
      {children}
    </article>
  );
}

function PendingMessage({
  author,
  pending,
  retry,
  remove,
}: {
  author: string;
  pending: Pending;
  retry: (entry: Pending) => void;
  remove: () => void;
}) {
  return (
    <MessageRow
      author={author}
      text={pending.text}
      kind="member"
      state={pending.failure ? "failed" : "pending"}
    >
      {pending.failure && (
        <div className="send-error">
          <span role="alert">{pending.failure.message}</span>
          {pending.failure.retryable ? (
            <button onClick={() => retry(pending)}>Retry send</button>
          ) : (
            <button onClick={remove}>Remove</button>
          )}
        </div>
      )}
    </MessageRow>
  );
}

function Composer({
  blocked,
  send,
  autoFocus,
  draft,
  setDraft,
}: {
  blocked: boolean;
  send: (text: string) => void;
  autoFocus?: boolean;
  draft: string;
  setDraft: (text: string) => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const empty = draft.trim() === "";
  const tooLong = Array.from(draft).length > 20_000;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (blocked || empty || tooLong) return;
    send(draft);
    setDraft("");
    input.current?.focus();
  };
  return (
    <form className="composer" onSubmit={submit}>
      <div className="compose-box">
        <textarea
          ref={input}
          autoFocus={autoFocus}
          rows={2}
          aria-label="Message"
          dir="auto"
          placeholder="Write a message…"
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!event.repeat) event.currentTarget.form?.requestSubmit();
          }}
        />
        <button type="submit" className="primary" disabled={blocked || empty || tooLong}>
          Send
        </button>
      </div>
      {tooLong && <p role="alert">Use 20,000 characters or fewer.</p>}
      <div className="composer-hint">Enter to send. Shift+Enter for a new line.</div>
    </form>
  );
}
