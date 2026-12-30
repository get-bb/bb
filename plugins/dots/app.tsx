import { useEffect, useState } from "react";
import {
  Device,
  Navigate,
  System,
  Shell,
  Threads,
  ThreadsView,
  Ui,
} from "@get-bb/plugin";
import {
  definePlugin,
  useObserve,
  useRefresh,
  useService,
} from "@get-bb/plugin/app";
import {
  THREAD_ACTION_GROUPS,
  THREAD_INFO_SECTION_GROUPS,
  type MessageMetadataProps,
  type ImportedMessageProps,
} from "@get-bb/plugin/ui";
import { Dots, type CallSummary } from "./contract";
import { createPhone, Phone, Glyph } from "./src/phone";
import { Avatar, Shimmer, OrbitMark } from "./src/character";
import { clearStills } from "./src/thumbnails";
import { ChatMessage } from "./src/chat";
import "./src/dots.css";

function useEnabled() {
  return (
    useObserve(useService(System).observe()).data?.experiments.dots === true
  );
}
function Settings() {
  return useEnabled() ? (
    <Account />
  ) : (
    <p>
      Turn on Dots in Settings → Experiments to connect ChatGPT and sync
      conversations.
    </p>
  );
}
function Account() {
  const service = useService(Dots);
  const status = useObserve(service.status());
  const links = useObserve(service.links());
  const navigate = useService(Navigate);
  const [adding, setAdding] = useState<string>();
  const directory = service.list();
  const { data: dots, status: directoryStatus } = useObserve(directory);
  const { refresh, refreshing } = useRefresh(directory);
  const [login, setLogin] = useState<{ url: string; code: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const connected = status.data?.connected;
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reach Dots.");
    } finally {
      setBusy(false);
    }
  }
  if (!status.data)
    return (
      <p>
        {status.status === "error"
          ? "Only the bb owner can connect Dots."
          : "Checking connection…"}
      </p>
    );
  const pending = status.data.waiting;
  return (
    <section className="dots-settings">
      <div className="dots-line">
        <span className="dots-large">
          <OrbitMark />
        </span>
        <div>
          <strong>
            {connected ? "ChatGPT connected" : "Connect your ChatGPT Dots"}
          </strong>
          <p>
            {connected
              ? "Add a Dot to your thread list. Its conversation history will be copied to bb and kept in sync. Keep the thread private."
              : "Sign in separately for Dots. This uses Codex device sign-in, without accessing your bb Harness sign-in."}
          </p>
        </div>
      </div>
      {!connected && (
        <p>
          Experimental. Dots uses undocumented ChatGPT endpoints that may
          change. The bb server stores this sign-in and reads linked chats for
          new messages. Messages you send here go to ChatGPT. Only approve a
          code you requested here.
        </p>
      )}
      {pending && login && !connected && (
        <div className="dots-device">
          <a href={login.url} rel="noopener noreferrer" target="_blank">
            Open OpenAI sign-in ↗
          </a>
          <code>{login.code}</code>
        </div>
      )}
      {connected && (
        <div className="dots-directory">
          {dots?.map((d) => {
            const link = links.data?.[d.id];
            const current = adding === d.id;
            const open = link && !link.archived && !link.error;
            const action = current
              ? "Adding…"
              : link?.archived
                ? "Restore"
                : link?.error
                  ? "Retry sync"
                  : open
                    ? link.syncing
                      ? "Syncing…"
                      : "Open"
                    : "Add to threads";
            return (
              <div key={d.id} className="dots-line">
                <span className="dots-large">
                  <Avatar dot={d} />
                </span>
                <div className="dots-identity">
                  <strong>{d.name}</strong>
                  <small>
                    {d.shared
                      ? "Shared · private chat"
                      : d.primary
                        ? "Primary Dot"
                        : "Personal Dot"}
                    {link?.archived
                      ? " · Archived"
                      : link?.error
                        ? " · Sync paused"
                        : link?.syncing
                          ? " · Syncing history…"
                          : link
                            ? " · Linked"
                            : ""}
                  </small>
                  {link?.error && !link.archived && (
                    <p role="alert">{link.error}</p>
                  )}
                </div>
                <button
                  className="dots-link"
                  data-linked={!!link}
                  type="button"
                  disabled={
                    busy || !!adding || !links.data || (open && link.syncing)
                  }
                  onClick={() => {
                    if (open) {
                      navigate.toThread(link.threadId);
                      return;
                    }
                    void run(async () => {
                      setAdding(d.id);
                      try {
                        await service.add(d.id);
                      } finally {
                        setAdding(undefined);
                      }
                    });
                  }}
                >
                  {action}
                </button>
              </div>
            );
          })}
          {!dots && directoryStatus !== "error" && <p>Loading Dots…</p>}
          {directoryStatus === "error" && (
            <p role="alert">
              Could not load Dots. Check your account and refresh.
            </p>
          )}
          {dots?.length === 0 && <p>No Dots found on this account.</p>}
          {links.status === "error" && (
            <p role="alert">Could not read the linked threads.</p>
          )}
        </div>
      )}
      <div className="dots-buttons">
        {connected ? (
          <button disabled={busy || refreshing} onClick={() => void refresh()}>
            Refresh
          </button>
        ) : (
          !pending && (
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  setLogin(undefined);
                  setLogin(await service.connect());
                })
              }
            >
              Sign in with ChatGPT
            </button>
          )
        )}
        {(connected || pending) && (
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await service.disconnect();
                void clearStills();
                setLogin(undefined);
              })
            }
          >
            {connected ? "Disconnect" : "Cancel sign-in"}
          </button>
        )}
      </div>
      {(error || status.data.error) && (
        <p role="alert">{error || status.data.error}</p>
      )}
    </section>
  );
}
type FaceProps = { threadId: string; phone?: ReturnType<typeof createPhone> };
function Face({ threadId, phone }: FaceProps) {
  const enabled = useObserve(useService(System).observe()).data?.experiments
    .dots;
  if (enabled === undefined) return <Shimmer />;
  return enabled ? (
    <LinkedFace threadId={threadId} phone={phone} />
  ) : (
    <OrbitMark />
  );
}
function LinkedFace({ threadId, phone }: FaceProps) {
  const { data, status } = useObserve(useService(Dots).profile(threadId));
  useEffect(() => {
    if (phone && data && status !== "error" && !data.shared && !data.paused)
      return phone.register(threadId, data);
  }, [phone, threadId, data, status]);
  return (
    <span className="dots-face" title={data?.name ?? "Dots"}>
      <Avatar dot={status === "error" ? null : data} live={!!phone} />
    </span>
  );
}
function Tasks({ threadId }: { threadId: string }) {
  const source = useService(Dots).activity(threadId);
  const result = useObserve(source);
  const { refresh, refreshing } = useRefresh(source);
  if (result.data === null) return null;
  return (
    <Ui.InfoSection
      label="Activity"
      count={result.data?.length}
      trailing={
        <button
          className="dots-action"
          disabled={refreshing}
          onClick={() => void refresh()}
        >
          Refresh
        </button>
      }
    >
      {result.data?.length ? (
        result.data.map((t) => (
          <div className="dots-task" key={t.id}>
            <span className="dots-indicator" data-paused={t.paused} />
            <div>
              {t.title}
              <small>{t.status}</small>
            </div>
          </div>
        ))
      ) : (
        <p className="dots-dim">
          {result.status === "error"
            ? "Activity unavailable"
            : result.data
              ? "No scheduled activity"
              : "Loading…"}
        </p>
      )}
    </Ui.InfoSection>
  );
}
function Recent({ threadId }: { threadId: string }) {
  const service = useService(Dots);
  const profile = useObserve(service.profile(threadId));
  const source = service.recent(threadId);
  const { refresh, refreshing } = useRefresh(source);
  const result = useObserve(source);
  if (!profile.data) return null;
  return (
    <Ui.InfoSection
      label="Recent messages"
      trailing={
        <button
          className="dots-action"
          disabled={refreshing}
          onClick={() => void refresh()}
        >
          Refresh
        </button>
      }
    >
      <div className="dots-recent">
        {result.data?.length
          ? [...result.data].reverse().map((m) => (
              <div key={m.id}>
                <small>
                  {m.mine ? "You" : profile.data?.name} ·{" "}
                  {new Date(m.at).toLocaleString()}
                </small>
                <p>{m.text}</p>
                <Reactions values={m.reactions} />
              </div>
            ))
          : result.status === "error"
            ? "History unavailable"
            : result.data
              ? "No messages yet"
              : "Loading…"}
      </div>
    </Ui.InfoSection>
  );
}
export function Reactions({ values }: { values?: string[] }) {
  if (!values?.length) return null;
  return (
    <span
      className="dots-reactions"
      role="img"
      aria-label={"Reactions: " + values.join(" ")}
    >
      {values.join(" ")}
    </span>
  );
}
export function CallBubble({ detail }: { detail: CallSummary }) {
  return (
    <div className="dots-call-history">
      {detail.calls.map(({ label, duration }, i) => (
        <div key={i} className="dots-call-outcome">
          <Glyph />
          <span>
            {label}
            {duration !== null && (
              <span className="dots-call-duration"> · {duration}</span>
            )}
          </span>
        </div>
      ))}
      {detail.pending && <span role="status">Summarizing…</span>}
      {detail.summary && <div>{detail.summary}</div>}
    </div>
  );
}
function ImportedContent({
  threadId,
  messageSeq,
  children,
}: ImportedMessageProps) {
  const { data, status } = useObserve(useService(Dots).callHistory(threadId));
  const detail = status !== "error" && data?.[messageSeq];
  return detail ? <CallBubble detail={detail} /> : children;
}
function ReactionRow({
  message,
}: {
  message: MessageMetadataProps["message"];
}) {
  const { data } = useObserve(useService(Dots).reactions(message.threadId));
  return <Reactions values={data?.[message.messageSeq]} />;
}
function ActiveThread({
  threadId,
  children,
}: {
  threadId: string;
  children: React.ReactNode;
}) {
  const { data } = useObserve(useService(Threads).observe(threadId));
  return data?.providerId === "bb--dots" && data.archivedAt === null
    ? children
    : null;
}
function ReactionMetadata({ message }: MessageMetadataProps) {
  return useEnabled() ? (
    <ActiveThread threadId={message.threadId}>
      <ReactionRow message={message} />
    </ActiveThread>
  ) : null;
}
export function TypingBubble() {
  return (
    <div
      className="dots-chat"
      role="status"
      aria-label="Waiting for a Dot reply"
    >
      <div className="dots-chat-bubble dots-typing" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}
function Waiting({ threadId }: { threadId: string }) {
  const service = useService(Dots);
  const { data } = useObserve(service.typing(threadId));
  useEffect(() => {
    let pending = false;
    function renew() {
      if (document.hidden || pending) return;
      pending = true;
      void service
        .watch(threadId)
        .catch(() => false)
        .finally(() => {
          pending = false;
        });
    }
    renew();
    const timer = window.setInterval(renew, 30000);
    document.addEventListener("visibilitychange", renew);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", renew);
    };
  }, [service, threadId]);
  return data ? <TypingBubble /> : null;
}
function Indicator({ threadId }: { threadId: string }) {
  return useEnabled() ? (
    <ActiveThread threadId={threadId}>
      <Waiting threadId={threadId} />
    </ActiveThread>
  ) : null;
}
export default definePlugin({
  inject: [Device, Dots, Navigate, System, Threads, Shell, ThreadsView, Ui],
  apply(ctx) {
    const phone = createPhone(
      (input) => ctx.bbDots.voice(input),
      (message) =>
        ctx.device.showErrorToast({
          error: new Error(message),
          fallbackMessage: message,
        }),
    );
    function Header({ threadId }: { threadId: string }) {
      return (
        <span className="dots-header">
          <Face threadId={threadId} phone={phone} />
        </span>
      );
    }
    ctx.shell.icon.add({ name: "DotsPhone", component: Glyph });
    ctx.threadsView.action.add({
      id: "call",
      title: "Call Dot",
      group: THREAD_ACTION_GROUPS.open,
      order: -10,
      placement: "header",
      icon: "DotsPhone",
      useData: phone.useTargets,
      item({ thread, data }) {
        const dot = data.get(thread.id);
        return dot && thread.archivedAt === null
          ? {
              label: "Call",
              icon: "DotsPhone",
              detail: "Call " + dot.name,
              run: () => phone.start(thread.id),
            }
          : null;
      },
    });
    function CallOverlay() {
      return useEnabled() ? (
        <Phone phone={phone} open={(id) => ctx.navigate.toThread(id)} />
      ) : null;
    }
    ctx.shell.appOverlay.add({ id: "call", component: CallOverlay });
    ctx.threadsView.messageMetadata.add({
      id: "reactions",
      placement: "above",
      component: ReactionMetadata,
    });

    ctx.shell.settingsSection.add({
      id: "account",
      title: "ChatGPT",
      description: "Connect and sync your OpenAI Dots.",
      component: Settings,
    });
    ctx.shell.agentPresentation.add({
      providerId: "bb--dots",
      activity: "compact",
      message: ChatMessage,
      importedContent: ImportedContent,
      timelineFooter: Indicator,
      icon: ({ className, threadId }) => (
        <span className={className}>
          {threadId ? <Face threadId={threadId} /> : <OrbitMark />}
        </span>
      ),
      threadHeader: Header,
    });
    function Panel({
      threadId,
      card = false,
    }: {
      threadId: string;
      card?: boolean;
    }) {
      const { data } = useObserve(ctx.threads.observe(threadId));
      if (
        !useEnabled() ||
        data?.providerId !== "bb--dots" ||
        data.archivedAt !== null
      )
        return null;
      return (
        <div key={threadId}>
          <Tasks threadId={threadId} />
          {!card && <Recent threadId={threadId} />}
        </div>
      );
    }
    ctx.threadsView.infoSection.add({
      id: "activity",
      group: THREAD_INFO_SECTION_GROUPS.related,
      order: -10,
      component: Panel,
    });
    ctx.threadsView.contextItem.add({
      id: "activity",
      title: "Activity",
      group: THREAD_INFO_SECTION_GROUPS.related,
      order: -10,
      card: { section: ({ threadId }) => <Panel threadId={threadId} card /> },
    });
  },
});
