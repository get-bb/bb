import { useEffect, useRef, useState } from "react";
import {
  Device,
  Navigate,
  System,
  Shell,
  Threads,
  ThreadsView,
  Workspace,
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
} from "@get-bb/plugin/ui";
import { Dots } from "./contract";
import { createPhone, Phone, Glyph } from "./src/phone";
import { Avatar, Shimmer, FallbackAvatar } from "./src/character";
import { clearStills } from "./src/thumbnails";
import { ArticlePanel, articleTab } from "./src/article-panel";
import { ChatMessage, Media } from "./src/chat";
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
      <div>
        <strong>
          {connected ? "ChatGPT connected" : "Connect your ChatGPT Dots"}
        </strong>
        <p>
          {connected
            ? "Adding a Dot imports its history and keeps it in sync. If you share the thread, viewers see that conversation and editors can ask the Dot to use your connected tools."
            : "Sign in separately for Dots. This uses Codex device sign-in, without accessing your bb Harness sign-in."}
        </p>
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
    <FallbackAvatar />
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
export function BbAccess({ threadId }: { threadId: string }) {
  const service = useService(Dots);
  const navigate = useService(Navigate);
  const source = service.bbConnection(threadId);
  const { data, status } = useObserve(source);
  const { refresh, refreshing } = useRefresh(source);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const approval = useRef<{ thread: string; url: string } | null>(null);
  const pending = data?.status === "pending";
  const unavailable = data === null;
  useEffect(() => {
    if (data?.status !== "pending" || data.step !== "approve")
      approval.current = null;
  }, [data]);
  useEffect(() => {
    if (unavailable) return;
    function check() {
      if (document.visibilityState === "visible") void refresh();
    }
    window.addEventListener("focus", check);
    const timer = window.setInterval(check, pending ? 10000 : 60000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [unavailable, pending, refresh]);

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setError("");
    } catch {
      setCopied(false);
      setError("Select the address to copy it manually.");
    }
  }
  async function start() {
    setError("");
    setBusy(true);
    setCopied(false);
    try {
      const next = await service.setupBb(threadId);
      if (next.status === "authorize") {
        approval.current = { thread: threadId, url: next.authorizationUrl };
        navigate.openUrl(next.authorizationUrl);
      }
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start setup.");
    } finally {
      setBusy(false);
    }
  }
  if (
    data === null ||
    data?.status === "connected" ||
    (!data && status !== "error")
  )
    return null;
  return (
    <Ui.InfoSection label="bb access">
      <div className="dots-setup">
        {status === "error" ? (
          <>
            <span>Couldn’t check ChatGPT access.</span>
            <button
              className="dots-action"
              disabled={refreshing}
              onClick={() => void refresh()}
            >
              Retry
            </button>
          </>
        ) : data?.status === "pending" ? (
          <>
            {data.step === "approve" ? (
              <>
                <span role="status">
                  Finish approving ChatGPT access on your bb account page.
                </span>
                <button
                  className="dots-action"
                  disabled={busy}
                  onClick={() => {
                    if (approval.current?.thread === threadId)
                      navigate.openUrl(approval.current.url);
                    else void start();
                  }}
                >
                  Open approval page
                </button>
              </>
            ) : (
              <>
                <span role="status">
                  {data.step === "manual"
                    ? "Automatic setup isn’t available for this account."
                    : "Check for an existing bb plugin in ChatGPT before adding one."}
                </span>
                <a
                  href="https://chatgpt.com/plugins"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => void copy(data.url)}
                >
                  Copy URL &amp; open ChatGPT ↗
                </a>
                <span className="dots-dim">
                  Check the plugin’s address before connecting. If it’s missing,
                  choose + → Add custom MCP server, name it bb, paste the URL
                  and select OAuth.
                </span>
                <div className="dots-endpoint">
                  <code>{data.url}</code>
                  <button
                    className="dots-action"
                    onClick={() => void copy(data.url)}
                  >
                    {copied ? "Copied" : "Copy"}
                  </button>
                </div>
              </>
            )}
            <span className="dots-dim">
              Approving gives ChatGPT full control of bb and its machines.
            </span>
            <button
              className="dots-action"
              disabled={refreshing}
              onClick={() => void refresh()}
            >
              Check connection
            </button>
          </>
        ) : (
          <>
            <span className="dots-dim">
              This turns on bb connect and the MCP server, then adds bb to your
              ChatGPT plugins. Approving gives ChatGPT full control of bb,
              including terminals on all your machines.
            </span>
            <div className="dots-buttons">
              <button disabled={busy} onClick={() => void start()}>
                {busy ? "Setting up…" : "Connect to bb"}
              </button>
            </div>
          </>
        )}
        {error && <span role="alert">{error}</span>}
      </div>
    </Ui.InfoSection>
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
                {m.attachments ? (
                  <Media threadId={threadId} media={m.attachments}>
                    {m.attachments.caption && <p>{m.attachments.caption}</p>}
                  </Media>
                ) : (
                  <p>{m.text}</p>
                )}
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
type FooterProps = { threadId: string; working: boolean };
function Waiting({ threadId, working }: FooterProps) {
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
  return working || data ? <TypingBubble /> : null;
}
function Indicator({ threadId, working }: FooterProps) {
  return useEnabled() ? (
    <ActiveThread threadId={threadId}>
      <Waiting threadId={threadId} working={working} />
    </ActiveThread>
  ) : null;
}
export default definePlugin({
  inject: [
    Device,
    Dots,
    Navigate,
    System,
    Threads,
    Shell,
    ThreadsView,
    Workspace,
    Ui,
  ],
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
      const account = useObserve(ctx.bbDots.status());
      return (
        <span className="dots-header">
          <Face
            threadId={threadId}
            phone={account.data?.connected ? phone : undefined}
          />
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

    ctx.shell.tab.add({
      ...articleTab,
      title: "Dot article",
      icon: "FileText",
      layout: "flush",
      component: ArticlePanel,
      useVisible({ threadId }: { threadId: string }) {
        const { data } = useObserve(ctx.threads.observe(threadId));
        return (
          useEnabled() &&
          data?.providerId === "bb--dots" &&
          data.archivedAt === null
        );
      },
    });
    ctx.shell.settingsSection.add({
      id: "account",
      title: "ChatGPT",
      description: "Connect and sync your OpenAI Dots.",
      component: Settings,
    });
    ctx.shell.agentPresentation.add({
      providerId: "bb--dots",
      activity: "hidden",
      message: ChatMessage,
      timelineFooter: Indicator,
      icon: ({ className, threadId }) => (
        <span className={className}>
          {threadId ? <Face threadId={threadId} /> : <FallbackAvatar />}
        </span>
      ),
      threadHeader: Header,
    });
    function AccountInfo({
      threadId,
      card,
    }: {
      threadId: string;
      card: boolean;
    }) {
      const account = useObserve(ctx.bbDots.status());
      if (!account.data?.connected) return null;
      return (
        <>
          {!card && <BbAccess threadId={threadId} />}
          <Tasks threadId={threadId} />
        </>
      );
    }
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
          <AccountInfo threadId={threadId} card={card} />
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
