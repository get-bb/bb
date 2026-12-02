import type { AgentsApi } from "@bb-next/agents/api";
import type { Session } from "@bb-next/app-kit/frontend";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  apiName,
  explain,
  requestId,
  titleOf,
  type Agents,
  type Message,
  type Thread,
} from "./api.ts";
import { useThread, useThreads } from "./live.ts";

type Pending = {
  id: string;
  createId?: string;
  thread?: string;
  text: string;
  error?: string;
};

const threadPath = (id: string) => `/t/${encodeURIComponent(id)}`;
const threadAt = (path: string) => /^\/t\/([.\w~-]{1,200})\/?$/.exec(path)?.[1];

export function App({ bb }: { bb: Session }) {
  const api = useMemo(() => bb.api<AgentsApi>(apiName), [bb]);
  const available = Boolean(bb.workspaces.find((ws) => ws.id === bb.home)?.apis[apiName]);
  if (!available)
    return <p className="notice">The Agents backend isn’t available in this workspace.</p>;
  return <AgentsApp bb={bb} api={api} />;
}

function AgentsApp({ bb, api }: { bb: Session; api: Agents }) {
  const [path, setPath] = useState(bb.path);
  const pathRef = useRef(path);
  const [drafting, setDrafting] = useState(false);
  const draftingRef = useRef(false);
  const [pending, setPending] = useState<Record<string, Pending>>({});
  const sending = useRef(new Set<string>());
  const [received, setReceived] = useState<Record<string, Message>>({});
  const [offline, setOffline] = useState(!navigator.onLine);
  const list = useThreads(api);
  const id = threadAt(path);
  const unknownRoute = id === undefined && path !== "/";
  const header = list.threads.find((thread) => thread.id === id);

  const show = (next: string, draft = false) => {
    pathRef.current = next;
    draftingRef.current = draft;
    setPath(next);
    setDrafting(draft);
  };
  const go = (next: string, draft = false) => {
    if (next !== pathRef.current) bb.navigate(next);
    show(next, draft);
  };
  useEffect(() => bb.onNavigate(show), [bb]);
  useEffect(() => {
    if (!id) bb.setTitle(drafting ? "New thread | Agents" : "Agents");
  }, [bb, drafting, id]);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  const store = (entry: Pending) =>
    setPending((previous) => ({ ...previous, [entry.thread ?? "new"]: entry }));
  const remove = (entry: Pending) =>
    setPending((previous) => {
      const next = { ...previous };
      delete next[entry.thread ?? "new"];
      return next;
    });
  const send = async (entry: Pending) => {
    if (sending.current.has(entry.id)) return;
    sending.current.add(entry.id);
    let current = { ...entry, error: undefined } as Pending;
    store(current);
    try {
      if (current.thread === undefined) {
        const thread = await api.call("threads.create", { requestId: current.createId! });
        remove(current);
        current = { ...current, thread: thread.id };
        store(current);
        if (pathRef.current === "/" && draftingRef.current) go(threadPath(thread.id));
      }
      const { message } = await api.call("messages.send", {
        thread: current.thread!,
        text: current.text,
        requestId: current.id,
      });
      setReceived((previous) => ({ ...previous, [message.thread]: message }));
      remove(current);
    } catch (error) {
      store({ ...current, error: explain(error, "Couldn’t send your message.") });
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

  return (
    <div className="app">
      {offline && (
        <p className="connection" role="status">
          Connection lost. Reconnecting…
        </p>
      )}
      <div className="layout" data-pane={id || drafting || unknownRoute ? "thread" : "list"}>
        <aside className="sidebar" aria-label="Thread list">
          <header className="list-heading">
            <h1>Threads</h1>
            <button className="primary" onClick={() => go("/", true)}>
              New thread
            </button>
          </header>
          <div className="thread-list">
            {list.error ? (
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
                    <span className="thread-title">{titleOf(thread)}</span>
                    <span className="thread-meta">
                      <span>{thread.createdBy.name}</span>
                      {thread.state === "working" && <span className="working">Working</span>}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
            {list.more && (
              <button disabled={list.loading} onClick={list.loadMore}>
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
            pending={pending[id]}
            receipt={received[id]}
            back={() => go("/")}
            send={(text) => sendText(text, id)}
            retry={(entry) => void send(entry)}
          />
        ) : drafting ? (
          <section className="thread-pane" aria-label="New thread">
            <ThreadHeading title="New thread" back={() => go("/")} />
            <div className="start-panel">
              <h2>Start a conversation</h2>
              <p>Send a message to start a thread. Everyone in the workspace can see it.</p>
              {pending["new"] && (
                <PendingMessage
                  author={bb.me.name}
                  pending={pending["new"]}
                  retry={(entry) => void send(entry)}
                />
              )}
            </div>
            <Composer send={sendText} blocked={Boolean(pending["new"])} autoFocus />
          </section>
        ) : (
          <section className="thread-pane">
            {unknownRoute && <ThreadHeading title="Thread not found" back={() => go("/")} />}
            <div className="start-panel">
              <h2>{unknownRoute ? "This thread couldn’t be found." : "Agents"}</h2>
              <p>
                {unknownRoute
                  ? "Pick a thread from the list or start a new one."
                  : "Pick a thread or start a conversation."}
              </p>
            </div>
          </section>
        )}
      </div>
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
        <h1>{title}</h1>
        {thread && <p>Started by {thread.createdBy.name}</p>}
      </div>
      {thread?.state === "working" && <span className="working">Working</span>}
    </header>
  );
}

function ThreadPane({
  api,
  id,
  header,
  bb,
  pending,
  receipt,
  back,
  send,
  retry,
}: {
  api: Agents;
  id: string;
  header?: Thread;
  bb: Session;
  pending?: Pending;
  receipt?: Message;
  back: () => void;
  send: (text: string) => void;
  retry: (pending: Pending) => void;
}) {
  const view = useThread(api, id, header);
  const thread = header ?? view.header;
  const title = thread ? titleOf(thread) : "Thread";
  const scroll = useRef<HTMLDivElement>(null);
  const followBottom = useRef(true);
  const anchor = useRef<{ node: HTMLElement; top: number } | undefined>(undefined);
  const messages =
    receipt && (view.messages.at(-1)?.seq ?? 0) < receipt.seq && view.ready
      ? [...view.messages, receipt]
      : view.messages;

  useEffect(() => bb.setTitle(`${title} | Agents`), [bb, title]);
  useLayoutEffect(() => {
    const pane = scroll.current;
    if (!pane) return;
    const item = anchor.current;
    if (item?.node.isConnected) pane.scrollTop += item.node.getBoundingClientRect().top - item.top;
    else if (followBottom.current) pane.scrollTop = pane.scrollHeight;
    anchor.current = undefined;
  }, [view.messages, receipt, pending, view.ready]);

  const older = () =>
    view.loadOlder(() => {
      const pane = scroll.current;
      if (!pane) return;
      const top = pane.getBoundingClientRect().top;
      const node = Array.from(pane.querySelectorAll<HTMLElement>("[data-seq]")).find(
        (row) => row.getBoundingClientRect().bottom > top,
      );
      if (node) anchor.current = { node, top: node.getBoundingClientRect().top };
    });

  return (
    <section className="thread-pane" aria-label="Thread">
      <ThreadHeading title={title} back={back} thread={thread} />
      <div
        className="transcript"
        aria-label="Transcript"
        role="region"
        tabIndex={0}
        ref={scroll}
        onScroll={(event) => {
          const pane = event.currentTarget;
          followBottom.current = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 48;
          if (pane.scrollTop < 48 && !followBottom.current && !view.pageError) older();
        }}
      >
        <div className="messages">
          {view.error ? (
            <div className="error-box">
              <p role="alert">{view.error}</p>
              <button onClick={view.retry}>Try again</button>
            </div>
          ) : !view.ready ? (
            <p className="muted">Loading thread…</p>
          ) : messages.length === 0 && !pending ? (
            <p className="muted">No messages yet.</p>
          ) : null}
          {view.older && (
            <div className="older">
              <button disabled={view.paging} onClick={older}>
                {view.paging ? "Loading…" : "Older messages"}
              </button>
              {view.pageError && <p role="alert">{view.pageError}</p>}
            </div>
          )}
          {messages.map((message) => (
            <MessageRow
              key={message.id}
              author={message.author.kind === "agent" ? "Agent" : message.author.name}
              text={message.text}
              kind={message.author.kind}
              seq={message.seq}
              state={message.state}
            />
          ))}
          {pending && <PendingMessage author={bb.me.name} pending={pending} retry={retry} />}
        </div>
      </div>
      {view.ready && (
        <Composer
          blocked={Boolean(pending)}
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
      {text && <p className="message-text">{text}</p>}
      {kind === "agent" && state === "failed" && (
        <p className="muted">The reply stopped before it finished.</p>
      )}
      {children}
    </article>
  );
}

function PendingMessage({
  author,
  pending,
  retry,
}: {
  author: string;
  pending: Pending;
  retry: (entry: Pending) => void;
}) {
  return (
    <MessageRow
      author={author}
      text={pending.text}
      kind="member"
      state={pending.error ? "failed" : "pending"}
    >
      {pending.error && (
        <div className="send-error">
          <span role="alert">{pending.error}</span>
          <button onClick={() => retry(pending)}>Retry send</button>
        </div>
      )}
    </MessageRow>
  );
}

function Composer({
  blocked,
  send,
  autoFocus,
}: {
  blocked: boolean;
  send: (text: string) => void;
  autoFocus?: boolean;
}) {
  const [draft, setDraft] = useState("");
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
